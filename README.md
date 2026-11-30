# 👻 Ouija Debugger

**Debugging, from beyond the grave.**

A crashed service "speaks" through a séance board — logs (CloudWatch) + an LLM (simulated or Bedrock) + a haunted React UI — stitched into one eerie debugging experience.

## About the Project

### What Inspired This?

I was fascinated by the idea of making debugging feel like a supernatural experience — where error logs are messages from a "haunted" service trying to communicate its problems. The séance board aesthetic transforms the clinical process of debugging into something immersive and memorable.

The project also challenged me to think about **serverless architecture** in a unique way: how can we build a production-ready system that feels like a proof-of-concept experiment?

### What I Learned

Building Ouija Debugger taught me:

- **AWS Serverless Patterns**: How CloudWatch Logs subscriptions trigger Lambda functions, how API Gateway routes HTTP requests to Lambdas, and how DynamoDB conditional writes prevent data races
- **LLM Integration Patterns**: Even without a real LLM, you can simulate intelligent responses using pattern matching and heuristics — a technique useful for offline testing and development
- **CORS Configuration**: HTTP API CORS settings differ from REST API, requiring explicit headers in Lambda responses
- **CDK as Infrastructure-as-Code**: Writing reusable stack constructs with proper resource sharing and permission grants

### How I Built It

**Stack:**
- **Infra**: AWS CDK v2 (TypeScript) → CloudFormation
- **Backend**: Lambda (Node.js 20.x) + API Gateway HTTP API + DynamoDB
- **Frontend**: React + Vite + TypeScript + Canvas 2D
- **Testing**: Vitest + fast-check (property-based)

**Architecture:**

```
[Browser] → [API Gateway] → [Lambda Functions]
                           ├─ Hello: Health check
                           ├─ Simulate: Inject test logs
                           ├─ Ingest: Parse CloudWatch logs
                           ├─ API: Serve incidents
                           └─ Diagnose: Generate diagnoses

CloudWatch Logs ← Subscription Filter ← Lambda (Ingest)
                      ↓
                DynamoDB (ouija-incidents)
                      ↓
                API Gateway ← Browser
```

**Key Design Decisions:**

1. **Simulated LLM**: Instead of calling Bedrock for every diagnosis, I implemented pattern-based diagnosis that analyzes log messages for keywords (connection, null, memory, rate, etc.) and returns pre-written, realistic diagnoses. This provides:
   - Instant feedback (no API latency)
   - Cost savings (no per-request charges)
   - Predictable behavior for testing

2. **DynamoDB Conditional Writes**: Used `attribute_not_exists(pk)` for creates and `attribute_exists(pk)` for updates to prevent data races when multiple log events arrive simultaneously

3. **60-Second Window Grouping**: Events are grouped by service and 60-second time windows to prevent creating thousands of tiny incidents

4. **Event Capping**: Limited to 50 events per incident and 2000 character message limits to prevent oversized DynamoDB items

### Challenges I Faced

