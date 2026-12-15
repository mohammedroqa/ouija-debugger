import { CloudWatchClient, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import * as zlib from 'zlib';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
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

let _cloudWatchClient: CloudWatchClient | undefined;
function getCloudWatchClient(): CloudWatchClient {
  if (!_cloudWatchClient) _cloudWatchClient = new CloudWatchClient({});
  return _cloudWatchClient;
}

export interface ParsedLogEvent {
  timestamp: number;
  message: string;
  level: string;
  service?: string;
  correlationId?: string;
  stack?: string;
  parsed: boolean;
  sourceEventId?: string;
}

export interface Incident {
  pk: string;
  sk: string;
  service: string;
  firstSeen: string;
  lastSeen: string;
  status: string;
  events: ParsedLogEvent[];
  version: number;
  processedSourceEventIds?: string[];
}

export function sourceEventIdentity(event: ParsedLogEvent): string {
  return event.sourceEventId || event.correlationId || `${event.timestamp}:${event.message}`;
}

export function incidentIdFor(events: ParsedLogEvent[]): string {
  const service = events[0].service || 'unknown';
  const windowStart = getWindowStart(events[0].timestamp);
  return `${service}#${windowStart}#incident-${windowStart}`;
}

function emitTask0EventPersisted(events: ParsedLogEvent[]): void {
  const persistedAtMs = Date.now();
  const incidentId = incidentIdFor(events);
  for (const event of events) {
    console.log(JSON.stringify({
      type: 'Task0EventPersisted',
      sourceEventId: event.sourceEventId || null,
      correlationId: event.correlationId || null,
      sourceTimestampMs: event.timestamp,
      persistedAtMs,
      service: event.service || 'unknown',
      incidentId,
    }));
  }
}

async function emitPersistenceExhaustion(): Promise<void> {
  try {
    await getCloudWatchClient().send(new PutMetricDataCommand({
      Namespace: 'Ouija/Ingestion',
      MetricData: [{
        MetricName: 'PersistenceRetryExhausted',
        Value: 1,
        Unit: 'Count',
        Dimensions: [{ Name: 'FunctionName', Value: 'ouija-ingest-fn' }],
      }],
    }));
  } catch (error) {
    console.error('Failed to publish PersistenceRetryExhausted metric:', error);
  }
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

export class IncidentConflictError extends Error {
  readonly name = 'IncidentConflictError';
  constructor(message: string) {
    super(message);
  }
}

async function readIncident(pk: string, sk: string): Promise<Incident | undefined> {
  const response = await getDdbDocClient().send(new GetCommand({
    TableName: process.env.INCIDENTS_TABLE_NAME,
    Key: { pk, sk },
    ConsistentRead: true,
  }));
  return response?.Item as Incident | undefined;
}

function processedIds(incident: Incident): Set<string> {
  const ids = new Set(incident.processedSourceEventIds || []);
  for (const event of incident.events || []) ids.add(sourceEventIdentity(event));
  return ids;
}

async function putOrUpdateIncident(events: ParsedLogEvent[]): Promise<void> {
  const service = events[0].service || 'unknown';
  const windowStart = getWindowStart(events[0].timestamp);
  const pk = `${service}#${windowStart}`;
  const sk = `incident-${windowStart}`;
  const incident = await readIncident(pk, sk);

  if (!incident) {
    try {
      await getDdbDocClient().send(new PutCommand({
        TableName: process.env.INCIDENTS_TABLE_NAME,
        Item: {
          pk,
          sk,
          service,
          firstSeen: new Date(Math.min(...events.map(event => event.timestamp))).toISOString(),
          lastSeen: new Date(Math.max(...events.map(event => event.timestamp))).toISOString(),
          status: 'new',
          events,
          version: 1,
          processedSourceEventIds: new Set(events.map(sourceEventIdentity)),
        },
        ConditionExpression: 'attribute_not_exists(pk)',
        ReturnValues: 'NONE',
      }));
      console.log(`Created incident: ${pk}#${sk}`);
      emitTask0EventPersisted(events);
      return;
    } catch (error) {
      if ((error as { name?: string }).name !== 'ConditionalCheckFailedException') throw error;
    }
    const concurrentIncident = await readIncident(pk, sk);
    if (!concurrentIncident) throw new IncidentConflictError('Incident changed during persistence');
    await updateExistingIncident(concurrentIncident, events);
    return;
  }

  await updateExistingIncident(incident, events);
}

async function updateExistingIncident(incident: Incident, events: ParsedLogEvent[]): Promise<void> {
  const existingIds = processedIds(incident);
  const newEvents = events.filter(event => !existingIds.has(sourceEventIdentity(event)));
  if (newEvents.length === 0) {
    console.log(`Skipped already processed incident group: ${incident.pk}#${incident.sk}`);
    return;
  }

  const version = typeof incident.version === 'number' ? incident.version : 0;
  const remainingCapacity = Math.max(0, MAX_EVENTS_PER_INCIDENT - (incident.events || []).length);
  const storedNewEvents = newEvents.slice(0, remainingCapacity);
  const allSourceIds = [...existingIds, ...newEvents.map(sourceEventIdentity)];
  const newEventsByTimestamp = [...(incident.events || []), ...storedNewEvents];

  try {
    await getDdbDocClient().send(new UpdateCommand({
      TableName: process.env.INCIDENTS_TABLE_NAME,
      Key: { pk: incident.pk, sk: incident.sk },
      UpdateExpression: 'SET #events = :allEvents, #processed = :processed, lastSeen = :lastSeen, #ver = :nextVersion',
      ExpressionAttributeNames: {
        '#events': 'events',
        '#processed': 'processedSourceEventIds',
        '#ver': 'version',
      },
      ExpressionAttributeValues: {
        ':allEvents': newEventsByTimestamp,
        ':processed': new Set(allSourceIds),
        ':lastSeen': new Date(Math.max(...newEvents.map(event => event.timestamp), ...((incident.events || []).map(event => event.timestamp)))).toISOString(),
        ':nextVersion': version + 1,
        ':expectedVersion': version,
      },
      ConditionExpression: 'attribute_exists(pk) AND #ver = :expectedVersion',
      ReturnValues: 'NONE',
    }));
  } catch (error) {
    if ((error as { name?: string }).name === 'ConditionalCheckFailedException') {
      throw new IncidentConflictError('Incident version changed during persistence');
    }
    throw error;
  }

  console.log(`Updated incident: ${incident.pk}#${incident.sk}`);
  emitTask0EventPersisted(newEvents);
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
    logEvents?: Array<{ id: string; timestamp: number; message: string }>;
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
    parsed.sourceEventId = logEvent.id;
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
          await emitPersistenceExhaustion();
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
