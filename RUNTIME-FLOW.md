# Runtime Flow — Ouija Debugger

## Overview

The Ouija Debugger is a serverless incident-capture and diagnostic application. At runtime, it operates in a continuous loop:

1. **INJECT** — Create error logs via simulate endpoint
2. **INGEST** — Capture, parse, and group error events
3. **DIAGNOSE** — Analyze incidents with simulated LLM
4. **SÉANCE** — Visualize diagnoses via React UI

---

## Component Flow Diagram

```
┌─────────────────────────────────────────────────────────────────────┐
│                          AWS Lambda Functions                        │
├─────────────────────────────────────────────────────────────────────┤
│  ouija-simulate-fn ────┐                                             │
│                        │                                             │
│  ouija-ingest-fn  ◄────┼───── CloudWatch Logs                       │
│                        │    (subscription filter)                   │
│  ouija-diagnose-fn ────┼───── Simulated LLM                         │
│                        │     (pattern matching)                     │
│  ouija-api-fn  ◄───────┴───── API Gateway (HTTP API)               │
└─────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
                    ┌───────────────────┐
                    │  DynamoDB         │
                    │  ouija-incidents  │
                    │  - events[]       │
                    │  - status         │
                    │  - diagnosis      │
                    └───────────────────┘
                              │
                              ▼
                    ┌───────────────────┐
                    │  React Séance UI  │
                    │  (S3 + CloudFront)│
                    └───────────────────┘
```

---

## Detailed Runtime Flow

### 1. INJECT — Simulate Logs

**Endpoint:** `POST /simulate`

**Request:**
```bash
curl -X POST "https://<API_URL>/simulate" \
  -H "Content-Type: application/json" \
  -d '{
    "scenario": "db-connection-failed"
  }'
```

**What happens:**
1. `ouija-simulate-fn` receives the simulate request
2. Builds a realistic CloudWatch Logs subscription payload (base64+gzip)
3. Directly invokes `ouija-ingest-fn` in-process
4. Returns HTTP 200 with correlation ID

**CloudWatch Log Entry (simulated):**
```json
{
  "timestamp": 1796073143661,
  "level": "ERROR",
  "message": "Failed to acquire connection from pool",
  "service": "ouija-api",
  "correlationId": "sim-1796073143661"
}
```

---

### 2. INGEST — Log Capture & Grouping

**Trigger:** CloudWatch Logs subscription filter

**What happens:**
1. CloudWatch subscription filter routes `ERROR`/`WARN`/`FATAL` logs to `ouija-ingest-fn`
2. Lambda decodes base64+gzip payload
3. Parses each log line:
   - JSON: extracts `level`, `message`, `timestamp`, `stack`
   - Text: best-effort parsing (max 2000 chars)
   - Malformed: returns `parsed: false` (never throws)
4. Groups events by service within 60-second window
5. Uses conditional DynamoDB writes (`attribute_not_exists(pk)`)
6. Bounded retries (MAX_RETRIES=2, BASE_BACKOFF_MS=25)

**DynamoDB Item Structure:**
```json
{
  "pk": "ouija-api#1796073120000",
  "sk": "incident-1796073120000",
  "service": "ouija-api",
  "firstSeen": "2026-11-30T19:52:02.195Z",
  "lastSeen": "2026-11-30T19:52:09.417Z",
  "status": "new",
  "events": [
    {
      "correlationId": "sim-1796073143661",
      "message": "Failed to acquire connection from pool",
      "level": "ERROR",
      "timestamp": 1796073143661,
      "parsed": true
    }
  ],
  "version": 1
}
```

**Key Properties:**
- Events capped at 50 per incident
- Window-based grouping (60 seconds)
- No silent write drops (conditional writes + retries)
- Idempotent (same correlation ID = same incident)

---

### 3. DIAGNOSE — Simulated LLM Analysis

**Endpoints:**
- `GET /incidents` — List all incidents
- `GET /incidents/{id}` — Get incident details
- `POST /incidents/{id}/diagnose` — Trigger diagnosis

**Request:**
```bash
curl -X POST "https://<API_URL>/incidents/inc-abc123/diagnose"
```

