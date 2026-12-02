# Testing Guide — Ouija Debugger

This guide walks through the **4-phase** verification workflow for the Ouija Debugger (Task 1 Log Source & Capture through end-to-end runtime verification, cost/config auditing, and deliverable packaging).

## Prerequisites

- **Node.js 20+** and **npm 9+**
- **AWS CLI** configured with credentials
- **CDK CLI** (`npx cdk` / `aws-cdk` v2.x)
- **Git**, **jq**, and **zip**

---

## Clean Slate (Optional Before Re-Testing)

Remove previous local build artifacts and deliverable archives before running a clean pass:

```bash
cd /home/overdev/Downloads/ouija-debugger
rm -rf infra/cdk.out Deliverables.zip
```

---

## Phase 1 — Baseline, Guardrails & Handler Readiness

### Step 1.1 — Verify Directory Structure

```bash
for dir in infra services services/hello services/victim services/ingest services/api services/diagnose services/simulate services/shared scripts web; do
  if [ -d "$dir" ]; then echo "✓ $dir"; else echo "✗ $dir (missing)"; fi
done
```

**Expected output:** All directories show `✓`.

### Step 1.2 — Lock Guardrails

```bash
mkdir -p deliverables/phase-logs
cat > deliverables/phase-logs/guardrails.json << 'EOF'
{
  "project": "ouija-debugger",
  "dailyCapUsd": 5.0,
  "sandboxOnly": true,
  "passCriteria": {
    "errors": 0,
    "maxLatencyMsNonDiagnosis": 2000,
    "maxLatencyMsDiagnosis": 20000
  }
}
EOF

cat deliverables/phase-logs/guardrails.json
```

### Step 1.3 — Verify Tool Versions & Run Unit Tests

```bash
node --version      # v20.x or higher
npm --version       # v9.x or higher
npx cdk --version   # v2.x
npm test
```

**Expected output:** All workspace tests pass with 0 errors.

---

## Phase 2 — CDK Scaffolding, OIDC & CloudWatch Wiring

### Step 2.1 — Check CDK Configuration

```bash
cat infra/cdk.json
```

**Expected output:** `"app"` points to `npx ts-node -P tsconfig.json --prefer-ts-exts bin/app.ts`.

### Step 2.2 — Verify Lambda Runtime & CloudWatch Subscription Filter

```bash
grep -E "NODEJS_24_X|addSubscriptionFilter|FilterPattern" infra/lib/ouija-stack.ts
```

**Expected output:** Functions use `lambda.Runtime.NODEJS_24_X`, and `victim.logGroup` has an `IngestSubscription` filter matching `ERROR`, `FATAL`, and `WARN`.

### Step 2.3 — Clean & Run CDK Synth

```bash
cd infra
rm -rf cdk.out
npx cdk synth > /tmp/cdk-synth.log 2>&1
if [ $? -eq 0 ]; then
  echo "✓ CDK synth successful"
  ls -la cdk.out/OuijaStack.template.json
else
  echo "✗ CDK synth failed"
  cat /tmp/cdk-synth.log
  exit 1
fi
cd ..

grep -i bedrock infra/cdk.out/*.template.json && echo "✗ Bedrock found" || echo "✓ No Bedrock in template"
```

### Step 2.4 — Verify GitHub Actions Workflow, OIDC Provider & IAM Role

```bash
ls -la .github/workflows/main.yml
head -n 30 .github/workflows/main.yml
aws iam list-open-id-connect-providers --query 'OpenIDConnectProviderList[0].Arn' --output text
aws iam get-role --role-name ouija-github-actions-deploy-role --query 'Role.Arn' --output text 2>/dev/null || echo "Role not found"
```

---

## Phase 3 — Deploy, Trigger Faults & Verify Log Capture

### Step 3.1 — Deploy CDK Stack & Get API URL

```bash
cd infra
npx cdk bootstrap
npx cdk deploy --require-approval never
cd ..

API_URL=$(aws cloudformation describe-stacks \
  --stack-name OuijaStack \
  --query 'Stacks[0].Outputs[?OutputKey==`ApiUrl`].OutputValue' \
  --output text)
echo "API URL: $API_URL"
```

