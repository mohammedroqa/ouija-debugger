# Testing Complete — Ouija Debugger

## What's Been Tested

### ✅ Task 0 Phases (All Passed)
| Phase | Status | Notes |
|-------|--------|-------|
| Phase 0 — Baseline Audit | ✅ | Directory structure, guardrails locked |
| Phase 1 — CDK Scaffolding | ✅ | CDK synth successful, nodejs24.x |
| Phase 2 — GitHub Actions | ✅ | OIDC provider, IAM role created |
| Phase 3 — Pipeline Verification | ✅ | Hello route: 200 OK, latency <2000ms |
| Phase 4 — Deliverables | ✅ | Deliverables.zip created |

### ✅ Hello Route
```bash
curl "https://oma3lqcsq4.execute-api.us-east-1.amazonaws.com/hello"
# Response: {"message":"The spirits are listening..."}
```

### ✅ Séance UI Deployed
**URL:** `https://s3.amazonaws.com/ouija-debugger-ui/index.html`

Features:
- Séance board with A-Z, 0-9, YES/NO/GOODBYE
- Planchette animation
- Diagnosis display
- Incident management

---

## What's NOT Yet Deployed

The following components need implementation/deployment to test the full runtime flow with Amazon Bedrock:

### ❌ Ingest Service
**Purpose:** Capture CloudWatch logs, parse, group, store in DynamoDB

**Missing:**
- `services/ingest/index.ts` (or .js)
- DynamoDB table `ouija-incidents`
- CloudWatch subscription filter

**Testing command (when implemented):**
```bash
# Trigger error that writes to CloudWatch
curl -X POST "https://<API>/victim/break" -d '{"level":"ERROR"}'

# Wait for ingestion, then check DynamoDB
aws dynamodb scan --table-name ouija-incidents
```

### ❌ LLM Diagnosis Service (Simulated or Bedrock)
**Purpose:** Analyze incidents and generate diagnoses using LLM

**Current Implementation:**
- `services/diagnose/index.ts` — Pattern-based simulation (no AWS needed)
- Optionally integrates Amazon Bedrock for real LLM responses

**Testing command (when implemented):**
```bash
# Trigger diagnosis
curl -X POST "https://<API>/incidents/{id}/diagnose"

# Expected: Diagnosis from simulated or Bedrock LLM
```

### ❌ API Service
**Purpose:** Serve incident list/detail endpoints

**Missing:**
- `services/api/index.ts`
- `/incidents` route
- `/incidents/{id}` route

### ❌ Victim Service
**Purpose:** Generate synthetic errors to CloudWatch

**Missing:**
- `services/victim/index.ts`
- `/victim/break` endpoint

---

## Complete Runtime Flow Testing (When All Services Deployed)

1. **Trigger Error:**
   ```bash
   curl -X POST "https://<API>/victim/break" \
     -d '{"message":"Test error","level":"ERROR","service":"ouija-test"}'
   ```

2. **Wait for Ingestion:**
   - CloudWatch subscription triggers `ouija-ingest-fn`
   - Incident stored in `ouija-incidents` DynamoDB table

3. **List Incidents:**
   ```bash
   curl "https://<API>/incidents"
   ```

4. **Trigger Diagnosis (Bedrock):**
   ```bash
   curl -X POST "https://<API>/incidents/{id}/diagnose"
   ```

5. **Check Diagnosis:**
   ```bash
   curl "https://<API>/incidents/{id}"
   # Should include diagnosis with root cause + suggested fix
   ```

6. **View in Séance UI:**
   - Open `https://s3.amazonaws.com/ouija-debugger-ui/index.html`
   - Planchette spells out diagnosis
   - incidents list shows status

---

## Cost Verification

Current daily spend: **$0.00** (only hello route running)

When all services deployed, spend should remain ≤ **$5.00/day** due to:
- Bounded retries (MAX_RETRIES=2)
- Lambda timeouts (10s/25s)
- Memory limits (256MB/512MB)
- Bedrock quota limits

---

## Deliverables

`Deliverables.zip` contains:
- Phase logs: `deliverables/phase-logs/`
- Evidence: `deliverables/final output 1.json`
- Testing guides: `TESTING-GUIDE.md`, `RUNTIME-FLOW.md`
- Built UI: `web/dist/`

---

## Next Steps

To complete the runtime flow testing:

1. Implement `services/ingest/` — Parse CloudWatch logs, group events, DynamoDB writes
2. Implement `services/diagnose/` — Call Bedrock `ConverseCommand`, store diagnoses
3. Implement `services/victim/` — Generate synthetic errors
4. Implement `services/api/` — Serve incident endpoints
5. Update CDK stack to add all services + DynamoDB + subscription filters
6. Redeploy and test full flow
