# Runtime Flow — Ouija Debugger

## Overview

The Ouija Debugger is a serverless incident-capture and diagnostic application. At runtime, it operates in a continuous loop:

1. **BREAK** — Inject faults that emit errors to CloudWatch
2. **INGEST** — Capture, parse, and group error events
3. **DIAGNOSE** — Analyze incidents with Amazon Bedrock
4. **SÉANCE** — Visualize diagnoses via React UI

---

## Component Flow Diagram

```
┌─────────────────────────────────────────────────────────────────────┐
│                          AWS Lambda Functions                        │
├─────────────────────────────────────────────────────────────────────┤
│  ouija-victim-fn  ─────┐                                             │
│                        │                                             │
│  ouija-ingest-fn  ◄────┼───── CloudWatch Logs                       │
│                        │    (subscription filter)                   │
│  ouija-diagnose-fn ────┼───── Amazon Bedrock (ConverseCommand)     │
│                        │                                             │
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

### 1. BREAK — Fault Injection

**Endpoint:** `POST /victim/break`

**Request:**
```bash
curl -X POST "https://<API_URL>/victim/break" \
  -H "Content-Type: application/json" \
  -d '{
    "message": "Database connection failed",
    "level": "ERROR",
    "service": "ouija-victim",
    "correlationId": "req-abc123",
    "timestamp": "2026-11-30T07:00:00Z",
    "stack": "Error: Connection timeout\n    at db.connect()"
  }'
```

**What happens:**
1. `ouija-victim-fn` receives the fault request
2. Creates structured JSON error log
3. Writes to CloudWatch Logs with tag `level=ERROR`
4. Returns HTTP 200 with correlation ID

**CloudWatch Log Entry:**
```json
{
  "level": "ERROR",
  "message": "Database connection failed",
  "service": "ouija-victim",
  "correlationId": "req-abc123",
  "timestamp": "2026-11-30T07:00:00Z",
  "stack": "Error: Connection timeout\n    at db.connect()"
}
```

---

### 2. INGEST — Log Capture & Grouping

**Trigger:** CloudWatch Logs subscription filter

**What happens:**
1. CloudWatch subscription filter routes `ERROR` logs to `ouija-ingest-fn`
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
  "pk": "ouija-victim#1698765432",
  "sk": "incident-abc123",
  "service": "ouija-victim",
  "firstSeen": "2026-11-30T07:00:00Z",
  "lastSeen": "2026-11-30T07:00:45Z",
  "status": "new",
  "events": [
    {
      "correlationId": "req-abc123",
      "message": "Database connection failed",
      "level": "ERROR",
      "timestamp": "2026-11-30T07:00:00Z",
      "parsed": true
    }
  ],
  "_version": 1
}
```

**Key Properties:**
- Events capped at 50 per incident
- Window-based grouping (60 seconds)
- No silent write drops (conditional writes + retries)
- Idempotent (same correlation ID = same incident)

---

### 3. DIAGNOSE — Bedrock Analysis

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
4. Sanitizes logs (removes PII, truncates long fields)
5. Calls Amazon Bedrock `ConverseCommand`:
   ```javascript
   {
     modelId: process.env.BEDROCK_MODEL_ID,
     system: [{ text: "You are an expert debugger. Return JSON diagnosis." }],
     messages: [
       {
         role: "user",
         content: [
           { text: `Service: ${incident.service}` },
           { text: `First seen: ${incident.firstSeen}` },
           { text: `Events: ${JSON.stringify(incident.events)}` }
         ]
       }
     ]
   }
   ```
6. Validates response JSON schema
7. Updates DynamoDB with diagnosis:
   ```json
   {
     "diagnosis": {
       "title": "Connection timeout",
       "rootCause": "Database pool exhausted",
       "suggestedFix": "Add retry logic",
       "confidence": 0.92
     },
     "status": "diagnosed"
   }
   ```

