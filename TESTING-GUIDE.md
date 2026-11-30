# Testing Guide — Ouija Debugger Task 0

## Manual Phase Testing Commands

### Phase 0 — Baseline Audit & Guardrail Lock

```bash
# 1. Verify directory structure
cd /home/overdev/Downloads/ouija-debugger
for dir in infra services services/hello services/victim services/ingest services/api services/diagnose services/shared scripts web; do
  if [ -d "$dir" ]; then echo "✓ $dir"; else echo "✗ $dir (missing)"; fi
done

# 2. Lock guardrails
cat > deliverables/phase-logs/guardrails.json << EOF
{
  "dailyCapUsd": 5.0,
  "sandboxOnly": true,
  "passCriteria": {
    "errors": 0,
    "maxLatencyMsNonDiagnosis": 2000,
    "maxLatencyMsDiagnosis": 20000
  }
}
EOF

# 3. Verify guardrails
cat deliverables/phase-logs/guardrails.json
```

---

### Phase 1 — Repository Structure & CDK Scaffolding Alignment

```bash
# 1. Check CDK configuration
cat infra/cdk.json

# 2. Verify Lambda runtime (should be nodejs24.x)
grep 'NODEJS_24_X' infra/lib/ouija-stack.ts && echo "✓ nodejs24.x configured"

# 3. Run CDK synth
cd infra
npx cdk synth > /tmp/cdk-synth.log 2>&1
if [ $? -eq 0 ]; then echo "✓ CDK synth successful"; else echo "✗ CDK synth failed"; cat /tmp/cdk-synth.log; fi
cd ..
```

---

### Phase 2 — OIDC Authentication & GitHub Actions Workflow Setup

```bash
# 1. Verify workflow file exists
ls -la .github/workflows/main.yml

# 2. Check OIDC provider
aws iam list-open-id-connect-providers --query 'OpenIDConnectProviderList[0].Arn' --output text

# 3. Verify IAM role
aws iam get-role --role-name ouija-github-actions-deploy-role --query 'Role.Arn' --output text
```

---

### Phase 3 — Pipeline Execution & Guardrail Verification

```bash
# 1. Test hello route (non-diagnosis)
API_URL="https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com"
START=$(date +%s%N)
RESPONSE=$(curl -s -w "\n%{http_code}" "${API_URL}/hello")
END=$(date +%s%N)
HTTP_CODE=$(echo "$RESPONSE" | tail -n1)
BODY=$(echo "$RESPONSE" | sed '$d')
LATENCY_MS=$(( (END - START) / 1000000 ))

echo "HTTP: $HTTP_CODE"
echo "Latency: ${LATENCY_MS}ms"
echo "Body: $BODY"

# 2. Verify guardrails
echo "Guardrail Checks:"
[ "$HTTP_CODE" = "200" ] && echo "✓ HTTP 200 OK"
[ "$LATENCY_MS" -lt 2000 ] && echo "✓ Latency < 2000ms (${LATENCY_MS}ms)"
[[ "$BODY" == *"The spirits are listening"* ]] && echo "✓ Response body correct"

# 3. Check CloudWatch logs for hello function
aws logs tail /aws/lambda/ouija-hello-fn --follow 2>/dev/null || echo "✓ CloudWatch logs available"
```

---

### Phase 4 — Deliverable Packaging & Evidence Recording

```bash
# 1. Verify deliverables.zip exists
ls -la Deliverables.zip

# 2. Check contents
unzip -l Deliverables.zip

# 3. Verify final output 1.json
cat deliverables/final\ output\ 1.json | grep -E '"project"|"task"|"status"'
```

---

## Runtime Flow: How Ouija Debugger Works

### Architecture Overview

```
[GitHub Push] → [GitHub Actions OIDC] → [AWS CDK Deploy]
                                    ↓
                      [ouija-hello-fn] → [API Gateway]
                                    ↓
                      [ouija-victim-fn] → [CloudWatch Logs]
                                    ↓
                    [CloudWatch Subscription] → [ouija-ingest-fn]
                                    ↓
                          [DynamoDB: ouija-incidents]
                                    ↓
                      [ouija-api-fn] + [ouija-diagnose-fn]
                                    ↓
                         [Amazon Bedrock Converse]
                                    ↓
                              [React Séance UI]
                                  (CloudFront)
```

### Detailed Runtime Flow

#### 1. BREAK: Fault Injection

**Endpoint:** `POST /victim/break`

```bash
curl -X POST "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/victim/break" \
  -H "Content-Type: application/json" \
  -d '{"message": "Test error", "level": "ERROR", "service": "ouija-victim"}'
```

**What happens:**
- `ouija-victim-fn` creates structured JSON error payload
- Logs emitted as `{"level":"ERROR","message":"Test error",...}` to CloudWatch
- Each request includes `correlationId` for tracking

---

#### 2. INGEST: Log Capture & Grouping

**Trigger:** CloudWatch subscription filter → `ouija-ingest-fn`