**What happens:**
1. `ouija-api-fn` receives diagnosis request
2. Invokes `ouija-diagnose-fn` (async via Lambda invocation)
3. Fetches incident from DynamoDB
4. Uses simulated diagnosis based on log pattern matching:
   - **connection/timeout/pool** → Connection pool exhausted
   - **null/undefined** → Null reference exception
   - **memory/oom/heap** → Out of memory error
   - **rate/429/throttle** → Rate limit exceeded
   - **database/query/sql** → Database query failure
   - **default** → Service error detected
5. Updates DynamoDB with diagnosis:
   ```json
   {
     "diagnosis": {
       "title": "Connection pool exhausted",
       "rootCause": "The application exhausted the database connection pool...",
       "suggestedFix": "Implement connection pooling...",
       "confidence": 0.88
     },
     "status": "diagnosed"
   }
   ```

**Pattern Matching Logic:**
```javascript
if (message.includes('connection') || message.includes('timeout') || stack.includes('pool')) {
  return {
    title: 'Connection pool exhausted',
    rootCause: '...',
    suggestedFix: '...',
    confidence: 0.88
  };
}
// ... additional patterns
```

---

### 4. SÉANCE UI — Visualization

**Hosting:** S3 + CloudFront (to be deployed)

**What happens:**
1. React app loads and polls `GET /incidents` every 5 seconds
2. Fetches all incidents from API Gateway
3. Renders incidents as dots on séance board
4. Animates planchette:
   - `new` incidents: draws path to log preview
   - `diagnosed` incidents: spells out diagnosis
5. Click dot to see full details

**Canvas Animation Flow:**
```
Incident → [X, Y] → Planchette moves → Diagnosis text appears
```

---

## Testing Commands

### Hello Route (Health Check)

```bash
# Test basic API health
curl "https://qmuauaqca1.execute-api.us-east-1.amazonaws.com/hello"

# Expected response:
# {"message":"The spirits are listening..."}
```

---

### Inject Test Logs

```bash
# Inject a single log batch
curl -X POST "https://qmuauaqca1.execute-api.us-east-1.amazonaws.com/simulate" \
  -H "Content-Type: application/json" \
  -d '{"scenario": "db-connection-failed"}'

# Expected response:
# {
#   "status": "simulated",
#   "scenario": "db-connection-failed",
#   "service": "ouija-api",
#   "correlationId": "sim-...",
#   "eventCount": 3
# }
```

**Available Scenarios:**
- `db-connection-failed` — Connection pool exhaustion
- `null-pointer` — Null reference exception
- `memory-oom` — Out of memory error
- `rate-limit` — Rate limit exceeded

---

### List Incidents

```bash
# Get all incidents
curl "https://qmuauaqca1.execute-api.us-east-1.amazonaws.com/incidents"

# Expected response:
# [
#   {
#     "incidentId": "ouija-api#1796073120000#incident-1796073120000",
#     "service": "ouija-api",
#     "firstSeen": "2026-11-30T19:52:02.195Z",
#     "lastSeen": "2026-11-30T19:52:09.417Z",
#     "status": "new",
#     "eventCount": 3
#   }
# ]
```

---

### Get Incident Details

```bash
# Get specific incident (replace with actual ID)
curl "https://qmuauaqca1.execute-api.us-east-1.amazonaws.com/incidents/ouija-api#1796073120000#incident-1796073120000"
```

---

### Trigger Diagnosis

```bash
# Trigger diagnosis
curl -X POST "https://qmuauaqca1.execute-api.us-east-1.amazonaws.com/incidents/ouija-api#1796073120000#incident-1796073120000/diagnose"

# Expected response:
# {
#   "diagnosisId": "diag-...",
#   "incidentId": "...",
#   "diagnosis": {
#     "title": "Connection pool exhausted",
#     "rootCause": "...",
#     "suggestedFix": "...",
#     "confidence": 0.88
#   },
#   "status": "completed"
# }

# Poll for results
curl "https://qmuauaqca1.execute-api.us-east-1.amazonaws.com/incidents/ouija-api#1796073120000#incident-1796073120000"
```

