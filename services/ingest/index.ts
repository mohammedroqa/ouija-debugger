import * as zlib from 'zlib';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { Context } from 'aws-lambda';

// Constants
const MAX_RETRIES = 2;
const BASE_BACKOFF_MS = 25;
const MAX_EVENTS_PER_INCIDENT = 50;
const WINDOW_SECONDS = 60;
const MAX_MESSAGE_LENGTH = 2000;
const MAX_STACK_LENGTH = 10000;

let _ddbDocClient: DynamoDBDocumentClient | undefined;
function getDdbDocClient(): DynamoDBDocumentClient {
  if (!_ddbDocClient) {
    _ddbDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true },
    });
  }
  return _ddbDocClient;
}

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

interface Incident {
  pk: string;
  sk: string;
  service: string;
  firstSeen: string;
  lastSeen: string;
  status: string;
  events: ParsedLogEvent[];
  version: number;
}

function normalizeTimestamp(ts: unknown): number {
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (typeof ts === 'string') {
    const parsed = Date.parse(ts);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return Date.now();
}

/**
 * Decode CloudWatch Logs subscription payload (base64+gzip)
 * @param base64Data - The base64-encoded data from CloudWatch
 * @returns The decoded JSON string
 */
export function decodeCloudWatchPayload(base64Data: string): string {
  const binary = Buffer.from(base64Data, 'base64');
  
  // Check for gzip magic bytes (0x1f 0x8b)
  if (binary.length >= 2 && binary[0] === 0x1f && binary[1] === 0x8b) {
    return zlib.gunzipSync(binary).toString('utf8');
  }
  
  // Not gzip-compressed, return as UTF-8 string (for tests)
  return binary.toString('utf8');
}

/**
 * Parse a single log line - handles JSON and plain text, never throws
 * @param logLine - The raw log line to parse
 * @param fallbackTimestamp - Optional timestamp to use if none found
 * @returns ParsedLogEvent with parsed flag indicating success
 */
export function parseLine(logLine: string, fallbackTimestamp?: number): ParsedLogEvent {
  // Strip Lambda log prefix pattern: "2026-11-30T...Z\t{requestId}\t{LEVEL}\t{payload}\n"
  const lambdaLogPrefixRegex = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z\t[0-9a-f-]+\t(?:INFO|WARN|ERROR|FATAL|DEBUG)\t/;
  const stripped = logLine.replace(lambdaLogPrefixRegex, '').trim();
  
  // Try parsing as JSON from both original and stripped
  for (const candidate of [stripped, logLine]) {
    if (!candidate) continue;
    
    try {
      const parsed = JSON.parse(candidate);
      
      // Validate it has required fields
      if (parsed.message !== undefined && parsed.message !== null) {
        return {
          timestamp: normalizeTimestamp(parsed.timestamp ?? fallbackTimestamp),
          message: String(parsed.message).slice(0, MAX_MESSAGE_LENGTH),
          level: String(parsed.level ?? 'INFO').toUpperCase(),
          service: parsed.service ? String(parsed.service) : undefined,
          correlationId: parsed.correlationId ? String(parsed.correlationId) : undefined,
          stack: parsed.stack ? String(parsed.stack).slice(0, MAX_STACK_LENGTH) : undefined,
          parsed: true,
        };
      }
    } catch {
      // Continue to next candidate or plain text parsing
    }
  }
  
  // Plain text parsing - never fails
  const message = String(logLine).slice(0, MAX_MESSAGE_LENGTH);
  const levelMatch = message.match(/\b(FATAL|ERROR|WARN|INFO|DEBUG)\b/i);
  
  return {
    timestamp: normalizeTimestamp(fallbackTimestamp),
    message,
    level: levelMatch ? levelMatch[1].toUpperCase() : 'INFO',
    parsed: false,
  };
}

/**
 * Group events into incidents based on 60-second windows and service
 * @param events - Array of parsed log events
 * @returns Array of event groups, each capped at MAX_EVENTS_PER_INCIDENT
 */
export function groupEvents(events: ParsedLogEvent[]): ParsedLogEvent[][] {
  const groups = new Map<string, ParsedLogEvent[]>();
  
  for (const event of events) {
    // Only group error/warn/fatal events for incident creation
    if (!['ERROR', 'FATAL', 'WARN'].includes(event.level)) {
      continue;
    }
    
    const service = event.service || 'unknown';
    const windowStart = getWindowStart(event.timestamp);
    const key = `${service}#${windowStart}`;
    
    let existing = groups.get(key);
    if (!existing) {
      existing = [];
      groups.set(key, existing);
    }
    
    // Cap at MAX_EVENTS_PER_INCIDENT
    if (existing.length < MAX_EVENTS_PER_INCIDENT) {
      existing.push(event);
    }
  }
  
  return Array.from(groups.values());
}

function getWindowStart(tsMs: number): number {
  const windowMs = WINDOW_SECONDS * 1000;
  return tsMs - (tsMs % windowMs);
}

/**
 * Write incident to DynamoDB with conditional put or update
 */
async function putOrUpdateIncident(events: ParsedLogEvent[]): Promise<void> {
  const service = events[0].service || 'unknown';
  const windowStart = getWindowStart(events[0].timestamp);
  const pk = `${service}#${windowStart}`;
  const sk = `incident-${windowStart}`;
  
  const timestamps = events.map(e => e.timestamp);
  const firstSeen = new Date(Math.min(...timestamps)).toISOString();
  const lastSeen = new Date(Math.max(...timestamps)).toISOString();
  
  const params = {
    TableName: process.env.INCIDENTS_TABLE_NAME,
    Item: {
      pk,
      sk,
      service,
      firstSeen,
      lastSeen,
      status: 'new',
      events: events.slice(0, MAX_EVENTS_PER_INCIDENT),
      version: 1,
    } as Incident,
    ConditionExpression: 'attribute_not_exists(pk)',
    ReturnValues: 'NONE' as const,
  };
  
  try {
    await getDdbDocClient().send(new PutCommand(params));
    console.log(`Created incident: ${pk}#${sk}`);
  } catch (err: any) {
    if (err.name === 'ConditionalCheckFailedException') {
      // Incident exists, update it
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
          ':lastSeen': lastSeen,
          ':inc': 1,
          ':zero': 0,
        },
        ConditionExpression: 'attribute_exists(pk)',
        ReturnValues: 'NONE' as const,
      };
      
      await getDdbDocClient().send(new UpdateCommand(updateParams));
      console.log(`Updated incident: ${pk}#${sk}`);
    } else {
      throw err;
    }
  }
}

