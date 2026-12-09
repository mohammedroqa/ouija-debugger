import { describe, it, expect, beforeEach, vi, Mock } from 'vitest';
import * as zlib from 'zlib';
import * as dynamodb from '@aws-sdk/client-dynamodb';
import * as libDynamodb from '@aws-sdk/lib-dynamodb';
import { parseLine, decodeCloudWatchPayload, groupEvents, handler } from './index';

// Mock AWS SDK clients
vi.mock('@aws-sdk/client-dynamodb');
vi.mock('@aws-sdk/lib-dynamodb');

// Create typed mocks
const mockSend = vi.fn();

// Wire mockSend into DynamoDBDocumentClient.from before any test runs
vi.mocked(libDynamodb.DynamoDBDocumentClient.from).mockReturnValue({
  send: mockSend,
} as unknown as libDynamodb.DynamoDBDocumentClient);

describe('parseLine', () => {
  it('parses JSON log event with all fields', () => {
    const input = JSON.stringify({
      timestamp: 1700000000000,
      level: 'error',
      message: 'Database connection failed',
      service: 'ouija-api',
      correlationId: 'req-123',
      stack: 'Error: DB timeout\n  at connect()',
    });

    const result = parseLine(input);

    expect(result.parsed).toBe(true);
    expect(result.level).toBe('ERROR');
    expect(result.message).toBe('Database connection failed');
    expect(result.service).toBe('ouija-api');
    expect(result.correlationId).toBe('req-123');
    expect(result.timestamp).toBe(1700000000000);
    expect(result.stack).toContain('DB timeout');
  });

  it('parses JSON log with lambda prefix', () => {
    const input = '2026-11-30T12:00:00.000Z\t12345678-1234-1234-1234-123456789012\tERROR\t{"level":"ERROR","message":"Test error"}';
    
    const result = parseLine(input);
    
    expect(result.parsed).toBe(true);
    expect(result.message).toBe('Test error');
    expect(result.level).toBe('ERROR');
  });

  it('parses plain text log as fallback', () => {
    const input = 'Some unstructured message without a level keyword';
    
    const result = parseLine(input);
    
    expect(result.parsed).toBe(false);
    expect(result.level).toBe('INFO');
    expect(result.message).toBe(input);
  });

  it('extracts level from plain text', () => {
    const input = '2024-01-01 ERROR: Something went wrong';
    
    const result = parseLine(input);
    
    expect(result.level).toBe('ERROR');
  });

  it('truncates long messages to 2000 chars', () => {
    const longMessage = 'x'.repeat(3000);
    const input = JSON.stringify({ level: 'WARN', message: longMessage });
    
    const result = parseLine(input);
    
    expect(result.message.length).toBe(2000);
    expect(result.message).toBe('x'.repeat(2000));
  });

  it('truncates long stacks to 10000 chars', () => {
    const longStack = 'line\n'.repeat(3000);
    const input = JSON.stringify({ level: 'ERROR', message: 'err', stack: longStack });
    
    const result = parseLine(input);
    
    expect(result.stack?.length).toBe(10000);
  });

  it('handles empty string input', () => {
    const result = parseLine('');
    
    expect(result.parsed).toBe(false);
    expect(result.message).toBe('');
    expect(result.level).toBe('INFO');
  });

  it('handles malformed JSON gracefully', () => {
    const input = '{invalid json} {more invalid}';
    
    const result = parseLine(input);
    
    expect(result.parsed).toBe(false);
    expect(result.message).toBe(input);
  });

  it('handles null and undefined gracefully', () => {
    expect(() => parseLine(JSON.stringify({ level: null, message: null }))).not.toThrow();
    expect(() => parseLine(JSON.stringify({ level: undefined, message: undefined }))).not.toThrow();
  });

  it('handles very long arbitrary strings without throwing', () => {
    const veryLong = 'a'.repeat(50000);
    expect(() => parseLine(veryLong)).not.toThrow();
    const result = parseLine(veryLong);
    expect(result.message.length).toBe(2000);
  });

  it('handles null byte characters', () => {
    const input = 'test\u0000message';
    const result = parseLine(input);
    expect(result.message).toBe('test\u0000message');
  });
});

