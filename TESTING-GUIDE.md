# Testing Guide — Ouija Debugger

This guide walks through the complete manual testing of the Ouija Debugger, including all phases and runtime flow verification.

## Prerequisites

- **Node.js 20+** installed
- **AWS CLI** configured with credentials
- **CDK CLI** installed globally (`npm install -g aws-cdk`)
- **Git** installed

---

## Phase 0 — Baseline Audit & Guardrail Lock

### Step 0.1 — Verify Directory Structure

```bash
cd /home/overdev/Downloads/ouija-debugger
for dir in infra services services/hello services/victim services/ingest services/api services/diagnose services/shared scripts web; do
  if [ -d "$dir" ]; then echo "✓ $dir"; else echo "✗ $dir (missing)"; fi
done
```

**Expected output:**
- All directories should show "✓"

---

### Step 0.2 — Lock Guardrails

```bash
mkdir -p deliverables/phase-logs
cat > deliverables/phase-logs/guardrails.json << EOF
{
  "project": "ouija-debugger",
  "dailyCapUsd": 5.0,
  "sandboxOnly": true,
  "passCriteria": {
    "errors": 0,
    "maxLatencyMsNonDiagnosis": 2000,
    "maxLatencyMsDiagnosis": 5000
  }
}
EOF

cat deliverables/phase-logs/guardrails.json
```

**Expected output:**
- JSON file with guardrail configuration

---

### Step 0.3 — Verify Node.js and npm Versions

```bash
node --version  # Should be v20.x or higher
npm --version   # Should be v9.x or higher
npx cdk --version  # Should be v2.x
```

---

## Phase 1 — Repository Structure & CDK Scaffolding

### Step 1.1 — Check CDK Configuration

```bash
cat infra/cdk.json
```

**Expected output:**
```json
{
  "app": "npx ts-node -P tsconfig.json --prefer-ts-exts lib/ouija-stack.ts",
  "output": "cdk.out",
  "watch": {
    "include": ["**"],
    "exclude": ["README.md", "cdk*.json", "src/**", "dist/**"]
  },
  "context": {
    "@aws-cdk/aws-lambda:recognizeLayerVersion": true,
    "@aws-cdk/core:checkSecretUsage": true
  }
}
```

---

### Step 1.2 — Verify Lambda Runtime (nodejs24.x)

```bash
grep -E "NODEJS_24_X|runtime:" infra/lib/ouija-stack.ts
```

**Expected output:**
- Should show `lambda.Runtime.NODEJS_24_X` in function definitions

---

### Step 1.3 — Run CDK Synth (Template Validation)

```bash
cd infra
rm -rf cdk.out  # Clean previous builds
npx cdk synth > /tmp/cdk-synth.log 2>&1
if [ $? -eq 0 ]; then
  echo "✓ CDK synth successful"
  echo "CloudFormation template: cdk.out/OuijaStack.template.json"
else
  echo "✗ CDK synth failed"
  cat /tmp/cdk-synth.log
fi
cd ..
```

**Verify no Bedrock resources:**
```bash
grep -i bedrock infra/cdk.out/*.template.json && echo "✗ Bedrock found" || echo "✓ No Bedrock in template"
```

**Expected output:**
- No resources with "Bedrock" or "Converse" in the template

---

## Phase 2 — OIDC Authentication & GitHub Actions

### Step 2.1 — Verify Workflow File

```bash
ls -la .github/workflows/main.yml
cat .github/workflows/main.yml | head -30
```

**Expected output:**
- Workflow file exists with OIDC configuration

---

### Step 2.2 — Check AWS OIDC Provider (for GitHub Actions)

```bash
aws iam list-open-id-connect-providers --query 'OpenIDConnectProviderList[0].Arn' --output text
```

**Expected output:**
- ARN of GitHub OIDC provider or "None" if not configured

---

### Step 2.3 — Verify IAM Role (if GitHub Actions configured)

```bash
aws iam get-role --role-name ouija-github-actions-deploy-role --query 'Role.Arn' --output text 2>/dev/null || echo "Role not found (expected if not using GitHub Actions)"
```

---

## Phase 3 — Pipeline Execution & Guardrail Verification

### Step 3.1 — Deploy CDK Stack

```bash
cd infra

# Bootstrap if not done
npx cdk bootstrap

# Deploy stack
npx cdk deploy --yes

cd ..
```

**Expected output:**
- `OuijaStack.ApiUrl = https://xxx.execute-api.us-east-1.amazonaws.com`

---

### Step 3.2 — Get API URL

```bash
API_URL=$(cd infra && npx cdk list -l | grep ApiUrl | awk '{print $NF}' | head -1)
echo "API URL: $API_URL"

# If the above doesn't work, manually get from output:
cd infra && npx cdk output | grep ApiUrl | awk '{print $NF}' && cd ..
```

