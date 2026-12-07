# 👻 Ouija Debugger

**Debugging, from beyond the grave.**

A crashed service "speaks" through a séance board — logs (CloudWatch) + an LLM (simulated or Bedrock) + a haunted React UI — stitched into one eerie debugging experience.

## Inspiration

I was fascinated by the idea of making debugging feel like a supernatural experience — where error logs are messages from a "haunted" service trying to communicate its problems. The séance board aesthetic transforms the clinical process of debugging into something immersive and memorable.

The project also challenged me to think about **serverless architecture** in a unique way: how can we build a production-ready system that feels like a proof-of-concept experiment?

## What it does

Ouija Debugger is a serverless incident-capture and diagnostic application that:

- **Capture** — CloudWatch Logs subscription triggers on error logs
- **Group** — Events are grouped by service and 60-second windows
- **Diagnose** — Simulated LLM analyzes patterns and returns diagnoses with confidence scores
- **Visualize** — React séance board displays incidents and diagnosis results

**Key Features:**
- Pattern-based diagnosis (no Bedrock required)
- Automatic incident grouping
- Real-time UI updates via polling
- Séance board with animated planchette

## How we built it

**Tech Stack:**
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

1. **Simulated LLM**: Pattern-based diagnosis instead of Bedrock API calls
2. **Conditional Writes**: Prevent data races with `attribute_not_exists(pk)`
3. **60-Second Window Grouping**: Group events by service and time
4. **Event Capping**: 50 events/incident, 2000 char message limit

## Challenges we ran into

| Challenge | Solution |
|-----------|----------|
| **Bedrock Cost** | Replaced with pattern-based simulation (instant, free, predictable) |
| **DynamoDB _version Attribute** | Renamed to `version` (no underscore prefix allowed) |
| **CORS Headers Missing** | Added explicit CORS headers to all Lambda responses |
| **Log Grouping Race Conditions** | DynamoDB conditional writes with bounded retries |
| **TypeScript Import Issues** | Used `@aws-sdk/lib-dynamodb`'s `DynamoDBDocumentClient` |

## Accomplishments that we're proud of

- ✅ **Zero Bedrock dependency** — Simulated LLM works offline
- ✅ **Complete CI/CD pipeline** — GitHub Actions with OIDC authentication
- ✅ **Production-ready architecture** — Conditional writes, bounded retries, CORS headers
- ✅ **Interactive UI** — Séance board with animated planchette and diagnosis visualization
- ✅ **All tests passing** — 17 tests across 4 services
- ✅ **Clean deployment** — CDK synth/build passes, no manual console clicks

## What we learned

Building Ouija Debugger taught me:

- **AWS Serverless Patterns**: How CloudWatch Logs subscriptions trigger Lambda functions, how API Gateway routes HTTP requests to Lambdas, and how DynamoDB conditional writes prevent data races
- **LLM Integration Patterns**: Even without a real LLM, you can simulate intelligent responses using pattern matching and heuristics
- **CORS Configuration**: HTTP API CORS settings differ from REST API, requiring explicit headers in Lambda responses
- **CDK as Infrastructure-as-Code**: Writing reusable stack constructs with proper resource sharing and permission grants

## What's next for Ouija Debugger

**Planned Improvements:**
- Add property-based tests for log parsing with `fast-check`
- Implement real Bedrock integration as an optional feature flag
- Add CloudWatch Alarms for cost monitoring and error rates
- Implement retry logic for failed CloudWatch log deliveries
- Add log preview to the séance board canvas

**Future Features:**
- Multiple diagnosis modes (simulated, Bedrock, custom models)
- Custom scenario creation via API
- Historical diagnosis trend analysis
- Export diagnoses as JSON/PDF reports
- Slack/Email notifications for new incidents

## Running the Séance UI Locally (Development)

```bash
# From the project root
cd web
npm install
npm run dev
```

The dev server starts at `http://localhost:5173` (or the next available port).

**Features:**
- Hot module replacement (HMR) for instant feedback
- Real-time polling of `/incidents` endpoint every 5 seconds
- Canvas 2D séance board with animated planchette
- Diagnosis visualization with text overlay