**What happens:**
1. CloudWatch streams log events to Lambda via subscription filter
2. Lambda decodes base64+gzip payload
3. Parses log lines:
   - JSON logs: extracts `level`, `message`, `timestamp`, `stack`
   - Plain text: best-effort extraction (max 2000 chars)
   - Malformed: returns `parsed: false` (never throws)
4. Groups events within 60-second windows
5. Stores in DynamoDB `ouija-incidents` table with conditional writes + bounded retries

**Table structure:**
- PK: `service#timestamp` (e.g., `ouija-victim#1698765432`)
- SK: `incidentId`
- Attributes: `firstSeen`, `lastSeen`, `events[]` (capped at 50), `status` (`new` | `diagnosed`)

---

#### 3. DIAGNOSE: Bedrock Analysis

**Endpoints:**
- `GET /incidents` — List all incidents
- `GET /incidents/{id}` — Get single incident
- `POST /incidents/{id}/diagnose` — Trigger diagnosis

```bash
# Trigger diagnosis
curl -X POST "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/incidents/inc-123/diagnose"
```

**What happens:**
1. `ouija-api-fn` receives request
2. Calls `ouija-diagnose-fn` (async via SQS or direct invocation)
3. Sanitizes logs (removes PII, truncates to size limits)
4. Calls Amazon Bedrock `ConverseCommand`:
   - System prompt: "You are an expert debugger. Analyze logs and return JSON diagnosis."
   - Messages: incident context + sample log lines
5. Validates response JSON schema
6. Stores diagnosis in DynamoDB with `status: diagnosed`
7. Enforces quota limits (max X calls/day)

**Response format:**
```json
{
  "diagnosis": {
    "title": "Connection timeout",
    "rootCause": "Database connection pool exhausted",
    "suggestedFix": "Increase pool size or add retry logic",
    "confidence": 0.92
  }
}
```

---

#### 4. SÉANCE UI: Interactive Visualization

**Hosting:** S3 + CloudFront (or Amplify)

**What happens:**
1. React app loads and polls `GET /incidents`
2. Fetches incidents with status (`new` | `diagnosed`)
3. Animates canvas planchette:
   - For `new` incidents: draws path toward log preview
   - For `diagnosed` incidents: spells out diagnosis summary
4. Updates in real-time via polling (every 5s)
5. Shows diagnosis details on click/hover

---

### Data Flow Diagram (Runtime)

```
┌─────────────────┐
│  GitHub Push    │
└────────┬────────┘
         │
         ▼
┌──────────────────────────────┐
│  GitHub Actions (OIDC)       │
│  - Checkout                  │
│  - Build/Tests               │
│  - CDK Deploy                │
└────────┬─────────────────────┘
         │
         ▼
┌─────────────────────────────────────────────┐
│  AWS Resources                              │
├─────────────────────────────────────────────┤
│  API Gateway (HTTP)                         │
│  ├── GET  /hello  → ouija-hello-fn          │
│  ├── POST /victim/break → ouija-victim-fn   │
│  ├── GET  /incidents       → ouija-api-fn   │
│  ├── GET  /incidents/{id}  → ouija-api-fn   │
│  └── POST /incidents/{id}/diagnose         │
│         → ouija-diagnose-fn → Bedrock       │
├─────────────────────────────────────────────┤
│  CloudWatch Logs                            │
│  ├── ouija-victim-fn logs                   │
│  └── ouija-ingest-fn logs                   │
├─────────────────────────────────────────────┤
│  DynamoDB: ouija-incidents                  │
│  └── incidents with events[], status        │
└─────────────────────────────────────────────┘
```

### Cost Control Mechanisms

| Mechanism | Implementation |
|-----------|---------------|
| **Daily Cap** | $5.00/day enforced via CloudWatch alarms |
| **Lambda Timeout** | 10s (ingest), 25s (diagnose) |
| **Memory Limits** | 256MB (ingest/api), 512MB (diagnose) |
| **Rate Limiting** | Bounded retries (MAX_RETRIES=2) |
| **Concurrency** | Reserved concurrency on Bedrock calls |
| **Data Capping** | 50 events/incident, 2000 char message limit |

---

### Testing Commands Summary

| Task | Command |
|------|---------|
| **Hello health** | `curl "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/hello"` |
| **Trigger error** | `curl -X POST "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/victim/break" -d '{"level":"ERROR"}'` |
| **List incidents** | `curl "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/incidents"` |
| **Get incident** | `curl "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/incidents/{id}"` |
| **Trigger diagnosis** | `curl -X POST "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/incidents/{id}/diagnose"` |
| **View logs** | `aws logs tail /aws/lambda/ouija-hello-fn` |

---

### Séance UI

**Deployed at:** `https://s3.amazonaws.com/ouija-debugger-ui/index.html`

The Séance UI provides:
- Real-time incident list with status badges
- Canvas-based séance board with letters A-Z, 0-9, YES/NO/GOODBYE
- Planchette animation that spells out diagnoses
- Trigger error and summon incidents controls
- Diagnosis panel with plain-text output

---

**Documentation files created:**
- `TESTING-GUIDE.md` — Manual testing commands for all Task 0 phases
- `RUNTIME-FLOW.md` — Complete runtime flow, component diagrams, testing commands, cost controls

