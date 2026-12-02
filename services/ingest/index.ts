import * as zlib from 'zlib';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { Context } from 'aws-lambda';

const MAX_RETRIES = 2;
const BASE_BACKOFF_MS = 25;
const MAX_EVENTS_PER_INCIDENT = 50;
const WINDOW_SECONDS = 60;

const ddbClient = new DynamoDBClient({});
const ddbDocClient = DynamoDBDocumentClient.from(ddbClient, {
  marshallOptions: { removeUndefinedValues: true },
});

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

function normalizeTimestamp(ts: unknown): number {
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (typeof ts === 'string') {
    const parsed = Date.parse(ts);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return Date.now();
}

function decodeBase64Gzip(base64Data: string): string {
  const binary = Buffer.from(base64Data, 'base64');
  // Support both gzip-compressed CloudWatch payloads (0x1f 0x8b) and plain base64 JSON in tests
  if (binary.length >= 2 && binary[0] === 0x1f && binary[1] === 0x8b) {
    return zlib.gunzipSync(binary).toString('utf8');
  }
  return binary.toString('utf8');
}

function parseLogEvent(logLine: string, fallbackTimestamp?: number): ParsedLogEvent {
  // Strip Lambda log prefix: "2026-11-30T...Z\t{requestId}\t{LEVEL}\t{payload}\n"
  const stripped = logLine.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\t[0-9a-f-]+\t(?:INFO|WARN|ERROR|FATAL|DEBUG)\t/, '').trim();

  for (const candidate of [stripped, logLine]) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed.level && parsed.message) {
        return {
          timestamp: normalizeTimestamp(parsed.timestamp ?? fallbackTimestamp),
          message: String(parsed.message).slice(0, 2000),
          level: String(parsed.level).toUpperCase(),
          service: parsed.service,
          correlationId: parsed.correlationId,
          stack: parsed.stack ? String(parsed.stack).slice(0, 10000) : undefined,
          parsed: true,
        };
      }
    } catch {
      // try next candidate
    }
  }

  // Plain text parsing
  const message = String(logLine).slice(0, 2000);
  const levelMatch = message.match(/\b(FATAL|ERROR|WARN|INFO)\b/i);
  return {
    timestamp: normalizeTimestamp(fallbackTimestamp),
    message,
    level: levelMatch ? levelMatch[1].toUpperCase() : 'INFO',
    parsed: false,
  };
}

function getWindowStart(tsMs: number): number {
  const windowMs = WINDOW_SECONDS * 1000;
  return tsMs - (tsMs % windowMs);
}

function groupEvents(events: ParsedLogEvent[]): ParsedLogEvent[][] {
  const groups = new Map<string, ParsedLogEvent[]>();

  for (const event of events) {
    const service = event.service || 'unknown';
    const windowStart = getWindowStart(event.timestamp);
    const key = `${service}#${windowStart}`;
    const existing = groups.get(key) ?? [];
    if (existing.length < MAX_EVENTS_PER_INCIDENT) {
      existing.push(event);
      groups.set(key, existing);
    }
  }

  return Array.from(groups.values());
}

async function putOrUpdateIncidentConditional(events: ParsedLogEvent[]): Promise<void> {
  const service = events[0].service || 'unknown';
  const windowStart = getWindowStart(events[0].timestamp);
  const pk = `${service}#${windowStart}`;
  const sk = `incident-${windowStart}`;
  const timestamps = events.map(e => e.timestamp);
  const firstSeenIso = new Date(Math.min(...timestamps)).toISOString();
  const lastSeenIso = new Date(Math.max(...timestamps)).toISOString();

  const params = {
    TableName: process.env.INCIDENTS_TABLE_NAME,
    Item: {
      pk,
      sk,
      service,
      firstSeen: firstSeenIso,
      lastSeen: lastSeenIso,
      status: 'new',
      events: events.slice(0, MAX_EVENTS_PER_INCIDENT),
      version: 1,
    },
    ConditionExpression: 'attribute_not_exists(pk)',
    ReturnValues: 'NONE' as const,
  };

  try {
    await ddbDocClient.send(new PutCommand(params));
    console.log(`Created incident: ${pk}#${sk}`);
  } catch (err: any) {
    if (err.name === 'ConditionalCheckFailedException') {
      const updateParams = {
        TableName: process.env.INCIDENTS_TABLE_NAME,
        Key: { pk, sk },
        UpdateExpression: 'SET #events = list_append(#events, :newEvents), lastSeen = :lastSeen, #ver = if_not_exists(#ver, :zero) + :inc',
        ExpressionAttributeNames: {
          '#events': 'events',
          '#ver': 'version',
        },
        ExpressionAttributeValues: {
          ':newEvents': events.slice(0, MAX_EVENTS_PER_INCIDENT),
          ':lastSeen': lastSeenIso,
          ':inc': 1,
          ':zero': 0,
        },
        ConditionExpression: 'attribute_exists(pk)',
        ReturnValues: 'NONE' as const,
      };

      await ddbDocClient.send(new UpdateCommand(updateParams));
      console.log(`Updated incident: ${pk}#${sk}`);
    } else {
      throw err;
    }
  }
}

export async function handler(event: CloudWatchLog, _context?: Context): Promise<void> {
  try {
    console.log('Received CloudWatch log event');

    const jsonString = decodeBase64Gzip(event.awslogs.data);
    const logData = JSON.parse(jsonString);

    const logEvents: ParsedLogEvent[] = [];
    for (const logEvent of logData.logEvents || []) {
      const parsed = parseLogEvent(logEvent.message, logEvent.timestamp);
      if (parsed.level === 'ERROR' || parsed.level === 'FATAL' || parsed.level === 'WARN') {
        logEvents.push(parsed);
      }
    }

    if (logEvents.length === 0) {
      console.log('No error events to process');
      return;
    }

    const groups = groupEvents(logEvents);
    console.log(`Grouped into ${groups.length} incident group(s)`);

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
