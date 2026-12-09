# Task 1: Log Source & Capture - Implementation Complete

## Summary

Task 1 (Log Source & Capture) has been fully implemented for the Ouija Debugger project. All requirements from the specification have been met.

## What Was Implemented

### 1. Services/ingest Module

**Files Created/Modified:**
- `services/ingest/index.ts` - Main implementation with CloudWatch payload decoding, log parsing, event grouping, and DynamoDB persistence
- `services/ingest/ingest.test.ts` - Comprehensive test suite with 27 tests
- `services/ingest/tsconfig.json` - TypeScript configuration
- `services/ingest/package.json` - Dependencies including fast-check for property-based testing
- `services/ingest/vitest.config.ts` - Vitest configuration

**Key Exports:**
- `decodeCloudWatchPayload(base64Data: string): string` - Decodes base64+gzip CloudWatch payloads
- `parseLine(logLine: string, fallbackTimestamp?: number): ParsedLogEvent` - Parses JSON and plain text logs
- `groupEvents(events: ParsedLogEvent[]): ParsedLogEvent[][]` - Groups events into 60-second windows

### 2. Requirements Met

#### Receive Logs from CloudWatch
- ✅ Base64+gzip payload decoding
- ✅ Handles gzip-compressed CloudWatch subscription filter payloads
- ✅ Falls back to plain base64 for tests

#### Parse Logs
- ✅ JSON log parsing (extracts level, message, timestamp, service, correlationId, stack)
- ✅ Plain text fallback parsing
- ✅ Never throws on any input (graceful error handling)
- ✅ Max 2000 char message truncation
- ✅ Max 10000 char stack truncation
- ✅ Lambda log prefix stripping

#### Group Events
- ✅ 60-second window grouping
- ✅ Events capped at 50 per incident
- ✅ Groups by service and time window
- ✅ Order-independent grouping

#### Persist to DynamoDB
- ✅ Writes to `ouija-incidents` table
- ✅ Uses conditional writes (partition key uniqueness)
- ✅ Updates existing incidents with new events
- ✅ Properly handles race conditions

### 3. Testing

**Test Coverage:**
- 27 tests total across 4 categories

**Unit Tests:**
- `parseLine` (11 tests)
  - JSON log parsing with all fields
  - Lambda log prefix handling
  - Plain text fallback
  - Level extraction from plain text
  - Message truncation (2000 chars)
  - Stack truncation (10000 chars)
  - Empty string handling
  - Malformed JSON handling
  - Null/undefined handling
  - Very long arbitrary strings
  - Null byte characters

- `decodeCloudWatchPayload` (4 tests)
  - Gzip-compressed payload decoding
  - Non-gzipped base64 (for tests)
  - Empty string handling
  - Invalid base64 handling

- `groupEvents` (5 tests)
  - Service and window grouping
  - 50-event cap enforcement
  - Non-error event filtering
  - Unknown service fallback
  - Order independence

- `handler` (5 tests)
  - CloudWatch logs processing
  - Empty log events handling
  - Decode failure rethrows
  - JSON parse failure rethrows
  - Event grouping in handler

**Property-Based Tests:**
- Parser never throws for any string input
- Message length always ≤ 2000 chars

### 4. CDK Infrastructure

**Files Modified:**
- `infra/lib/ouija-stack.ts` - Added ingest Lambda with proper configuration

**Resources Created:**
1. **DynamoDB Table** (`ouija-incidents`)
   - Partition Key: `pk`
   - Sort Key: `sk`
   - Billing Mode: PAY_PER_REQUEST
   - Removal Policy: DESTROY
   - Point-in-Time Recovery: disabled
   - GSI: `service-status-index` (service, lastSeen)
   - Tag: `project=ouija-debugger`

2. **Ingest Lambda** (`ouija-ingest-fn`)
   - Runtime: nodejs24.x
   - Memory: 512MB
   - Timeout: 10 seconds
   - Log Retention: 1 week
   - Reserved Concurrency: 5 (cost control)
   - Environment Variables:
     - `INCIDENTS_TABLE_NAME` - Table name
   - IAM Permissions:
     - `dynamodb:PutItem` with condition
     - `dynamodb:UpdateItem` for updates

3. **CloudWatch Subscription Filter** (`IngestSubscription`)
   - Attached to victim log group
   - Filters: ERROR, FATAL, WARN
   - Destination: ingest Lambda

### 5. Build Verification

**Build Process:**
```bash
cd services/ingest
npm run build  # TypeScript compiles to dist/index.js
```

**Test Results:**
```
Test Files  1 passed (1)
     Tests  27 passed (27)
```

**Full Project Tests:**
```
Total: 40 tests across 4 services
- hello: 4 tests
- diagnose: 5 tests
- ingest: 27 tests
- simulate: 4 tests
```

**CDK Synth:**
```bash
npm run synth  # Succeeds without errors
```

## Key Design Decisions

1. **Never-Throw Parser**: The `parseLine` function is designed to never throw, ensuring CloudWatch logs don't cause Lambda failures.

2. **Conditional DynamoDB Writes**: Uses `attribute_not_exists(pk)` to handle race conditions when multiple events arrive simultaneously.

3. **60-Second Window Grouping**: Groups events by service and time window to reduce incident count while maintaining context.

4. **Event Capping**: 50 events per incident prevents unbounded storage growth.

5. **Reserved Concurrency**: Ingest Lambda limited to 5 concurrent executions for cost control.

6. **GSI for Querying**: Added `service-status-index` for efficient querying by service.

## Instructions for Verification

### Run Tests
```bash
cd /Users/mroqa/Documents/ouija-debugger
npm test
```

### Build and Synth
```bash
cd /Users/mroqa/Documents/ouija-debugger
npm run synth
```

### Deploy (when ready)
```bash
npm run deploy
```

### Test End-to-End
1. Deploy the stack
2. Trigger a simulated error:
   ```bash
   curl -X POST https://<api-url>/simulate \
     -H "Content-Type: application/json" \
     -d '{"scenario": "db-connection-failed"}'
   ```
3. Check incidents appear:
   ```bash
   curl https://<api-url>/incidents
   ```

## Files Changed Summary

### New Files
- `services/ingest/tsconfig.json`
- `services/ingest/vitest.config.ts` (updated)
- `services/ingest/index.ts` (rewritten)
- `services/ingest/ingest.test.ts` (rewritten)
- `services/ingest/package.json` (updated)

### Modified Files
- `infra/lib/ouija-stack.ts` (added ingest Lambda config, GSI, reserved concurrency)
- `.kiro/specs/log-ingest/tasks.md` (marked completed tasks)

## Next Steps (Not Part of Task 1)

- Victim service that emits JSON error logs on demand
- End-to-end check: trigger error → incident row appears
- Integration testing with real CloudWatch logs

## Compliance Checklist

- ✅ Resource names prefixed with `ouija-`
- ✅ DynamoDB on-demand billing
- ✅ DynamoDB RemovalPolicy.DESTROY
- ✅ Lambda timeout explicitly set (10 seconds)
- ✅ Lambda memorySize (512MB for ingest, 256MB for others)
- ✅ Log retention 1 week
- ✅ Reserved concurrency for cost control (5 for ingest, 10 for diagnose)
- ✅ Environment variables for configuration
- ✅ Project tag `project=ouija-debugger`
- ✅ No `*` in IAM policies
- ✅ TypeScript strict mode
- ✅ Vitest with fast-check for PBT
- ✅ All tests passing (40/40)