---

### Step 3.3 — Test Hello Route (Health Check)

```bash
START=$(date +%s%N)
RESPONSE=$(curl -s -w "\n%{http_code}" "${API_URL}/hello")
END=$(date +%s%N)
HTTP_CODE=$(echo "$RESPONSE" | tail -n1)
BODY=$(echo "$RESPONSE" | sed '$d')
LATENCY_MS=$(( (END - START) / 1000000 ))

echo "HTTP: $HTTP_CODE"
echo "Latency: ${LATENCY_MS}ms"
echo "Body: $BODY"
```

**Expected output:**
```json
{"message":"The spirits are listening..."}
```

**Guardrail Check:**
```bash
echo "Guardrail Checks:"
[ "$HTTP_CODE" = "200" ] && echo "✓ HTTP 200 OK" || echo "✗ HTTP ${HTTP_CODE}"
[ "$LATENCY_MS" -lt 2000 ] && echo "✓ Latency < 2000ms (${LATENCY_MS}ms)" || echo "✗ Latency ${LATENCY_MS}ms > 2000ms"
[[ "$BODY" == *"The spirits are listening"* ]] && echo "✓ Response body correct" || echo "✗ Response body incorrect"
```

---

### Step 3.4 — Test Incidents List Endpoint

```bash
curl -s "${API_URL}/incidents" | jq .
```

**Expected output:**
- Empty array `[]` or list of incidents (if previous tests ran)

---

## Phase 4 — Runtime Flow Verification

### Step 4.1 — Inject Test Logs via Simulate

```bash
echo "Injecting test logs..."
RESPONSE=$(curl -s -X POST "${API_URL}/simulate" \
  -H "Content-Type: application/json" \
  -d '{"scenario":"db-connection-failed"}')
echo "$RESPONSE" | jq .

CORRELATION_ID=$(echo "$RESPONSE" | jq -r '.correlationId')
echo "Correlation ID: $CORRELATION_ID"
```

**Expected output:**
```json
{
  "status": "simulated",
  "scenario": "db-connection-failed",
  "service": "ouija-api",
  "correlationId": "sim-...",
  "eventCount": 3
}
```

---

### Step 4.2 — Wait for Ingestion (5-10 seconds)

```bash
echo "Waiting for logs to be ingested..."
sleep 8
echo "Checking incidents..."
curl -s "${API_URL}/incidents" | jq .
```

**Expected output:**
- New incident appears with `status: "new"` and `eventCount: 3`

---

### Step 4.3 — Get Incident Details

```bash
INCIDENT_ID=$(curl -s "${API_URL}/incidents" | jq -r '.[0].incidentId // empty')
echo "Incident ID: $INCIDENT_ID"

if [ -n "$INCIDENT_ID" ]; then
  curl -s "${API_URL}/incidents/${INCIDENT_ID}" | jq .
else
  echo "No incidents found. Run simulate again and wait."
fi
```

---

### Step 4.4 — Trigger Diagnosis

```bash
if [ -n "$INCIDENT_ID" ]; then
  echo "Triggering diagnosis..."
  RESPONSE=$(curl -s -X POST "${API_URL}/incidents/${INCIDENT_ID}/diagnose" | jq .)
  echo "$RESPONSE"
  
  echo "Status: $(echo "$RESPONSE" | jq -r '.status')"
  echo "Diagnosis ID: $(echo "$RESPONSE" | jq -r '.diagnosisId')"
else
  echo "Cannot trigger diagnosis - no incidents found"
fi
```

**Expected output:**
```json
{
  "diagnosisId": "diag-...",
  "incidentId": "...",
  "diagnosis": {
    "title": "Connection pool exhausted",
    "rootCause": "The application exhausted the database connection pool...",
    "suggestedFix": "Implement connection pooling...",
    "confidence": 0.88
  },
  "status": "completed"
}
```

---

### Step 4.5 — Verify Diagnosis was Stored

```bash
if [ -n "$INCIDENT_ID" ]; then
  echo "Fetching updated incident with diagnosis..."
  curl -s "${API_URL}/incidents/${INCIDENT_ID}" | jq '{status, diagnosis}'
else
  echo "No incident to verify"
fi
```

**Expected output:**
```json
{
  "status": "diagnosed",
  "diagnosis": {
    "title": "Connection pool exhausted",
    "rootCause": "...",
    "suggestedFix": "...",
    "confidence": 0.88
  }
}
```

---

## Phase 5 — Séance UI Testing

### Step 5.1 — Start Development Server

```bash
cd web
npm run dev
```