/**
 * Main handler for CloudWatch Logs subscription filter
 */
export async function handler(event: CloudWatchLog, _context?: Context): Promise<void> {
  console.log('Received CloudWatch log event');
  
  // Decode the base64+gzip payload
  let jsonString: string;
  try {
    jsonString = decodeCloudWatchPayload(event.awslogs.data);
  } catch (err) {
    console.error('Failed to decode CloudWatch payload:', err);
    throw new Error('Failed to decode CloudWatch payload');
  }
  
  // Parse the log data
  let logData: {
    logEvents?: Array<{ timestamp: number; message: string }>;
  };
  try {
    logData = JSON.parse(jsonString);
  } catch (err) {
    console.error('Failed to parse JSON from CloudWatch payload:', err);
    throw new Error('Failed to parse CloudWatch payload JSON');
  }
  
  // Parse all log events
  const logEvents: ParsedLogEvent[] = [];
  for (const logEvent of logData.logEvents || []) {
    const parsed = parseLine(logEvent.message, logEvent.timestamp);
    logEvents.push(parsed);
  }
  
  console.log(`Parsed ${logEvents.length} log event(s)`);
  
  // Filter to error/warn/fatal events for incident grouping
  const filteredEvents = logEvents.filter(e => 
    ['ERROR', 'FATAL', 'WARN'].includes(e.level)
  );
  
  if (filteredEvents.length === 0) {
    console.log('No error/warn events to process');
    return;
  }
  
  // Group events into incidents
  const groups = groupEvents(filteredEvents);
  console.log(`Grouped into ${groups.length} incident group(s)`);
  
  // Write each group to DynamoDB
  for (const group of groups) {
    if (group.length === 0) continue;
    
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        await putOrUpdateIncident(group);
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
  
  console.log(`Processed ${filteredEvents.length} error/warn event(s)`);
}