**Quota Enforcement:**
- Max 10 diagnoses/day (configurable via env)
- Token usage tracked and capped
- Rate limiting prevents budget exhaustion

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
curl "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/hello"

# Expected response:
# {"message":"The spirits are listening..."}
```

---

### Trigger Fault Injection

```bash
# Create a single error event
curl -X POST "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/victim/break" \
  -H "Content-Type: application/json" \
  -d '{
    "message": "Connection timeout to database",
    "level": "ERROR",
    "service": "ouija-victim",
    "correlationId": "test-001",
    "timestamp": "2026-11-30T07:00:00Z"
  }'

# Create multiple errors (to test grouping)
for i in {1..5}; do
  curl -X POST "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/victim/break" \
    -H "Content-Type: application/json" \
    -d "{
      \"message\": \"Error #${i}\",
      \"level\": \"ERROR\",
      \"service\": \"ouija-victim\",
      \"correlationId\": \"group-test-001\",
      \"timestamp\": \"2026-11-30T07:01:${i}0Z\"
    }" &
done
wait
```

---

### List Incidents

```bash
# Get all incidents
curl "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/incidents"

# Expected response:
# [
#   {
#     "incidentId": "inc-abc123",
#     "service": "ouija-victim",
#     "firstSeen": "2026-11-30T07:00:00Z",
#     "lastSeen": "2026-11-30T07:00:45Z",
#     "status": "new",
#     "eventCount": 5
#   }
# ]
```

---

### Get Incident Details

```bash
# Get specific incident (replace with actual ID)
curl "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/incidents/inc-abc123"
```

---

### Trigger Diagnosis

```bash
# Trigger Bedrock diagnosis
curl -X POST "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/incidents/inc-abc123/diagnose"

# Expected response:
# {
#   "diagnosisId": "diag-xyz789",
#   "status": "queued",
#   "message": "Diagnosis in progress"
# }

# Poll for results
curl "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/incidents/inc-abc123"
```

---

### View Logs

```bash
# View hello function logs
aws logs tail /aws/lambda/ouija-hello-fn --follow

# View ingest function logs
aws logs tail /aws/lambda/ouija-ingest-fn --follow

# View victim function logs
aws logs tail /aws/lambda/ouija-victim-fn --follow

# View diagnose function logs
aws logs tail /aws/lambda/ouija-diagnose-fn --follow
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

### Cost Monitoring

```bash
# Check estimated daily cost
aws budgets describe-budget \
  --account-id 321604617694 \
  --budget-name ouija-daily-budget 2>/dev/null || echo "Budget not configured"

# Check CloudWatch alarms
aws cloudwatch describe-alarms \
  --alarm-names ouija-cost-alarm 2>/dev/null || echo "Alarms not configured"
```

---

## Séance UI Setup

The React UI needs to be built and deployed. Run:

```bash
# Bootstrap React app (if not exists)
cd web
npm create vite@latest . -- --template react-ts
npm install

# Build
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
| 2 | ouija-victim-fn | Fault request | CloudWatch log |
| 3 | CloudWatch | Log event | Lambda trigger |
| 4 | ouija-ingest-fn | Decoded log | DynamoDB item |
| 5 | API Gateway | HTTP GET | Incident list |
| 6 | ouija-api-fn | HTTP GET | DynamoDB read |
| 7 | ouija-diagnose-fn | POST diagnose | Bedrock → DynamoDB |
| 8 | React UI | Poll `/incidents` | Canvas visualization |

---

## Cost Control

| Resource | Limit | Purpose |
|----------|-------|---------|
| Lambda timeout | 10s (ingest), 25s (diagnose) | Prevent runaway |
| Memory | 256MB (ingest), 512MB (diagnose) | Cost control |
| Max retries | 2 | Prevent infinite loops |
| Events/incident | 50 | Prevent huge items |
| Message length | 2000 chars | Prevent oversized logs |
| Daily diagnoses | 10 (configurable) | Bedrock budget |
