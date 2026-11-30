import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const MAX_TOKENS = 4096;
const MAX_EVENTS_TO_SEND = 5;

const bedrockClient = new BedrockRuntimeClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

interface Incident {
  pk: string;
  sk: string;
  service: string;
  firstSeen: string;
  lastSeen: string;
  status: string;
  events: Array<{
    timestamp: number;
    message: string;
    level: string;
    service?: string;
    correlationId?: string;
    stack?: string;
    parsed: boolean;
  }>;
}

interface DiagnoseResult {
  title: string;
  rootCause: string;
  suggestedFix: string;
  confidence: number;
}

function extractJsonFromBedrockResponse(outputText: string): DiagnoseResult | null {
  const jsonMatch = outputText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return null;
  try {
    return JSON.parse(jsonMatch[0]) as DiagnoseResult;
  } catch {
    return null;
  }
}

async function callBedrockDiagnose(incident: Incident): Promise<DiagnoseResult> {
  const modelId = process.env.BEDROCK_MODEL_ID || 'amazon.nova-pro-v1:0';

  const eventsForBedrock = incident.events.slice(0, MAX_EVENTS_TO_SEND).map(e => ({
    message: e.message.slice(0, 2000),
    level: e.level,
    timestamp: e.timestamp,
    parsed: e.parsed,
  }));

  const systemPrompt = `You are an expert software debugger. Analyze error logs and provide a concise diagnosis.

Return your response as JSON with this structure:
{
  "title": "Short error title (max 60 chars)",
  "rootCause": "Root cause analysis (max 200 chars)",
  "suggestedFix": "Concrete fix suggestion (max 200 chars)",
  "confidence": 0.0 to 1.0
}`;

  const userContent = `Service: ${incident.service}
First seen: ${incident.firstSeen}
Last seen: ${incident.lastSeen}

Events:
${JSON.stringify(eventsForBedrock, null, 2)}`;

  const response = await bedrockClient.send(new ConverseCommand({
    modelId,
    system: [{ text: systemPrompt }],
    messages: [{ role: 'user', content: [{ text: userContent }] }],
    inferenceConfig: { maxTokens: MAX_TOKENS, temperature: 0.3, topP: 0.9 },
  }));

  const outputText = response.output?.message?.content?.[0]?.text ?? '';
  const parsed = extractJsonFromBedrockResponse(outputText);

  if (parsed) return parsed;

  // Fallback when model returns plain text instead of JSON
  return {
    title: 'Unknown error',
    rootCause: outputText.slice(0, 200),
    suggestedFix: 'Review logs and monitor for recurrence',
    confidence: 0.5,
  };
}

export async function handler(event: any): Promise<any> {
  try {
    console.log('Received diagnose request:', JSON.stringify(event));

    // API Gateway HTTP API sends body as a string — parse it first
    const body = typeof event.body === 'string' ? JSON.parse(event.body || '{}') : (event.body ?? {});

    const incidentId: string | undefined =
      event.pathParameters?.id ?? body?.incidentId;

    if (!incidentId) {
      return {
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Missing incident ID' }),
      };
    }

    // pk and sk are joined with '#' e.g. "service#windowStart#incident-timestamp"
    const hashIdx = incidentId.indexOf('#');
    if (hashIdx === -1) {
      return {
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Invalid incident ID format' }),
      };
    }

    const pk = incidentId.slice(0, hashIdx);
    const sk = incidentId.slice(hashIdx + 1);

    const getResult = await ddb.send(new GetCommand({
      TableName: process.env.INCIDENTS_TABLE_NAME,
      Key: { pk, sk },
    }));

    const incident = getResult.Item as Incident | undefined;
    if (!incident) {
      return {
        statusCode: 404,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Incident not found' }),
      };
    }

    const diagnosis = await callBedrockDiagnose(incident);

    await ddb.send(new UpdateCommand({
      TableName: process.env.INCIDENTS_TABLE_NAME,
      Key: { pk, sk },
      UpdateExpression: 'SET diagnosis = :diagnosis, #st = :status',
      ExpressionAttributeNames: { '#st': 'status' },
      ExpressionAttributeValues: {
        ':diagnosis': diagnosis,
        ':status': 'diagnosed',
      },
    }));

    console.log(`Diagnosis complete for incident ${incidentId}`);

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diagnosisId: `diag-${Date.now()}`,
        incidentId,
        diagnosis,
        status: 'completed',
      }),
    };
  } catch (err: any) {
    console.error('Error diagnosing incident:', err);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Failed to diagnose incident', details: err.message }),
    };
  }
}