describe('decodeCloudWatchPayload', () => {
  it('decodes gzip-compressed CloudWatch payload', () => {
    const original = JSON.stringify({
      messageType: 'DATA_MESSAGE',
      logEvents: [{ id: '1', timestamp: 1000, message: 'test log' }],
    });
    const compressed = zlib.gzipSync(Buffer.from(original, 'utf8'));
    const base64 = compressed.toString('base64');
    
    const result = decodeCloudWatchPayload(base64);
    expect(result).toBe(original);
  });

  it('handles non-gzipped base64 (for tests)', () => {
    const original = '{"test": "data"}';
    const base64 = Buffer.from(original, 'utf8').toString('base64');
    
    const result = decodeCloudWatchPayload(base64);
    expect(result).toBe(original);
  });

  it('handles empty string', () => {
    expect(() => decodeCloudWatchPayload('')).not.toThrow();
  });

  it('handles invalid base64 gracefully', () => {
    expect(() => decodeCloudWatchPayload('not base64!')).not.toThrow();
  });
});

describe('groupEvents', () => {
  it('groups events by service and 60-second window', () => {
    const now = 1700000000000;
    const events = [
      {
        timestamp: now,
        message: 'Error 1',
        level: 'ERROR',
        service: 'api',
        parsed: true,
      },
      {
        timestamp: now + 1000, // Still same window
        message: 'Error 2',
        level: 'ERROR',
        service: 'api',
        parsed: true,
      },
      {
        timestamp: now + 60000, // Next window
        message: 'Error 3',
        level: 'ERROR',
        service: 'api',
        parsed: true,
      },
      {
        timestamp: now,
        message: 'Different service',
        level: 'ERROR',
        service: 'worker',
        parsed: true,
      },
    ];

    const groups = groupEvents(events);

    expect(groups).toHaveLength(3);
    expect(groups[0]).toHaveLength(2); // Same service, same window
    expect(groups[1]).toHaveLength(1); // Same service, next window
    expect(groups[2]).toHaveLength(1); // Different service
  });

  it('caps events per group at 50', () => {
    const now = 1700000000000;
    const events = Array.from({ length: 100 }, (_, i) => ({
      timestamp: now + i * 100,
      message: `Error ${i}`,
      level: 'ERROR',
      service: 'api',
      parsed: true,
    }));

    const groups = groupEvents(events);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(50);
  });

  it('excludes non-error/warn/fatal events from grouping', () => {
    const now = 1700000000000;
    const events = [
      {
        timestamp: now,
        message: 'Info',
        level: 'INFO',
        service: 'api',
        parsed: true,
      },
      {
        timestamp: now + 1000,
        message: 'Warning',
        level: 'WARN',
        service: 'api',
        parsed: true,
      },
      {
        timestamp: now + 2000,
        message: 'Debug',
        level: 'DEBUG',
        service: 'api',
        parsed: true,
      },
    ];

    const groups = groupEvents(events);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(1); // Only WARN is grouped
  });

  it('uses unknown service when service is missing', () => {
    const now = 1700000000000;
    const events = [
      {
        timestamp: now,
        message: 'Error',
        level: 'ERROR',
        parsed: true,
      },
      {
        timestamp: now + 1000,
        message: 'Error 2',
        level: 'ERROR',
        parsed: true,
      },
    ];

    const groups = groupEvents(events);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(2);
  });

  it('is order-independent', () => {
    const now = 1700000000000;
    const events1 = [
      { timestamp: now, message: '1', level: 'ERROR', service: 'api', parsed: true },
      { timestamp: now + 1000, message: '2', level: 'ERROR', service: 'api', parsed: true },
    ];
    const events2 = [
      { timestamp: now + 1000, message: '2', level: 'ERROR', service: 'api', parsed: true },
      { timestamp: now, message: '1', level: 'ERROR', service: 'api', parsed: true },
    ];

    const groups1 = groupEvents(events1);
    const groups2 = groupEvents(events2);

    expect(groups1).toHaveLength(groups2.length);
    expect(groups1[0]).toHaveLength(groups2[0].length);
  });
});

