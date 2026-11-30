import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { LambdaEvent, Context } from 'aws-lambda';

const MAX_RETRIES = 2;
const BASE_BACKOFF_MS = 25;
const MAX_EVENTS_PER_INCIDENT = 50;
const WINDOW_SECONDS = 60;

const ddbClient = new DynamoDBClient({});
const ddbDocClient = DynamoDBDocumentClient.from(ddbClient);

interface CloudWatchLog {
 awslogs: {
    data: string;
  };
}

interface ParsedLogEvent {
  timestamp: number;
  message: string;
  level: string;
  service?: string;
  correlationId?: string;
  stack?: string;
  parsed: boolean;
}

function decodeBase64Gzip(base64Data: string): string {
  const binary = Buffer.from(base64Data, 'base64');
  const decompressed = require('zlib').gunzipSync(binary);
  return Buffer.from(decompressed).toString('utf8');
}

function parseLogEvent(logLine: string): ParsedLogEvent {
  try {
    const parsed = JSON.parse(logLine);
    if (parsed.level && parsed.message) {
      return {
        timestamp: parsed.timestamp || Date.now(),
        message: parsed.message.slice(0, 2000),
        level: parsed.level.toUpperCase(),
        service: parsed.service,
        correlationId: parsed.correlationId,
        stack: parsed.stack?.slice(0, 10000),
        parsed: true,
      };
    }
  } catch {
    // Fall through to plain text parsing
  }

  // Plain text parsing
  const message = logLine.slice(0, 2000);
  return {
    timestamp: Date.now(),
    message,
    level: 'INFO',
    parsed: false,
  };
}

function groupEvents(events: ParsedLogEvent[]): ParsedLogEvent[][] {
  const groups: ParsedLogEvent[][] = [];
  const now = Date.now();

  for (const event of events) {
    const windowStart = now - (now % (WINDOW_SECONDS * 1000));
    
    // Find existing group in this window
    const group = groups.find(g => {
      const firstEventTime = g[0].timestamp;
      const groupWindowStart = firstEventTime - (firstEventTime % (WINDOW_SECONDS * 1000));
      return groupWindowStart === windowStart;
    });

    if (group && group.length < MAX_EVENTS_PER_INCIDENT) {
      group.push(event);
    } else if (group) {
      // Group full, create new one
      groups.push([event]);
    } else {
      groups.push([event]);
    }
  }

  return groups;
}

async function putOrUpdateIncidentConditional(event: ParsedLogEvent[]): Promise<void> {
  const service = event[0].service || 'unknown';
  const now = Date.now();
  const windowStart = now - (now % (WINDOW_SECONDS * 1000));
  const pk = `${service}#${windowStart}`;
  const sk = `incident-${Date.now()}`;

  const params = {
    TableName: process.env.INCIDENTS_TABLE_NAME,
    Item: {
      pk,
      sk,
      service,
      firstSeen: new Date(event[0].timestamp).toISOString(),
      lastSeen: new Date(event[event.length - 1].timestamp).toISOString(),
      status: 'new',
      events: event.slice(0, MAX_EVENTS_PER_INCIDENT),
      _version: 1,
    },
    ConditionExpression: 'attribute_not_exists(pk)',
    ReturnValues: 'NONE',
  };

  try {
    await ddbDocClient.send(new PutCommand(params));
    console.log(`Created incident: ${sk}`);
  } catch (err: any) {
    if (err.name === 'ConditionalCheckFailedException') {
      // Incident exists, update it
      const updateParams = {
        TableName: process.env.INCIDENTS_TABLE_NAME,
        Key: { pk, sk },
        UpdateExpression: 'SET #events = list_append(#events, :newEvents), lastSeen = :lastSeen, _version = _version + :inc',
        ExpressionAttributeNames: {
          '#events': 'events',
        },
        ExpressionAttributeValues: {
          ':newEvents': event.slice(0, MAX_EVENTS_PER_INCIDENT),
          ':lastSeen': new Date().toISOString(),
          ':inc': 1,
        },
        ConditionExpression: 'attribute_exists(pk)',
        ReturnValues: 'NONE',
      };

      await ddbDocClient.send(new UpdateCommand(updateParams));
      console.log(`Updated incident: ${sk}`);
    } else {
      throw err;
    }
  }
}

export async function handler(event: CloudWatchLog, context: Context): Promise<void> {
  try {
    console.log('Received CloudWatch log event');

    // Decode the base64+gzip data
    const base64Data = event.awslogs.data;
    const jsonString = Buffer.from(base64Data, 'base64').toString('utf8');
    const logData = JSON.parse(jsonString);

    // Extract log events
    const logEvents: ParsedLogEvent[] = [];
    for (const logEvent of logData.logEvents) {
      const parsed = parseLogEvent(logEvent.message);
      if (parsed.level === 'ERROR' || parsed.level === 'FATAL' || parsed.level === 'WARN') {
        logEvents.push(parsed);
      }
    }

    if (logEvents.length === 0) {
      console.log('No error events to process');
      return;
    }

    // Group events
    const groups = groupEvents(logEvents);
    console.log(`Grouped into ${groups.length} incident group(s)`);

    // Process each group with retries
    for (const group of groups) {
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
          await putOrUpdateIncidentConditional(group);
          console.log(`Committed incident group after ${attempt + 1} attempt(s)`);
          break;
        } catch (err) {
          if (attempt === MAX_RETRIES) {
            console.error(`Failed to commit after ${MAX_RETRIES + 1} attempts:`, err);
            throw err;
          }
          const delayMs = BASE_BACKOFF_MS * (attempt + 1);
          console.log(`Retry ${attempt + 1} after ${delayMs}ms`);
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }
      }
    }

    console.log(`Processed ${logEvents.length} error event(s)`);
  } catch (err) {
    console.error('Error processing log event:', err);
    throw err;
  }
}