---

### View Logs

```bash
# View ingest function logs
aws logs tail /aws/lambda/ouija-ingest-fn --follow

# View diagnose function logs
aws logs tail /aws/lambda/ouija-diagnose-fn --follow

# View simulate function logs
aws logs tail /aws/lambda/ouija-simulate-fn --follow

# View victim function logs
aws logs tail /aws/lambda/ouija-victim-fn --follow
```

---

### CloudWatch Metrics

```bash
# Check Lambda invocation counts
aws cloudwatch get-metric-statistics \
  --namespace AWS/Lambda \
  --metric-name Invocations \
  --dimensions Name=FunctionName,Value=ouija-ingest-fn \
  --start-time $(date -u -d '5 minutes ago' +%Y-%m-%dT%H:%M:%SZ) \
  --end-time $(date -u +%Y-%m-%dT%H:%M:%SZ) \
  --period 60 \
  --statistic Sum

# Check DynamoDB reads
aws cloudwatch get-metric-statistics \
  --namespace AWS/DynamoDB \
  --metric-name ReadThrottleEvents \
  --dimensions Name=TableName,Value=ouija-incidents \
  --start-time $(date -u -d '5 minutes ago' +%Y-%m-%dT%H:%M:%SZ) \
  --end-time $(date -u +%Y-%m-%dT%H:%M:%SZ) \
  --period 60 \
  --statistic Sum
```

---

## Séance UI Setup

The React UI needs to be built and deployed. Run:

```bash
# Build
cd web
npm run build

# Deploy to S3 + CloudFront (CDK to be implemented)
```

**After deployment, the UI URL will be available in CloudFront output:**

```bash
# Check CloudFront distributions
aws cloudfront list-distributions --query 'DistributionList.Items[].{Domain:DomainName,Id:Id}' --output table
```

**Expected Séance UI Features:**
- Real-time incident list
- Canvas-based séance board
- Planchette animation
- Diagnosis visualization
- Incident details modal

---

## Data Flow Summary

| Step | Service | Input | Output |
|------|---------|-------|--------|
| 1 | API Gateway | HTTP POST | `200 OK` |
| 2 | ouija-simulate-fn | Simulate request | CloudWatch log payload |
| 3 | CloudWatch | Log event | Lambda trigger |
| 4 | ouija-ingest-fn | Decoded log | DynamoDB item |
| 5 | API Gateway | HTTP GET | Incident list |
| 6 | ouija-api-fn | HTTP GET | DynamoDB read |
| 7 | ouija-diagnose-fn | POST diagnose | Simulated → DynamoDB |
| 8 | React UI | Poll `/incidents` | Canvas visualization |

---

## Cost Control

| Resource | Limit | Purpose |
|----------|-------|---------|
| Lambda timeout | 10s (ingest), 10s (diagnose) | Prevent runaway |
| Memory | 256MB-512MB | Cost control |
| Max retries | 2 | Prevent infinite loops |
| Events/incident | 50 | Prevent huge items |
| Message length | 2000 chars | Prevent oversized logs |
| Billing | Pay-per-request | No minimum charges |

---

## Architecture Highlights

### Why Simulated LLM?

Real LLMs (Bedrock) are expensive and add latency. Our simulated LLM:

- **Instant response** — No API round-trip
- **Cost-effective** — No per-request charges
- **Predictable** — Same inputs → same outputs
- **Same interface** — JSON response matches Bedrock format

### DynamoDB Design

| Partition Key (pk) | Sort Key (sk) | Purpose |
|--------------------|---------------|---------|
| `service#timestamp` | `incident-timestamp` | Group events by service and 60-second window |

This design allows:
- Efficient queries by service and time range
- Automatic grouping of related events
- Bounded item sizes (50 events max)

### Conditional Writes

We use DynamoDB conditional writes to prevent race conditions:

```javascript
// Create new incident
ConditionExpression: 'attribute_not_exists(pk)'

// Update existing incident  
ConditionExpression: 'attribute_exists(pk)'
```

This ensures:
- No silent write drops
- Idempotent operations
- Safe concurrent writes

---