// Property-based tests
describe('parseLine property-based tests', () => {
  it('never throws for any string input', () => {
    // Test various edge cases
    const edgeCases = [
      '\u0000\u0001\u0002', // Null bytes
      ' '.repeat(5000), // Whitespace only
      '[]', // JSON array
      '{}', // Empty object
      '{"level": "error"}', // Missing message
      '{message: "no quotes"}', // Invalid JSON
      'NaN', // Plain text NaN
      'Infinity', // Plain text Infinity
    ];

    edgeCases.forEach(input => {
      expect(() => parseLine(input)).not.toThrow();
    });
  });

  it('message length is always <= 2000 chars', () => {
    // Test with extremely long strings
    for (let i = 0; i < 10; i++) {
      const random = Math.random().toString(36).repeat(1000);
      const result = parseLine(random);
      expect(result.message.length).toBeLessThanOrEqual(2000);
    }
  });
});

// Mock tests for handler and DynamoDB
describe('handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INCIDENTS_TABLE_NAME = 'ouija-incidents';
  });

  it('processes CloudWatch logs successfully', async () => {
    const now = Date.now();
    const cwPayload = {
      messageType: 'DATA_MESSAGE',
      logEvents: [
        { id: '1', timestamp: now, message: '{"level":"ERROR","message":"Test error","service":"test-service"}' },
      ],
    };
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(cwPayload), 'utf8'));
    const base64 = compressed.toString('base64');

    const event = { awslogs: { data: base64 } };

    // Mock DynamoDB responses
    mockSend.mockResolvedValueOnce({});

    await handler(event);

    expect(mockSend).toHaveBeenCalled();
    const putCommandArg = vi.mocked(libDynamodb.PutCommand).mock.calls[0][0];
    expect(putCommandArg.TableName).toBe('ouija-incidents');
  });

  it('handles empty log events array', async () => {
    const cwPayload = {
      messageType: 'DATA_MESSAGE',
      logEvents: [],
    };
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(cwPayload), 'utf8'));
    const base64 = compressed.toString('base64');

    const event = { awslogs: { data: base64 } };

    mockSend.mockResolvedValue({});

    await handler(event);

    // Should not call DynamoDB since no events
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('rethrows on decode failure', async () => {
    // Supply bytes that have gzip magic (0x1f 0x8b) so gunzipSync throws,
    // which propagates as 'Failed to decode CloudWatch payload'.
    const fakeGzip = Buffer.from([0x1f, 0x8b, 0x00, 0x00]).toString('base64');
    const event = { awslogs: { data: fakeGzip } };

    await expect(handler(event)).rejects.toThrow('Failed to decode');
  });

  it('rethrows on JSON parse failure', async () => {
    const base64 = Buffer.from('not json', 'utf8').toString('base64');
    const event = { awslogs: { data: base64 } };

    await expect(handler(event)).rejects.toThrow('Failed to parse');
  });

  it('groups events into incidents correctly', async () => {
    const now = Date.now();
    const cwPayload = {
      messageType: 'DATA_MESSAGE',
      logEvents: [
        { id: '1', timestamp: now, message: '{"level":"ERROR","message":"Error 1","service":"api"}' },
        { id: '2', timestamp: now + 5000, message: '{"level":"ERROR","message":"Error 2","service":"api"}' },
      ],
    };
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(cwPayload), 'utf8'));
    const base64 = compressed.toString('base64');

    const event = { awslogs: { data: base64 } };

    mockSend.mockResolvedValueOnce({});

    await handler(event);

    expect(mockSend).toHaveBeenCalled();
  });
});