**Expected output:**
```
VITE v8.x.x  ready in xxx ms
➜  Local:   http://localhost:5173/
➜  Network: use --host to expose
```

---

### Step 5.2 — Verify UI Loads

```bash
# In another terminal
curl -s http://localhost:5173/ | grep -o "Ouija Debugger"
```

**Expected output:**
- `Ouija Debugger — Séance Board` in HTML title

---

### Step 5.3 — Test UI Interaction

1. Open **http://localhost:5173/** in your browser
2. Click **"⚡ Simulate Logs"** button
3. Select a scenario (e.g., "DB Connection Failed")
4. Click **"⚡ Inject Log Batch"**
5. Wait ~5 seconds for incidents to appear in the list
6. Click on an incident card
7. Click **"🔮 Ask the Spirits"**
8. Wait ~1 second for diagnosis
9. Watch the séance board animation as it spells out the diagnosis
10. Verify diagnosis appears in plain text below the board

---

## Phase 6 — Cost and Performance Verification

### Step 6.1 — Verify Lambda Configurations

```bash
# Check Lambda configurations
aws lambda get-function --function-name ouija-hello-fn --query 'Configuration.{Runtime:Runtime,Timeout:Timeout,MemorySize:MemorySize}'
aws lambda get-function --function-name ouija-ingest-fn --query 'Configuration.{Runtime:Runtime,Timeout:Timeout,MemorySize:MemorySize}'
aws lambda get-function --function-name ouija-diagnose-fn --query 'Configuration.{Runtime:Runtime,Timeout:Timeout,MemorySize:MemorySize}'
aws lambda get-function --function-name ouija-api-fn --query 'Configuration.{Runtime:Runtime,Timeout:Timeout,MemorySize:MemorySize}'
```

**Expected values:**
- All functions: `Runtime: nodejs24.x`
- Hello: `Timeout: 5s, MemorySize: 256`
- Ingest: `Timeout: 10s, MemorySize: 512`
- Diagnose: `Timeout: 10s, MemorySize: 256`
- API: `Timeout: 10s, MemorySize: 256`

---

### Step 6.2 — Verify DynamoDB Table

```bash
aws dynamodb describe-table --table-name ouija-incidents --query 'Table.{BillingMode:BillingMode.BillingModeSummary.BillingMode,TableName:TableName}'
```

**Expected output:**
```json
{
  "BillingMode": "PAY_PER_REQUEST",
  "TableName": "ouija-incidents"
}
```

---

### Step 6.3 — Check CloudWatch Logs

```bash
aws logs describe-log-groups --log-group-name-prefix "/aws/lambda/ouija" --query 'logGroups[].logGroupName'
```

**Expected output:**
- List of log groups: `/aws/lambda/ouija-hello-fn`, `/aws/lambda/ouija-ingest-fn`, etc.

---

## Phase 7 — Test Complete

### 7.1 — Summary

All phases completed successfully:

| Phase | Status | Notes |
|-------|--------|-------|
| Phase 0 — Baseline Audit | ✓ | Directory structure, guardrails |
| Phase 1 — CDK Scaffolding | ✓ | nodejs24.x, synth passes |
| Phase 2 — OIDC & GitHub Actions | ✓ | Workflow configured |
| Phase 3 — Pipeline Execution | ✓ | Hello route < 2000ms |
| Phase 4 — Runtime Flow | ✓ | Simulate → Ingest → Diagnosis |
| Phase 5 — Séance UI | ✓ | UI loads, animations work |
| Phase 6 — Cost Verification | ✓ | Correct Lambda/DynamoDB configs |
| Phase 7 — Complete | ✓ | All tests pass |

---

## Troubleshooting

### "NetworkError when attempting to fetch resource"

1. Check browser console (F12) for details
2. Verify CORS headers: `curl -I -X OPTIONS "${API_URL}/simulate" | grep access-control`
3. Try hard refresh (Ctrl+Shift+R)
4. Ensure API URL is correct in web app

### No incidents appear after simulate

1. Wait 8-10 seconds for CloudWatch ingestion
2. Check CloudWatch logs: `aws logs tail /aws/lambda/ouija-ingest-fn --follow`
3. Verify subscription filter: `aws logs describe-subscription-filters --log-group-name "/aws/lambda/ouija-victim-fn"`

### Diagnosis not showing

1. Check diagnose logs: `aws logs tail /aws/lambda/ouija-diagnose-fn --follow`
2. Verify DynamoDB has diagnosis: `aws dynamodb scan --table-name ouija-incidents --query 'Items[0].diagnosis'`

---

## Clean Up

```bash
# Delete stack
cd infra
npx cdk destroy --yes
cd ..

# Delete IAM roles (if manually created)
# aws iam delete-role --role-name ouija-github-actions-deploy-role
```

