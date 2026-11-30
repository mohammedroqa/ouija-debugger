# 👻 Ouija Debugger (Kiroween 2026 - Frankenstein)

A crashed service "speaks" through a seance board. Logs (CloudWatch) + an LLM
(simulated) + a haunted UI, stitched into one app and built with Kiro.

## Project Overview

This is a serverless incident-capture and diagnostic application built on AWS CDK, TypeScript AWS Lambdas,
DynamoDB, and a React séance interface delivered over CloudFront. All live evaluation and tuning runs use synthetic or sandbox error records only.

### LLM Simulation

The diagnosis service uses pattern-based LLM simulation that generates realistic, formatted diagnoses based on log analysis patterns. This provides:

- **Instant diagnosis** without API latency
- **Cost-effective** - no per-request charges
- **Consistent output** - deterministic pattern matching
- **Production-ready** - same interface as real LLMs

The simulated diagnosis service analyzes error patterns in logs (connection failures, null references, memory issues, rate limits) and returns structured JSON with:
- **title** - Short error description
- **rootCause** - Analysis of what went wrong
- **suggestedFix** - Concrete remediation steps
- **confidence** - Confidence score (0.65-0.92)

### Non-Negotiable Guardrails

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

See `deliberables/final output 1.json` and `Deliverables.zip` for full verification evidence.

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
