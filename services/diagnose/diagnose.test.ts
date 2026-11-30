import { describe, it, expect } from 'vitest';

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

const MAX_EVENTS_TO_SEND = 5;

export function sanitizeEventsForBedrock(incident: Incident) {
  return incident.events.slice(0, MAX_EVENTS_TO_SEND).map(e => ({
    message: e.message.slice(0, 2000),
    level: e.level,
    timestamp: e.timestamp,
    parsed: e.parsed,
  }));
}

export function extractJsonFromBedrockResponse(outputText: string): object | null {
  const jsonMatch = outputText.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      return JSON.parse(jsonMatch[0]);
    } catch {
      return null;
    }
  }
  return null;
}

describe('Diagnose utility functions', () => {
  it('sanitizes events for Bedrock with size limits', () => {
    const incident: Incident = {
      pk: 'api#1700000000',
      sk: 'incident-1',
      service: 'api',
      firstSeen: '2024-01-01T00:00:00Z',
      lastSeen: '2024-01-01T00:01:00Z',
      status: 'new',
      events: Array.from({ length: 10 }, (_, i) => ({
        timestamp: 1700000000000 + i * 1000,
        message: 'Error message ' + i,
        level: 'ERROR',
        parsed: true,
        correlationId: `req-${i}`,
      })),
    };

    const sanitized = sanitizeEventsForBedrock(incident);

    expect(sanitized).toHaveLength(5); // MAX_EVENTS_TO_SEND
    expect(sanitized[0]).toHaveProperty('message');
    expect(sanitized[0]).toHaveProperty('level');
    expect(sanitized[0]).toHaveProperty('timestamp');
    expect(sanitized[0]).toHaveProperty('parsed');
    expect(sanitized[0]).not.toHaveProperty('correlationId'); // stripped
  });

  it('truncates long messages when sanitizing', () => {
    const incident: Incident = {
      pk: 'api#1700000000',
      sk: 'incident-2',
      service: 'api',
      firstSeen: '2024-01-01T00:00:00Z',
      lastSeen: '2024-01-01T00:00:00Z',
      status: 'new',
      events: [{
        timestamp: 1700000000000,
        message: 'x'.repeat(3000),
        level: 'ERROR',
        parsed: true,
      }],
    };

    const sanitized = sanitizeEventsForBedrock(incident);

    expect(sanitized[0].message.length).toBe(2000);
  });

  it('extracts JSON from Bedrock response', () => {
    const output = `Here's the analysis:
    
    {
      "title": "Null pointer exception",
      "rootCause": "Missing validation",
      "suggestedFix": "Add null check",
      "confidence": 0.85
    }
    
    Hope this helps!`;

    const result = extractJsonFromBedrockResponse(output);

    expect(result).not.toBeNull();
    expect(result).toHaveProperty('title', 'Null pointer exception');
    expect(result).toHaveProperty('confidence', 0.85);
  });

  it('returns null when no JSON found', () => {
    const output = 'This is plain text with no JSON';

    const result = extractJsonFromBedrockResponse(output);

    expect(result).toBeNull();
  });

  it('returns null for malformed JSON', () => {
    const output = '{ invalid json structure }';

    const result = extractJsonFromBedrockResponse(output);

    expect(result).toBeNull();
  });
});