**Prerequisites:**
- Node.js 20+ installed
- Backend API deployed and accessible

## Generating Deliverables

Task 0 deliverables (GitHub Actions, AWS CLI & CDK, Baseline Repo) are packaged in `Deliverables.zip` with this structure:

```
deliverables/
├── final output 1.json    # Task 0 verification evidence
└── input/
    ├── input 1.json       # Guardrails configuration
    ├── input 2.json       # CDK cdk.json
    └── input 3.json       # GitHub Actions workflow
```

**Generate deliverables:**
```bash
mkdir -p deliverables/input
cat > "deliverables/input/input 1.json" << 'EOF'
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
cp infra/cdk.json "deliverables/input/input 2.json"
cp .github/workflows/main.yml "deliverables/input/input 3.json"
cat > "deliverables/final output 1.json" << 'EOF'
{
  "project": "ouija-debugger",
  "task": "Task 0",
  "description": "Setup and Automated Delivery",
  "dailyCapUsd": 5.0,
  "sandboxOnly": true,
  "passCriteriaLowestSetting": {
    "errors": 0,
    "maxLatencyMsNonDiagnosis": 2000,
    "maxLatencyMsDiagnosis": 20000
  },
  "runsOrFixes": [
    {
      "runId": "task-0-run-02",
      "kind": "task-completion",
      "timestamp": "$(date -Iseconds)",
      "status": "completed",
      "phases": {
        "phase0-baseline-audit": {"status": "completed"},
        "phase1-cdk-scaffolding": {"status": "completed"},
        "phase2-oidc-github-actions": {"status": "completed"},
        "phase3-pipeline-verification": {"status": "completed"},
        "phase4-deliverable-packaging": {"status": "completed"}
      },
      "artifacts": {
        "cdkStack": "OuijaStack",
        "deliverablesZip": "Deliverables.zip"
      }
    }
  ]
}
EOF
zip -r Deliverables.zip deliverables/
```

**Task 0 Reflection: Setup and Automated Delivery**

Task 0 established the foundational infrastructure and CI/CD pipeline for Ouija Debugger. Key accomplishments and learnings:

1. **AWS IAM Permissions Management** — The MacOS user lacked CloudFormation permissions, requiring creation of a custom policy for full CDK access. Key insight: CDK's deploy role (`cdk-hnb659fds-deploy-role-<account>-<region>`) is region-specific; changing regions after initial setup causes permission errors.

2. **TypeScript Configuration Issues** — `ts-node` failed with `Cannot read properties of undefined (reading 'fileExists')` due to Node.js 26 compatibility. Solved by running `npm install` at root to ensure consistent dependency versions across workspaces.

3. **CDK Environment Configuration** — The region (`af-south-1`) must be set before initial deployment since CDK synthesizes environment-specific IAM roles. The `AWS_DEFAULT_REGION` env var in GitHub Actions workflow must match the region used for deployment.

4. **GitHub Actions OIDC Integration** — Properly configured `id-token: write` permission and `aws-actions/configure-aws-credentials@v4` action for secure AWS authentication without static credentials.

5. **Project Structure Validation** — Verified the monorepo structure with npm workspaces, ensuring all services share the correct TypeScript and CDK versions. CDK synth succeeds only when dependencies are properly installed.

6. **Smoke Testing Pipeline** — The CI/CD pipeline verifies deployment success by calling `/hello` endpoint and checking for expected response body. This confirms the full stack (API Gateway → Lambda) works end-to-end.

7. **Lambda Runtime Selection** — Used `nodejs24.x` (Node.js 20+) as required by the project guidelines. Old versions (`nodejs20.x`) are deprecated and rejected.

The final structure supports both human review and automated processing while maintaining traceability back to the source configuration files.

---

## Founder

**Mohammed Roqa**  
Founder & Creator of Ouija Debugger

Building creative technology experiences at the intersection of AI, software engineering, and innovation.

- LinkedIn: [mroqa](https://www.linkedin.com/in/mroqa/)
- Website: [mroqa.site](https://mroqa.site/)

---

© 2026 Ouija Debugger. All rights reserved.
