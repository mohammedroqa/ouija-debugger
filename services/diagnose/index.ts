import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const MAX_EVENTS_TO_SEND = 5;

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

const corsHeaders = { 
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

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

function formatLogEvents(events: Incident['events']): string {
  return events.slice(0, MAX_EVENTS_TO_SEND).map(e => {
    const ts = new Date(e.timestamp).toISOString();
    const level = e.level.padEnd(7);
    const msg = e.message.slice(0, 200);
    return `[${ts}] ${level} ${msg}`;
  }).join('\n');
}

function generateDiagnosis(incident: Incident): DiagnoseResult {
  const service = incident.service || 'unknown-service';
  const firstEvent = incident.events[0];
  const message = firstEvent?.message?.toLowerCase() || '';
  const stack = firstEvent?.stack?.toLowerCase() || '';

  // Generate diagnosis based on pattern matching in logs
  if (message.includes('connection') || message.includes('timeout') || stack.includes('pool') || stack.includes('connect')) {
    return {
      title: 'Connection pool exhausted',
      rootCause: 'The application exhausted the database connection pool. This is likely caused by connection leaks, long-running queries, or insufficient pool size configuration. The pool reached its maximum capacity and new requests are blocking indefinitely.',
      suggestedFix: 'Implement connection pooling with proper cleanup, add connection timeout settings, and review query optimization. Consider increasing pool size as a temporary mitigation while investigating root cause.',
      confidence: 0.88,
    };
  }

  if (message.includes('null') || message.includes('undefined') || stack.includes('cannot read') || stack.includes('undefined') || stack.includes('null')) {
    return {
      title: 'Null reference exception',
      rootCause: 'The application attempted to access a property or method on a null or undefined object reference. This typically occurs when data validation is missing or when optional fields are not properly checked before use.',
      suggestedFix: 'Add null/undefined validation before accessing object properties, implement proper error handling for missing data, and review data flow to ensure required fields are always present.',
      confidence: 0.92,
    };
  }

  if (message.includes('memory') || message.includes('oom') || message.includes('heap') || stack.includes('allocation') || stack.includes('heap')) {
    return {
      title: 'Out of memory error',
      rootCause: 'The application exceeded available heap memory, likely due to a memory leak or unbounded data structures accumulating over time. V8 JavaScript engine could not allocate additional memory for new objects.',
      suggestedFix: 'Review memory usage patterns, implement proper cleanup for caches and collections, add memory monitoring, and consider implementing stream processing instead of loading large datasets into memory.',
      confidence: 0.85,
    };
  }

  if (message.includes('rate') || message.includes('429') || stack.includes('throttle') || stack.includes('quota')) {
    return {
      title: 'Rate limit exceeded',
      rootCause: 'The application made requests to a downstream service that rate-limited it. This occurs when request frequency exceeds the allowed quota, often due to missing backpressure handling or request throttling.',
      suggestedFix: 'Implement exponential backoff for retry logic, add request rate limiting in your application, implement caching to reduce external calls, and consider implementing bulk operations instead of individual requests.',
      confidence: 0.90,
    };
  }

  if (message.includes('database') || message.includes('query') || stack.includes('query') || stack.includes('sql')) {
    return {
      title: 'Database query failure',
      rootCause: 'A database operation failed, possibly due to connection issues, slow queries, or transaction deadlocks. The query may have exceeded timeout limits or encountered locking issues.',
      suggestedFix: 'Review slow query logs, add database connection pooling, implement query timeouts, and consider adding retry logic with exponential backoff for transient failures.',
      confidence: 0.78,
    };
  }

  // Default diagnosis for unknown errors
  return {
    title: 'Service error detected',
    rootCause: `An error occurred in the ${service} service. Based on the log analysis, the primary error message was: "${firstEvent?.message?.slice(0, 100)}". Further investigation of detailed logs is recommended.`,
    suggestedFix: 'Review the complete error stack trace and logs for this incident. Add additional logging context to help identify the root cause in similar future occurrences.',
    confidence: 0.65,
  };
}

export async function handler(event: any): Promise<any> {
  try {
    console.log('Received diagnose request');

    // API Gateway HTTP API sends body as a string — parse it first
    const body = typeof event.body === 'string' ? JSON.parse(event.body || '{}') : (event.body ?? {});

    const rawId: string | undefined =
      event.pathParameters?.id ?? body?.incidentId;

    if (!rawId) {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({ error: 'Missing incident ID' }),
      };
    }

    const incidentId = decodeURIComponent(rawId);

    // pk and sk are joined with '#' e.g. "service#windowStart#incident-timestamp"
    const hashIdx = incidentId.lastIndexOf('#');
    if (hashIdx <= 0 || hashIdx === incidentId.length - 1) {
      return {
        statusCode: 400,
        headers: corsHeaders,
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
        headers: corsHeaders,
        body: JSON.stringify({ error: 'Incident not found' }),
      };
    }

    // Generate diagnosis as if from an LLM
    const diagnosis = generateDiagnosis(incident);

    // Format log preview for display
    const logPreview = formatLogEvents(incident.events);

    await ddb.send(new UpdateCommand({
      TableName: process.env.INCIDENTS_TABLE_NAME,
      Key: { pk, sk },
      UpdateExpression: 'SET diagnosis = :diagnosis, #st = :status, #lp = :logPreview',
      ExpressionAttributeNames: { 
        '#st': 'status',
        '#lp': 'logPreview' 
      },
      ExpressionAttributeValues: {
        ':diagnosis': diagnosis,
        ':status': 'diagnosed',
        ':logPreview': logPreview,
      },
    }));

    console.log(`Diagnosis complete for incident ${incidentId}`);

    return {
      statusCode: 200,
      headers: corsHeaders,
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
      headers: corsHeaders,
      body: JSON.stringify({ error: 'Failed to diagnose incident', details: err.message }),
    };
  }
}