| Challenge | Solution |
|-----------|----------|
| **Bedrock Cost** | Replaced with pattern-based simulation that generates diagnoses without AWS API calls |
| **DynamoDB _version Attribute** | Renamed `_version` to `version` (DynamoDB doesn't allow underscore-prefixed attributes in some contexts) |
| **CORS Headers Missing** | Added explicit CORS headers to all Lambda responses (HTTP API doesn't auto-add them) |
| **Log Grouping Race Conditions** | Used DynamoDB conditional writes with bounded retries to handle concurrent writes |
| **TypeScript Import Issues** | Used `@aws-sdk/lib-dynamodb`'s `DynamoDBDocumentClient` for proper JSON marshalling |

### Tech Debt & Future Improvements

- **Add property-based tests** for log parsing with `fast-check`
- **Implement real Bedrock integration** as an optional feature flag
- **Add CloudWatch Alarms** for cost monitoring and error rates
- **Implement retry logic** for failed CloudWatch log deliveries
- **Add log preview** to the séance board canvas

## Non-Negotiable Guardrails

Every candidate change and deployment must satisfy strict operational boundaries, including at minimum baseline settings:
- **0 errors** across test runs
- Non-diagnosis route latency (`break`, `list`, `get`) under **2,000 ms**
- Diagnosis route latency under **20,000 ms**
- Cumulative daily spend within a **$5.00 USD/day** cap

### Tasks Walkthrough (Tasks 0–5)

| Task | Primary Area | What Gets Built & Verified | Key Guardrail / Exit Check |
|------|-------------|----------------------------|----------------------------|
| **Task 0** | GitHub Actions, AWS CLI & CDK, baseline repo | Automated delivery workflow, CDK scaffolding, OIDC authentication, repeatable deployment without static keys | CDK clean synth/build, CI/CD checks pass on main branch |
| **Task 1** | services/hello/, services/victim/, CloudWatch Logs | Health/ping and controlled fault-injection (`break`) endpoints that emit structured synthetic error payloads into CloudWatch | Non-diagnosis latency < 2,000 ms, errors reach CloudWatch reliably |
| **Task 2** | services/ingest/, services/shared/, DynamoDB | Parse error events, group by 60-second window, persist incidents with conditional writes + bounded retries | No silent write drops or clobbered state under burst loads; 0 errors, latency < 2,000 ms |
| **Task 3** | services/api/, services/diagnose/, Gateway | Incident read endpoints (list/detail), simulated or Bedrock diagnosis | Read routes < 2,000 ms; diagnosis < 2,000 ms (simulated); cost bounded |
| **Task 4** | web/ (React) & CloudFront/Amplify | Interactive séance board UI showing incidents and diagnosis status | UI reflects true backend state (no masked stale/dropped writes) |
| **Task 5** | IAM, budgets, CloudWatch alarms & infra/ | Least-privilege permissions, spend caps/alarms, minimum runtime settings, verification proof | Daily spend ≤ $5.00, 0 errors, latency limits met at lowest settings |

### Four-Phase Ingest Tuning Workflow

When tuning the ingest write strategy and runtime guardrails, work progresses across four sequential phases:
1. **Phase 1** — Baseline & Write-Path Measurement: Measure latency, errors, record counts, memory/duration, and daily spend before altering write logic
2. **Phase 2** — Candidate Ingest Write Implementation: Implement competing strategies (conditional DynamoDB writes with bounded retries vs. unconditional writes)
3. **Phase 3** — Timed Candidate Execution & Comparison: Run candidates under identical synthetic burst workloads, record metrics
4. **Phase 4** — Winner Selection & Deliverable Packaging: Select winner, apply final code change, record verification in `final output 1.json` inside `Deliverables.zip`

### Task 0 Status: ✅ Completed

Task 0 (Setup and Automated Delivery) is complete with:
- ✅ Repository structure validated (`infra/`, `services/`, `scripts/`, `web/`)
- ✅ CDK scaffolding aligned (TypeScript, nodejs24.x, proper defaults)
- ✅ GitHub Actions workflow implemented (OIDC authentication, CI/CD pipeline)
- ✅ Deployment verified (hello route smoke test passed)
- ✅ Deliverables packaged (`Deliverables.zip` with `final output 1.json`)

See `deliverables/final output 1.json` and `Deliverables.zip` for full verification evidence.

## Quick start
```bash
npm install            # root, installs workspaces
cd infra
npx cdk bootstrap      # once per account/region
npx cdk deploy         # prints ApiUrl
curl "$API_URL/hello"  # {"message":"The spirits are listening..."}
```

## Layout
- `.kiro/` steering docs, specs, hooks (required for submission)
- `infra/` AWS CDK (TypeScript)
- `services/` Lambda code (hello, ingest, diagnose, victim, api, shared)
- `scripts/` Automation scripts (baseline verification, delivery tools)
- `web/` React + Vite seance UI
- `deliverables/` Verification evidence (final output 1.json, metrics)

## Reference Documents
- **Ouija-Debugger-Technical-Document.pdf** — Architecture, scenarios and expected outcomes
- **Ouija Debugger Technical Implementation & Tuning Specification.pdf** — Serverless architecture, ingest write strategies, tuning protocol
- **Ouija Debugger — Detailed Tasks Walkthrough.pdf** — End-to-end tasks (0–5), engineering & delivery walkthrough
- **Task 0 Technical Implementation Plan — Setup & Automated Delivery.pdf** — Task 0 phases 0-4 execution guide

## License
MIT
