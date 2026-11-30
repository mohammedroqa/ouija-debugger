import { describe, it, expect } from 'vitest';

// Pure function exports for testing
interface ParsedLogEvent {
  timestamp: number;
  message: string;
  level: string;
  service?: string;
  correlationId?: string;
  stack?: string;
  parsed: boolean;
}

export function parseLogEvent(logLine: string): ParsedLogEvent {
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

describe('parseLogEvent', () => {
  it('parses structured JSON log event', () => {
    const input = JSON.stringify({
      timestamp: 1700000000000,
      level: 'error',
      message: 'Database connection failed',
      service: 'api',
      correlationId: 'req-123',
      stack: 'Error: DB timeout\n  at connect()',
    });

    const result = parseLogEvent(input);

    expect(result.parsed).toBe(true);
    expect(result.level).toBe('ERROR');
    expect(result.message).toBe('Database connection failed');
    expect(result.service).toBe('api');
    expect(result.correlationId).toBe('req-123');
    expect(result.stack).toContain('DB timeout');
  });

  it('parses plain text log event as fallback', () => {
    const input = 'Some unstructured error message';

    const result = parseLogEvent(input);

    expect(result.parsed).toBe(false);
    expect(result.level).toBe('INFO');
    expect(result.message).toBe(input);
  });

  it('truncates long messages', () => {
    const longMessage = 'x'.repeat(3000);
    const input = JSON.stringify({ level: 'WARN', message: longMessage });

    const result = parseLogEvent(input);

    expect(result.message.length).toBe(2000);
  });

  it('truncates long stacks', () => {
    const longStack = 'line\n'.repeat(3000);
    const input = JSON.stringify({ level: 'ERROR', message: 'err', stack: longStack });

    const result = parseLogEvent(input);

    expect(result.stack?.length).toBe(10000);
  });
});
