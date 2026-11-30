import * as zlib from 'zlib';

/**
 * Simulate Lambda: builds a realistic CloudWatch Logs subscription payload
 * and directly invokes the ingest Lambda in-process (same event shape as a
 * real CW Logs subscription filter), so the whole ingest→DynamoDB path runs
 * end-to-end without needing a real CloudWatch log group.
 */

import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';

const lambdaClient = new LambdaClient({});

const corsHeaders = { 
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const SCENARIO_TEMPLATES: Record<string, LogScenario> = {
  'db-connection-failed': {
    service: 'ouija-api',
    events: [
      {
        level: 'ERROR',
        message: 'Failed to acquire connection from pool',
        stack: 'Error: Connection timeout after 5000ms\n  at Pool.acquire (/opt/node_modules/pg/lib/pool.js:87)\n  at async queryDB (/var/task/index.js:142)',
        correlationId: undefined,
      },
      {
        level: 'WARN',
        message: 'Retrying database connection (attempt 2/3)',
        stack: undefined,
        correlationId: undefined,
      },
      {
        level: 'FATAL',
        message: 'All retry attempts exhausted. Database unreachable.',
        stack: 'Error: Max retries exceeded\n  at withRetry (/var/task/index.js:67)',
        correlationId: undefined,
      },
    ],
  },
  'null-pointer': {
    service: 'ouija-worker',
    events: [
      {
        level: 'ERROR',
        message: "Cannot read properties of undefined (reading 'userId')",
        stack: "TypeError: Cannot read properties of undefined (reading 'userId')\n  at processPayment (/var/task/billing.js:234)\n  at handler (/var/task/index.js:12)",
        correlationId: undefined,
      },
    ],
  },
  'memory-oom': {
    service: 'ouija-processor',
    events: [
      {
        level: 'WARN',
        message: 'Memory usage at 89% (1835MB / 2048MB)',
        stack: undefined,
        correlationId: undefined,
      },
      {
        level: 'ERROR',
        message: 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory',
        stack: 'FATAL ERROR: Reached heap limit\n  native\n  WriteStream.write (node:internal/streams/writable)',
        correlationId: undefined,
      },
    ],
  },
  'rate-limit': {
    service: 'ouija-ingest',
    events: [
      {
        level: 'WARN',
        message: 'Downstream API returned 429 Too Many Requests',
        stack: undefined,
        correlationId: undefined,
      },
      {
        level: 'ERROR',
        message: 'Failed to deliver event batch after 3 retries: rate limit exceeded',
        stack: 'Error: HTTP 429\n  at assertOk (/var/task/http.js:44)\n  at postBatch (/var/task/deliver.js:88)',
        correlationId: undefined,
      },
    ],
  },
  'custom': {
    service: 'ouija-custom',
    events: [],
  },
};

interface LogScenario {
  service: string;
  events: Array<{
    level: string;
    message: string;
    stack?: string;
    correlationId?: string;
  }>;
}

function buildCwLogsPayload(scenario: LogScenario, correlationId: string): string {
  const now = Date.now();
  const cwLogEvents = scenario.events.map((e, i) => ({
    id: `sim-${now}-${i}`,
    timestamp: now + i * 100,
    message: JSON.stringify({
      timestamp: now + i * 100,
      level: e.level,
      message: e.message,
      service: scenario.service,
      correlationId,
      ...(e.stack ? { stack: e.stack } : {}),
    }),
  }));

  const cwPayload = {
    messageType: 'DATA_MESSAGE',
    owner: '000000000000',
    logGroup: `/aws/lambda/${scenario.service}-fn`,
    logStream: `2024/01/01/[$LATEST]sim${Date.now()}`,
    subscriptionFilters: ['IngestSubscription'],
    logEvents: cwLogEvents,
  };

  const json = JSON.stringify(cwPayload);
  const compressed = zlib.gzipSync(Buffer.from(json, 'utf8'));
  return compressed.toString('base64');
}

export async function handler(event: any): Promise<any> {
  try {
    const body = typeof event.body === 'string' ? JSON.parse(event.body || '{}') : (event.body || {});
    const scenarioName: string = body.scenario || 'db-connection-failed';
    const ingestFunctionName = process.env.INGEST_FUNCTION_NAME;
    const correlationId = `sim-${Date.now()}`;

    // Look up or build scenario
    let scenario: LogScenario;
    if (scenarioName === 'custom' && body.events?.length > 0) {
      scenario = {
        service: body.service || 'ouija-custom',
        events: body.events.map((e: any) => ({
          level: (e.level || 'ERROR').toUpperCase(),
          message: String(e.message || 'Simulated error'),
          stack: e.stack,
          correlationId,
        })),
      };
    } else if (SCENARIO_TEMPLATES[scenarioName]) {
      scenario = {
        ...SCENARIO_TEMPLATES[scenarioName],
        events: SCENARIO_TEMPLATES[scenarioName].events.map(e => ({ ...e, correlationId })),
      };
    } else {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({
          error: `Unknown scenario "${scenarioName}". Valid: ${Object.keys(SCENARIO_TEMPLATES).join(', ')}`,
        }),
      };
    }

    if (!ingestFunctionName) {
      return {
        statusCode: 500,
        headers: corsHeaders,
        body: JSON.stringify({ error: 'INGEST_FUNCTION_NAME env var not set' }),
      };
    }

    // Build the CloudWatch Logs payload and invoke ingest
    const cwBase64 = buildCwLogsPayload(scenario, correlationId);
    const ingestEvent = { awslogs: { data: cwBase64 } };

    const result = await lambdaClient.send(new InvokeCommand({
      FunctionName: ingestFunctionName,
      InvocationType: 'RequestResponse',
      Payload: Buffer.from(JSON.stringify(ingestEvent)),
    }));

    const functionError = result.FunctionError;
    if (functionError) {
      const errorPayload = result.Payload ? JSON.parse(Buffer.from(result.Payload).toString()) : {};
      return {
        statusCode: 502,
        headers: corsHeaders,
        body: JSON.stringify({
          error: 'Ingest function error',
          details: errorPayload,
        }),
      };
    }

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'simulated',
        scenario: scenarioName,
        service: scenario.service,
        correlationId,
        eventCount: scenario.events.length,
        message: 'Log events injected into ingest pipeline. Check /incidents in a few seconds.',
      }),
    };
  } catch (err: any) {
    console.error('Simulate error:', err);
    return {
      statusCode: 500,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'Simulation failed', details: err.message }),
    };
  }
}
