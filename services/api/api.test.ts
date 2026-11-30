import { describe, it, expect } from 'vitest';

// Mock incident type
interface Incident {
  pk: string;
  sk: string;
  service: string;
  firstSeen: string;
  lastSeen: string;
  status: string;
  events: any[];
  diagnosis?: {
    title: string;
    rootCause: string;
    suggestedFix: string;
    confidence: number;
  };
}

export function transformIncidentForList(item: Incident) {
  return {
    incidentId: `${item.pk}#${item.sk}`,
    service: item.service,
    firstSeen: item.firstSeen,
    lastSeen: item.lastSeen,
    status: item.status,
    eventCount: item.events?.length || 0,
    diagnosis: item.diagnosis,
  };
}

export function parseIncidentId(incidentId: string): { pk: string; sk: string } | null {
  // pk is "service#timestamp", sk is "incident-NNN"
  // so a valid id has exactly 3 hash-separated segments: service#timestamp#incident-NNN
  const lastHash = incidentId.lastIndexOf('#');
  if (lastHash === -1) return null;
  const pk = incidentId.slice(0, lastHash);
  const sk = incidentId.slice(lastHash + 1);
  if (!pk || !sk) return null;
  return { pk, sk };
}

describe('API utility functions', () => {
  it('transforms incident for list response', () => {
    const incident: Incident = {
      pk: 'api#1700000000000',
      sk: 'incident-123',
      service: 'api',
      firstSeen: '2024-01-01T00:00:00Z',
      lastSeen: '2024-01-01T00:05:00Z',
      status: 'new',
      events: [{}, {}, {}],
    };

    const result = transformIncidentForList(incident);

    expect(result.incidentId).toBe('api#1700000000000#incident-123');
    expect(result.service).toBe('api');
    expect(result.eventCount).toBe(3);
    expect(result.diagnosis).toBeUndefined();
  });

  it('parses valid incident ID', () => {
    const result = parseIncidentId('service#1700000000000#incident-456');
    
    expect(result).not.toBeNull();
    expect(result?.pk).toBe('service#1700000000000');
    expect(result?.sk).toBe('incident-456');
  });

  it('rejects invalid incident ID format', () => {
    const result = parseIncidentId('invalid-format');
    
    expect(result).toBeNull();
  });

  it('handles incident with diagnosis', () => {
    const incident: Incident = {
      pk: 'worker#1700000000000',
      sk: 'incident-789',
      service: 'worker',
      firstSeen: '2024-01-01T00:00:00Z',
      lastSeen: '2024-01-01T00:00:30Z',
      status: 'diagnosed',
      events: [{}],
      diagnosis: {
        title: 'Null pointer',
        rootCause: 'Missing validation',
        suggestedFix: 'Add null check',
        confidence: 0.9,
      },
    };

    const result = transformIncidentForList(incident);

    expect(result.diagnosis?.title).toBe('Null pointer');
    expect(result.diagnosis?.confidence).toBe(0.9);
  });
});
