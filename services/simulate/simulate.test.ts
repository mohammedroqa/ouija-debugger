import { describe, it, expect } from 'vitest';
import * as zlib from 'zlib';

// Extracted pure function for testing without AWS
function buildCwLogsPayload(scenario: {
  service: string;
  events: Array<{ level: string; message: string; stack?: string; correlationId?: string }>;
}, correlationId: string): string {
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
    logStream: `2024/01/01/[$LATEST]simtest`,
    subscriptionFilters: ['IngestSubscription'],
    logEvents: cwLogEvents,
  };

  const json = JSON.stringify(cwPayload);
  const compressed = zlib.gzipSync(Buffer.from(json, 'utf8'));
  return compressed.toString('base64');
}

describe('buildCwLogsPayload', () => {
  it('produces base64-encoded gzip JSON', () => {
    const payload = buildCwLogsPayload(
      { service: 'api', events: [{ level: 'ERROR', message: 'DB down' }] },
      'req-123'
    );

    const decoded = JSON.parse(zlib.gunzipSync(Buffer.from(payload, 'base64')).toString('utf8'));

    expect(decoded.messageType).toBe('DATA_MESSAGE');
    expect(decoded.logGroup).toBe('/aws/lambda/api-fn');
    expect(decoded.logEvents).toHaveLength(1);
  });

  it('embeds correlationId in each event message', () => {
    const payload = buildCwLogsPayload(
      { service: 'worker', events: [{ level: 'WARN', message: 'slow query' }] },
      'trace-abc'
    );

    const decoded = JSON.parse(zlib.gunzipSync(Buffer.from(payload, 'base64')).toString('utf8'));
    const eventMsg = JSON.parse(decoded.logEvents[0].message);

    expect(eventMsg.correlationId).toBe('trace-abc');
    expect(eventMsg.level).toBe('WARN');
  });

  it('handles multiple events with incrementing timestamps', () => {
    const payload = buildCwLogsPayload(
      {
        service: 'api',
        events: [
          { level: 'WARN', message: 'first' },
          { level: 'ERROR', message: 'second' },
          { level: 'FATAL', message: 'third' },
        ],
      },
      'req-456'
    );

    const decoded = JSON.parse(zlib.gunzipSync(Buffer.from(payload, 'base64')).toString('utf8'));

    expect(decoded.logEvents).toHaveLength(3);
    expect(decoded.logEvents[1].timestamp).toBeGreaterThan(decoded.logEvents[0].timestamp);
    expect(decoded.logEvents[2].timestamp).toBeGreaterThan(decoded.logEvents[1].timestamp);
  });

  it('omits stack field when not provided', () => {
    const payload = buildCwLogsPayload(
      { service: 'api', events: [{ level: 'ERROR', message: 'no stack' }] },
      'req-789'
    );

    const decoded = JSON.parse(zlib.gunzipSync(Buffer.from(payload, 'base64')).toString('utf8'));
    const eventMsg = JSON.parse(decoded.logEvents[0].message);

    expect(eventMsg).not.toHaveProperty('stack');
  });
});