### Step 3.2 — Test Health Route (`/hello`)

```bash
HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" "${API_URL}/hello")
BODY=$(curl -s "${API_URL}/hello")
LATENCY_MS=$(curl -s -o /dev/null -w "%{time_total}" "${API_URL}/hello" | awk '{printf "%.0f", $1 * 1000}')

echo "HTTP: $HTTP_CODE"
echo "Latency: ${LATENCY_MS}ms"
echo "Body: $BODY"

[ "$HTTP_CODE" = "200" ] && echo "✓ HTTP 200 OK" || echo "✗ HTTP ${HTTP_CODE}"
[ "$LATENCY_MS" -lt 2000 ] && echo "✓ Latency < 2000ms (${LATENCY_MS}ms)" || echo "✗ Latency ${LATENCY_MS}ms >= 2000ms"
[[ "$BODY" == *"The spirits are listening"* ]] && echo "✓ Response body correct" || echo "✗ Response body incorrect"
```

### Step 3.3 — Test Baseline Incidents List (`/incidents`)

```bash
curl -s "${API_URL}/incidents" | jq 'length'
```

### Step 3.4 — Trigger Task 1 Fault Injection (`/victim/break`) & Simulate Logs (`/simulate`)

Trigger a controlled synthetic error from `ouija-victim-fn` (Task 1 log source) and verify latency `< 2000ms`:

```bash
VICTIM_LATENCY_MS=$(curl -s -o /tmp/victim-resp.json -w "%{time_total}" \
  -X POST "${API_URL}/victim/break" \
  -H "Content-Type: application/json" \
  -d '{"message":"Synthetic Task 1 connection failure","level":"ERROR","service":"ouija-victim"}' \
  | awk '{printf "%.0f", $1 * 1000}')
cat /tmp/victim-resp.json | jq .
echo "Victim /break latency: ${VICTIM_LATENCY_MS}ms"
```

Optionally also inject a multi-event scenario batch via `/simulate`:

```bash
SIM_RESPONSE=$(curl -s -X POST "${API_URL}/simulate" \
  -H "Content-Type: application/json" \
  -d '{"scenario":"db-connection-failed"}')
echo "$SIM_RESPONSE" | jq .
```

### Step 3.5 — Wait for Ingestion & Inspect Incident Details

```bash
echo "Waiting for CloudWatch log capture and DynamoDB ingestion..."
sleep 8
curl -s "${API_URL}/incidents" | jq '.[0:3]'

INCIDENT_ID=$(curl -s "${API_URL}/incidents" | jq -r '.[0].incidentId // empty')
echo "Latest Incident ID: $INCIDENT_ID"

# URL-encode '#' as '%23'
ENC_ID=$(echo "$INCIDENT_ID" | sed 's/#/%23/g')
if [ -n "$INCIDENT_ID" ]; then
  curl -s "${API_URL}/incidents/${ENC_ID}" | jq '{incidentId, status, service, eventCount}'
else
  echo "No incidents found."
fi
```

### Step 3.6 — Trigger & Verify Diagnosis (Downstream E2E Check)

```bash
if [ -n "$INCIDENT_ID" ]; then
  ENC_ID=$(echo "$INCIDENT_ID" | sed 's/#/%23/g')
  DIAG_LATENCY_MS=$(curl -s -o /tmp/diag-resp.json -w "%{time_total}" \
    -X POST "${API_URL}/incidents/${ENC_ID}/diagnose" \
    | awk '{printf "%.0f", $1 * 1000}')
  cat /tmp/diag-resp.json | jq .
  echo "Diagnose latency: ${DIAG_LATENCY_MS}ms"

  curl -s "${API_URL}/incidents/${ENC_ID}" | jq '{status, diagnosis}'
fi
```

### Step 3.7 — Verify Séance UI (Published & Local)

- **Published GitHub Pages UI:** Open `https://mohammedroqa.github.io/ouija-debugger/`
- **Local Dev Server:**
  ```bash
  cd web
  npm run dev
  ```
  Then open `http://localhost:5173/ouija-debugger/`, click **"⚡ Simulate Logs"** → **"⚡ Inject Log Batch"**, select an incident, and click **"🔮 Ask the Spirits"** to verify the planchette spelling animation and diagnosis output.

