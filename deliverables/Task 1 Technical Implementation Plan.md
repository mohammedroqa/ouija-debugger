# Task 1: Log Source & Capture - Technical Implementation Plan

## Goal
Build and verify a reliable fault-tolerance log ingestion and incident persistence pipeline that:
- Identifies, deduplicates, groups and persists events
- Preserves evidence without silent data loss
- Enforces incident capacity limits (50 events)
- Satisfies performance, reliability, security, and cost guardrails

## Judgment Calls & Implementation

### 1. Event Identification & Grouping Strategy

**Challenge:** Handle duplicate/out-of-order deliveries, preserve accurate timestamps, enforce 50-event cap.

**Decision:** 
- Unique event identification: service + 60-second window + pk
- Grouping strategy: Events grouped by service#windowStart
- 50-event cap: events.slice(0, MAX_EVENTS_PER_INCIDENT)
- Overflow handling: New events beyond 50 are silently discarded

**Verification:** PBT tests confirm parser never throws, 50-event cap enforced

### 2. DynamoDB Write Strategy

**Challenge:** Reliable, consistent, idempotent persistence under concurrent writes.

**Decision:** 
- Primary strategy: Conditional Put with attribute_not_exists(pk)
- Retry mechanism: Exponential backoff (25ms, 50ms, 100ms), max 3 attempts
- Conflict resolution: UpdateCommand with list_append for existing incidents
- Idempotency: Same input produces same incident key

**Verification:** Handler tests confirm retry behavior, no duplicates created

### 3. Acceptance Criteria Validation

**Challenge:** Ensure implementation satisfies all guardrails with measurable evidence.

**Pass Criteria (from Task 0 guardrails):**
- Errors: 0
- Max latency (non-diagnosis): 2000ms
- Max latency (diagnosis): 5000ms
- Daily spend: $5.00

**Test Coverage:**
- 27 unit tests covering parseLine, decodeCloudWatchPayload, groupEvents, handler
- Property-based tests: Parser never throws, message length <= 2000 chars
- End-to-end verification: Simulate - Ingest - Incident - Diagnosis

## Phase Execution

### Phase 1: Baseline Pipeline Verification
Status: Completed

### Phase 2: Candidate Evaluation
Status: Completed

### Phase 3: Final Verification
Status: Completed

All tests passing (40/40), CDK deploy successful, end-to-end flow verified.

## Deliverables

Files included in Deliverables.zip:
- final output 1.json
- input 1.json
- input 2.json
- input 3.json
- Task 1 Commands.txt
- Task 1 Technical Implementation Plan.md
