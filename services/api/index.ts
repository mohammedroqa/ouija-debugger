import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';

const ddbDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const lambdaClient = new LambdaClient({});

interface Incident {
  pk: string;
  sk: string;
  service: string;
  firstSeen: string;
  lastSeen: string;
  status: string;
  events: any[];
  diagnosis?: {
    title: string;
    rootCause: string;
    suggestedFix: string;
    confidence: number;
  };
}

function parseIncidentId(rawId: string): { pk: string; sk: string } | null {
  const decoded = decodeURIComponent(rawId);
  // Incident ID format: service#timestamp#incident-timestamp
  // Example: ouija-api#1796168160000#incident-1796168160000
  const firstHash = decoded.indexOf('#');
  if (firstHash <= 0) return null;
  const secondHash = decoded.indexOf('#', firstHash + 1);
  if (secondHash <= 0 || secondHash === decoded.length - 1) return null;
  return {
    pk: decoded.slice(0, secondHash),
    sk: decoded.slice(secondHash + 1),
  };
}

const corsHeaders = { 
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function handler(event: any): Promise<any> {
  try {
    const path: string = event.rawPath || event.path || '/';
    const httpMethod: string = event.requestContext?.http?.method || event.httpMethod || 'GET';

    console.log(`Received ${httpMethod} ${path}`);

    // Handle preflight CORS
    if (httpMethod === 'OPTIONS') {
      return {
        statusCode: 204,
        headers: corsHeaders,
        body: '',
      };
    }

    // GET /incidents - List all incidents
    if (path === '/incidents' && httpMethod === 'GET') {
      const scanParams = {
        TableName: process.env.INCIDENTS_TABLE_NAME,
        ProjectionExpression: 'pk, sk, service, firstSeen, lastSeen, #st, #e, diagnosis',
        ExpressionAttributeNames: {
          '#e': 'events',
          '#st': 'status',
        },
      };

      const result = await ddbDocClient.send(new ScanCommand(scanParams));
      const items = (result.Items ?? []) as Incident[];

      const incidents = items
        .map(item => ({
          incidentId: `${item.pk}#${item.sk}`,
          service: item.service,
          firstSeen: item.firstSeen,
          lastSeen: item.lastSeen,
          status: item.status,
          eventCount: item.events?.length || 0,
          diagnosis: item.diagnosis,
        }))
        .sort((a, b) => (b.lastSeen || '').localeCompare(a.lastSeen || ''));

      return {
        statusCode: 200,
        headers: corsHeaders,
        body: JSON.stringify(incidents),
      };
    }

    // POST /incidents/{id}/diagnose - Trigger diagnosis
    if (path.startsWith('/incidents/') && path.endsWith('/diagnose') && httpMethod === 'POST') {
      const rawId = event.pathParameters?.id
        ?? path.slice('/incidents/'.length, path.length - '/diagnose'.length);
      const incidentId = decodeURIComponent(rawId);

      const invokeResult = await lambdaClient.send(new InvokeCommand({
        FunctionName: process.env.DIAGNOSE_FUNCTION_NAME,
        InvocationType: 'RequestResponse',
        Payload: Buffer.from(JSON.stringify({
          pathParameters: { id: incidentId },
        })),
      }));

      const payload = invokeResult.Payload
        ? JSON.parse(Buffer.from(invokeResult.Payload).toString('utf8'))
        : {};

      return {
        statusCode: payload.statusCode || 200,
        headers: corsHeaders,
        body: payload.body || '{}',
      };
    }

    // GET /incidents/{id} - Get single incident
    if (path.startsWith('/incidents/') && httpMethod === 'GET') {
      const rawId = event.pathParameters?.id ?? path.slice('/incidents/'.length);
      const key = parseIncidentId(rawId);

      if (!key) {
        return {
          statusCode: 400,
          headers: corsHeaders,
          body: JSON.stringify({ error: 'Invalid incident ID format' }),
        };
      }

      const getResult = await ddbDocClient.send(new GetCommand({
        TableName: process.env.INCIDENTS_TABLE_NAME,
        Key: key,
      }));

      const incident = getResult.Item as Incident | undefined;
      if (!incident) {
        return {
          statusCode: 404,
          headers: corsHeaders,
          body: JSON.stringify({ error: 'Incident not found' }),
        };
      }

      return {
        statusCode: 200,
        headers: corsHeaders,
        body: JSON.stringify({
          incidentId: `${incident.pk}#${incident.sk}`,
          service: incident.service,
          firstSeen: incident.firstSeen,
          lastSeen: incident.lastSeen,
          status: incident.status,
          eventCount: incident.events?.length || 0,
          events: incident.events?.slice(0, 10),
          diagnosis: incident.diagnosis,
        }),
      };
    }

    return {
      statusCode: 404,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'Not found' }),
    };
  } catch (err: any) {
    console.error('Error handling request:', err);
    return {
      statusCode: 500,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'Internal server error', details: err.message }),
    };
  }
}