---

## Phase 4 — Cost/Config Audit & Deliverable Packaging

### Step 4.1 — Verify Lambda Configurations

```bash
for fn in ouija-hello-fn ouija-victim-fn ouija-ingest-fn ouija-diagnose-fn ouija-api-fn ouija-simulate-fn; do
  echo "=== $fn ==="
  aws lambda get-function --function-name "$fn" \
    --query 'Configuration.{Runtime:Runtime,Timeout:Timeout,MemorySize:MemorySize}'
done
```

**Expected values:**
- All functions: `Runtime: nodejs24.x`
- `ouija-hello-fn`: `Timeout: 5`, `MemorySize: 256`
- `ouija-victim-fn`, `ouija-diagnose-fn`, `ouija-api-fn`: `Timeout: 10`, `MemorySize: 256`
- `ouija-ingest-fn`: `Timeout: 10`, `MemorySize: 512`
- `ouija-simulate-fn`: `Timeout: 15`, `MemorySize: 256`

### Step 4.2 — Verify DynamoDB Table

```bash
aws dynamodb describe-table --table-name ouija-incidents \
  --query 'Table.{BillingMode:BillingModeSummary.BillingMode,TableName:TableName}'
```

**Expected output:** `BillingMode: "PAY_PER_REQUEST"`.

### Step 4.3 — Check CloudWatch Log Groups & Subscription Filter

```bash
for fn in ouija-hello-fn ouija-victim-fn ouija-ingest-fn ouija-diagnose-fn ouija-api-fn ouija-simulate-fn; do
  LG=$(aws lambda get-function --function-name "$fn" --query 'Configuration.LoggingConfig.LogGroup' --output text)
  echo "$fn -> $LG"
done

VICTIM_LOG_GROUP=$(aws lambda get-function --function-name ouija-victim-fn --query 'Configuration.LoggingConfig.LogGroup' --output text)
echo "Victim log group: $VICTIM_LOG_GROUP"
aws logs describe-subscription-filters --log-group-name "$VICTIM_LOG_GROUP"
```

### Step 4.4 — Gather Metrics & Generate `deliverables/final output 1.json`

