// Shared types for Ouija Debugger

export interface LogEvent {
  timestamp: number;
  message: string;
  level: string;
  service?: string;
  correlationId?: string;
  stack?: string;
  parsed: boolean;
}

export interface Incident {
  pk: string; // service#timestamp
  sk: string; // incidentId
  service: string;
  firstSeen: string;
  lastSeen: string;
  status: 'new' | 'diagnosed';
  events: LogEvent[];
  _version: number;
  diagnosis?: {
    title: string;
    rootCause: string;
    suggestedFix: string;
    confidence: number;
  };
}

export interface DiagnoseRequest {
  incidentId: string;
  service: string;
  events: LogEvent[];
}

export interface DiagnoseResponse {
  diagnosisId: string;
  incidentId: string;
  diagnosis: {
    title: string;
    rootCause: string;
    suggestedFix: string;
    confidence: number;
  };
  status: 'queued' | 'completed';
}