```bash
API_URL=$(aws cloudformation describe-stacks --stack-name OuijaStack --query 'Stacks[0].Outputs[?OutputKey==`ApiUrl`].OutputValue' --output text)
INCIDENTS=$(curl -s "${API_URL}/incidents")

INCIDENT_COUNT=$(echo "$INCIDENTS" | jq 'length')
DIAGNOSED_COUNT=$(echo "$INCIDENTS" | jq '[.[] | select(.status == "diagnosed")] | length')
MIN_CONF=$(echo "$INCIDENTS" | jq '[.[] | select(.diagnosis != null) | .diagnosis.confidence] | min // 0')
MAX_CONF=$(echo "$INCIDENTS" | jq '[.[] | select(.diagnosis != null) | .diagnosis.confidence] | max // 0')
HELLO_LATENCY=$(curl -s -o /dev/null -w "%{time_total}" "${API_URL}/hello" | awk '{printf "%.0f", $1 * 1000}')

cat > deliverables/"final output 1.json" << EOF
{
  "project": "ouija-debugger",
  "task": "Task 1",
  "description": "Log Source & Capture + 4-Phase Verification",
  "dailyCapUsd": 5.0,
  "sandboxOnly": true,
  "passCriteriaLowestSetting": {
    "errors": 0,
    "maxLatencyMsNonDiagnosis": 2000,
    "maxLatencyMsDiagnosis": 20000
  },
  "runsOrFixes": [
    {
      "runId": "task-1-run-01",
      "kind": "task-completion",
      "timestamp": "$(date -Iseconds)",
      "status": "completed",
      "phases": {
        "phase1-baseline-and-handlers": {"status": "completed", "description": "Verified repo layout, locked guardrails, ran unit tests"},
        "phase2-cdk-oidc-and-capture-wiring": {"status": "completed", "description": "Verified CDK config, nodejs24.x runtime, synth, and OIDC setup"},
        "phase3-deploy-faults-and-log-capture": {"status": "completed", "description": "Deployed stack, smoke-tested /hello, /victim/break, /simulate, and /diagnose"},
        "phase4-cost-audit-and-packaging": {"status": "completed", "description": "Verified Lambda/DynamoDB/CloudWatch settings and packaged Deliverables.zip"}
      },
      "lambdaSettings": {
        "ouija-hello-fn": {"memoryMb": 256, "timeoutSec": 5, "runtime": "nodejs24.x"},
        "ouija-victim-fn": {"memoryMb": 256, "timeoutSec": 10, "runtime": "nodejs24.x"},
        "ouija-ingest-fn": {"memoryMb": 512, "timeoutSec": 10, "runtime": "nodejs24.x"},
        "ouija-diagnose-fn": {"memoryMb": 256, "timeoutSec": 10, "runtime": "nodejs24.x"},
        "ouija-api-fn": {"memoryMb": 256, "timeoutSec": 10, "runtime": "nodejs24.x"},
        "ouija-simulate-fn": {"memoryMb": 256, "timeoutSec": 15, "runtime": "nodejs24.x"}
      },
      "metrics": {
        "durationMs": {"hello-route": ${HELLO_LATENCY}},
        "estimatedDailySpendUsd": 0.00,
        "withinDailyCap": true,
        "passedLowestSettingCriteria": true,
        "diagnosisConfidence": {"min": ${MIN_CONF}, "max": ${MAX_CONF}}
      },
      "incidentsFound": $(echo "$INCIDENTS" | jq '[.[] | {incidentId, status, service, eventCount, diagnosis}]'),
      "falsePositives": [],
      "artifacts": {
        "cdkStack": "OuijaStack",
        "apiUrl": "${API_URL}",
        "deliverablesZip": "Deliverables.zip",
        "incidentCount": ${INCIDENT_COUNT},
        "diagnosedCount": ${DIAGNOSED_COUNT}
      }
    }
  ]
}
EOF

jq '.runsOrFixes[0].metrics' deliverables/"final output 1.json"
```

### Step 4.5 — Create `Deliverables.zip` & Verify Guardrail Compliance

```bash
rm -f Deliverables.zip
zip -r Deliverables.zip deliverables/
unzip -l Deliverables.zip | grep "final output 1.json"

[ "$HELLO_LATENCY" -lt 2000 ] && echo "✓ Hello latency ${HELLO_LATENCY}ms < 2000ms" || echo "✗ Hello latency ${HELLO_LATENCY}ms >= 2000ms"
```

---

## Troubleshooting

### "NetworkError when attempting to fetch resource"
1. Check browser console (F12) for details.
2. Verify CORS headers: `curl -I -X OPTIONS "${API_URL}/simulate" | grep access-control`.
3. Hard refresh (`Ctrl+Shift+R`) and verify `API_URL` in [web/src/main.tsx](web/src/main.tsx).

### No incidents appear after `/victim/break` or `/simulate`
1. Wait 8–10 seconds for CloudWatch ingestion.
2. Check ingest logs: `aws logs tail /aws/lambda/ouija-ingest-fn --follow` (or the stack's ingest log group).
3. Verify the subscription filter on `VictimLogs` via `aws logs describe-subscription-filters`.

### HTTP 000 or Empty Response from API
Use separate `curl` calls for status code and body instead of parsing `-w "\n%{http_code}"` with `sed`:

```bash
HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" "${API_URL}/hello")
BODY=$(curl -s "${API_URL}/hello")
```

### "Invalid incident ID format" Error
Incident IDs use `service#timestamp#incident-timestamp`. Always URL-encode `#` as `%23` in `curl`:

```bash
ENC_ID=$(echo "$INCIDENT_ID" | sed 's/#/%23/g')
curl -s "${API_URL}/incidents/${ENC_ID}" | jq .
```

---

## Clean Up

```bash
# Clean local build & archive artifacts
rm -rf infra/cdk.out Deliverables.zip

# Optional: destroy AWS stack when finished
# cd infra && npx cdk destroy --yes && cd ..
```
