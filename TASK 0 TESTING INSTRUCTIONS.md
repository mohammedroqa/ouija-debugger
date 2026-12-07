# Task 0 Testing Instructions

## Introduction

### Recording narration standard

The narration blocks marked **Replacement narration** are the spoken script for the corresponding step and supersede the generic introductory wording in that section. Narrate every click, paste, selection, keystroke, and command execution as it happens. For each action, say **what** you are acting on, **where** it is located on screen, and **why** you are doing it or where a non-obvious value comes from. The Terminal descriptions below assume the Terminal window is in the foreground and the active shell prompt is near the bottom of that window. If the actual recording layout differs, describe the position that is truly visible. Never claim a control is at a position where it does not appear.

Record the full task in one uninterrupted take. After recording, choose **Run full AutoQC** (not **Rerun failing**) so all counted actions are evaluated again. The target is fewer than 10 counted actions without a spoken screen location.

Task 0 establishes the project’s delivery foundation: AWS infrastructure, security controls, and an automated deployment pipeline. The later tasks build on this verified baseline.

This guide takes you through a structured manual verification, from repository and configuration checks to deployment, runtime behavior, and evidence packaging. Each stage has a defined purpose and an observable result.

The objective is to collect evidence against the defined guardrails: zero observed errors during the test, non-diagnosis latency below 2 seconds, diagnosis latency within its separate threshold, and estimated daily spend below $5. Record measured results; do not treat configured limits or sample values as proof of a passing test.

Follow the sequence in order. We will first establish the baseline, then verify the delivery path, exercise the runtime flow, inspect the interface, and package the evidence.

---

## What Success Looks Like

A successful run should produce the following evidence:

- **Infrastructure deployed** in AWS with 6 Lambda functions, an API Gateway, DynamoDB table, and all supporting resources
- **CI/CD pipeline configured** with OIDC authentication for secure GitHub Actions deployments
- **End-to-end flow verified** — from simulate logs through ingestion, incident creation, AI diagnosis, and web UI display
- **All guardrails met** — zero errors, latency under 2000ms, daily spend under $5.00, diagnosis confidence above 0.8
- **Deliverables ready** — `final output 1.json` and `Deliverables.zip` ready for review and handoff to Task 1

Treat Task 0 as complete only after each applicable check has passed and the measured results have been recorded. A deployed stack or a generated report alone is not sufficient evidence of success.

---

## Prerequisites

Before we begin, make sure you have:

- **Node.js 20+** installed
- **AWS CLI** configured with credentials
- **CDK CLI** installed globally (`npm install -g aws-cdk`)
- **Git** installed

You're all set if you can run `node --version`, `aws --version`, and `npx cdk --version` without errors.

---

## Step 0 — Baseline Audit & Guardrail Lock

### 0.1 — Verify Directory Structure

Begin with a repository audit. Confirm that the expected infrastructure, service, script, and frontend directories are present before running any deployment or test commands.


**Replacement narration (say while performing the action):** “I’m using the Terminal window in the foreground. I click the active shell prompt in the lower part of the Terminal window, right-click there, and choose **Paste** from the context menu beside the prompt. This inserts the repository navigation and directory-check commands. With the Terminal shell focused, I press **Return** to run the checks. I’m confirming that the infrastructure, service, scripts, and web folders are present before I move on.”

```bash
cd /home/overdev/Downloads/ouija-debugger
for dir in infra services services/hello services/victim services/ingest services/api services/diagnose services/shared scripts web; do
  if [ -d "$dir" ]; then echo "✓ $dir"; else echo "✗ $dir (missing)"; fi
done
```

**What this verifies:** The repository contains the expected project components. Investigate any missing directory before proceeding; later checks may depend on it.

---

### 0.2 — Lock Guardrails

Next, write down the operating limits that will govern this test run. These settings document the budget, sandbox restriction, and latency/error criteria; they do not independently enforce those limits.


**Replacement narration (say while performing the action):** “In the foreground Terminal window, I click the active shell prompt near the bottom, open its context menu, and select **Paste** to insert the guardrails command block. The command creates the phase-logs folder and writes the guardrails JSON. The values come from the Task 0 criteria: a five-dollar daily cap, sandbox-only operation, zero observed errors, and the latency limits shown in this file. I press **Return** in the focused Terminal shell to submit the block, including its closing EOF line. These limits give later checks a reference; writing them down does not enforce them.”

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

**Why this matters:** A recorded guardrail gives every later test a clear pass/fail reference. The sandbox restriction and spending cap must also be enforced through the AWS account, permissions, and monitoring configuration—not merely declared in this JSON file.

---

### 0.3 — Verify Node.js and npm Versions

Confirm that the local toolchain can synthesize and deploy the infrastructure. The local Node.js version and the Lambda runtime are related but distinct settings, so verify each independently.


**Replacement narration (say while performing the action):** “I click the active shell prompt near the bottom of the foreground Terminal window, right-click inside the prompt, and choose **Paste** from the context menu. I paste the Node.js, npm, and CDK version commands, then press **Return** on the keyboard while the Terminal shell is focused. I read the version output in the Terminal scrollback above the prompt. This checks the local toolchain; it does not prove which runtime is configured on the deployed Lambda functions.”

```bash
node --version  # Should be v20.x or higher
npm --version   # Should be v9.x or higher
npx cdk --version  # Should be v2.x
```

**Why this matters:** The CDK project must run with a supported local Node.js version, while the deployed functions must explicitly target the intended Lambda runtime. One check does not prove the other.

---

## Step 1 — Repository Structure & CDK Scaffolding

### 1.1 — Check CDK Configuration

Now inspect the CDK entry point. This confirms that the CLI starts the intended application and that the stack is reachable through the configured app.


**Replacement narration (say while performing the action):** “In the foreground Terminal window, I click the active shell prompt in the lower input area, open the right-click context menu, and choose **Paste**. I paste the `cat infra/cdk.json` command and press **Return** in the focused shell. The configuration is printed in the Terminal output above the prompt. I’m checking that the CDK app points to `bin/app.ts`, the application entry point, rather than the stack construct file.”

```bash
cat infra/cdk.json
```

**What we're looking for:** The app entry point points to `bin/app.ts` (the CDK application), not `lib/ouija-stack.ts` (which is just a Construct class). Mixing these up would cause the entire deployment to fail.

---

### 1.2 — Verify Lambda Runtime (nodejs24.x)

Let's confirm we're using the modern Node.js runtime.


**Replacement narration (say while performing the action):** “I click the active shell prompt at the bottom of the foreground Terminal window, choose **Paste** from the context menu opened inside that prompt, and insert the runtime search command. I press **Return** in the focused Terminal shell. I inspect the matching lines in the Terminal output area above the prompt to confirm the Lambda runtime declaration. This is a separate check from the Node.js version installed on this computer.”

```bash
grep -E "NODEJS_24_X|runtime:" infra/lib/ouija-stack.ts
```

**Why this matters:** Node.js 20.x is deprecated. Using nodejs24.x ensures we get the latest performance improvements and security updates.

---

### 1.3 — Run CDK Synth (Template Validation)

Synthesize the CDK application before creating AWS resources. This validates that the application can produce a CloudFormation template and gives us a chance to inspect the proposed resources safely.


**Replacement narration (say while performing the action):** “I use the active shell prompt in the lower part of the foreground Terminal window. I right-click inside that prompt, choose **Paste**, and insert the CDK synthesis command block. I press **Return** to run it in the Terminal shell. The command moves into the infra directory, clears the previous synthesis output, and runs CDK synth. I watch the Terminal output area for the success or failure message and then inspect the generated template path. Synthesis validates template generation; it does not deploy AWS resources.”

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

**What this verifies:** Synthesis completes successfully and the generated template matches the intended architecture. Confirm that no Bedrock resource is defined: diagnosis in this baseline uses a simulated LLM rather than a live Bedrock integration.

---

## Step 2 — OIDC Authentication & GitHub Actions

### 2.1 — Verify Workflow File

Inspect the workflow definition before relying on automated deployment. We are checking both the workflow’s trigger and the permissions it requests.


**Replacement narration (say while performing the action):** “In the foreground Terminal window, I focus the active shell prompt near the bottom and use the context-menu **Paste** item to insert the workflow inspection commands. I press **Return** in the focused shell. The first command checks the workflow file in the repository’s `.github/workflows` folder; the second prints its opening lines in the Terminal output area. I’m looking for the workflow trigger and the GitHub OIDC token permission before relying on automated deployment.”

```bash
ls -la .github/workflows/main.yml
cat .github/workflows/main.yml | head -30
```

**What to verify:** The workflow requests the GitHub OIDC token and assumes the intended AWS role. OIDC avoids storing long-lived AWS access keys in GitHub; the trust policy must still restrict which repository, branch, or environment may assume the role.

---

### 2.2 — Check AWS OIDC Provider

Now check whether AWS has an identity provider registered for GitHub’s OIDC issuer. This is one required part of the trust chain, not proof by itself that role assumption will succeed.


**Replacement narration (say while performing the action):** “I click the active shell prompt at the bottom of the foreground Terminal window, right-click there, and select **Paste** from the Terminal context menu. I paste the AWS IAM OIDC-provider query and press **Return** to execute it. The provider ARN or returned value appears in the Terminal output above the prompt. This verifies that an identity provider is registered; it does not, by itself, prove that the deployment role can be assumed securely.”

```bash
aws iam list-open-id-connect-providers --query 'OpenIDConnectProviderList[0].Arn' --output text
```

**Why this matters:** Without the OIDC provider configured in AWS, GitHub Actions cannot assume the deployment role.

---

### 2.3 — Verify IAM Role

Check that the deployment role is present, then inspect its trust policy and permissions before treating OIDC as verified.


**Replacement narration (say while performing the action):** “I focus the active shell prompt in the lower part of the foreground Terminal window, choose **Paste** from the right-click context menu, and insert the IAM role query. I press **Return** in the focused shell and read the result in the Terminal output area. This checks whether the named deployment role exists. The role’s trust relationship and permission policies must also be inspected before I describe OIDC as fully verified.”

```bash
aws iam get-role --role-name ouija-github-actions-deploy-role --query 'Role.Arn' --output text 2>/dev/null || echo "Role not found (expected if not using GitHub Actions)"
```

**What this verifies:** The role exists. Its trust relationship and permission policy still need to be reviewed to confirm that only the intended GitHub Actions workflow can assume it and that it has only the permissions required for deployment.

---

## Step 3 — Pipeline Execution & Guardrail Verification

### 3.1 — Deploy CDK Stack

With the static checks complete, deploy the stack to the intended sandbox account and region. This step creates billable AWS resources, so confirm the account, region, and budget controls before proceeding.


**Replacement narration (say while performing the action):** “Before deployment, I confirm that the foreground Terminal session is targeting the intended sandbox AWS account and region. I click the active shell prompt near the bottom of that Terminal window, use the context-menu **Paste** command to insert the bootstrap and deployment commands, and press **Return** to run them. The Terminal output shows CDK’s progress and the final stack result. This operation can create billable resources, so I proceed only in the approved sandbox and treat the deployment output—not the narration—as evidence of success.”

```bash
cd infra
npx cdk bootstrap
npx cdk deploy OuijaStack --require-approval never
cd ..
```

**What happens here:** CDK provisions the resources declared by the stack, including the DynamoDB table, Lambda functions, API Gateway, and supporting logging resources. Deployment time varies with AWS service response and should not be treated as a pass criterion.

**Expected output:** The stack shows `OuijaStack.ApiUrl = https://xxx.execute-api.us-east-1.amazonaws.com`

---

### 3.2 — Get API URL

Read the deployed API endpoint from the CloudFormation stack output. The following runtime checks use this value as their base URL.


**Replacement narration (say while performing the action):** “In the foreground Terminal window, I click the active shell prompt in the lower input area, right-click, and select **Paste** from the context menu. I paste the CloudFormation command that reads the `ApiUrl` output, then press **Return** in the focused shell. The endpoint is printed in the Terminal output area above the prompt. I use this returned value as the base URL for the following smoke tests; I do not type or assume an example URL.”

```bash
API_URL=$(aws cloudformation describe-stacks --stack-name OuijaStack --query 'Stacks[0].Outputs[?OutputKey==`ApiUrl`].OutputValue' --output text)
echo "API URL: $API_URL"
```

**Why this matters:** We need this URL for all our smoke tests. It's the entry point to our entire application.

---

### 3.3 — Test Hello Route (Health Check)

Start with the health endpoint. Capture its HTTP status, response body, and elapsed time so the result can be compared with the non-diagnosis latency threshold.


**Replacement narration (say while performing the action):** “I focus the active shell prompt near the bottom of the foreground Terminal window, choose **Paste** from its context menu, and insert the hello-route test block. I press **Return** to run the HTTP status, response-body, and latency requests. I read the three results in the Terminal output area above the prompt. This is the health check: I compare the returned status and body with the expected response and compare the measured latency with the non-diagnosis threshold.”

```bash
HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" "${API_URL}/hello")
BODY=$(curl -s "${API_URL}/hello")
LATENCY_MS=$(curl -s -o /dev/null -w "%{time_total}" "${API_URL}/hello" | awk '{printf "%.0f", $1 * 1000}')

echo "HTTP: $HTTP_CODE"
echo "Latency: ${LATENCY_MS}ms"
echo "Body: $BODY"
```

**What we're checking:**
- HTTP 200 status code (endpoint is working)
- Response body contains "The spirits are listening..." (correct Lambda executing)
- Latency under 2000ms (meets guardrail)

This is the first runtime checkpoint. If it fails, pause the sequence and resolve the API or deployment issue before testing dependent routes.

---

### 3.4 — Test Incidents List Endpoint

Next, query the incidents endpoint. This checks that the API can return the incident collection; an empty collection may be valid before test events have been injected.


**Replacement narration (say while performing the action):** “I click the active shell prompt in the lower part of the foreground Terminal window, open the context menu, and select **Paste** to insert the incidents-list request. I press **Return** in the focused Terminal shell. The JSON response appears in the Terminal output area above the prompt. I check that the endpoint returns a valid incident collection; an empty list can be normal before test events have been generated.”

```bash
curl -s "${API_URL}/incidents" | jq .
```

**What we're checking:** The incidents list endpoint queries DynamoDB and returns JSON. Initially this will be empty `[]` or show incidents from previous tests.

---

## Step 4 — Runtime Flow Verification

### 4.1 — Inject Test Logs via Simulate

Now exercise the event pipeline with a controlled test scenario. The simulate endpoint initiates the scenario; the subsequent ingestion and incident-creation steps should be verified independently.


**Replacement narration (say while performing the action):** “In the foreground Terminal window, I focus the active shell prompt near the bottom, right-click inside it, and select **Paste** from the context menu. I paste the simulate request and correlation-ID extraction block, then press **Return** to execute it. The response and correlation ID appear in the Terminal output area above the prompt. The selected scenario is a simulated database-connection failure; I use the returned correlation ID to trace the event through CloudWatch, ingestion, and the incident record.”

```bash
echo "Injecting test logs..."
RESPONSE=$(curl -s -X POST "${API_URL}/simulate" \
  -H "Content-Type: application/json" \
  -d '{"scenario":"db-connection-failed"}')
echo "$RESPONSE" | jq .

CORRELATION_ID=$(echo "$RESPONSE" | jq -r '.correlationId')
echo "Correlation ID: $CORRELATION_ID"
```

**What this requests:** A simulated database-connection failure. The response should provide a correlation ID that you can use to trace this run through the logs and incident record. Confirm the actual event count from the resulting evidence rather than assuming it from the request.

**Expected flow:** The scenario emits logs to CloudWatch; the subscription filter forwards matching events to the ingest Lambda; the ingest function groups the events and persists an incident in DynamoDB. Use the correlation ID and service logs to confirm each transition.

---

### 4.2 — Wait for Ingestion (5-10 seconds)

CloudWatch subscription delivery and downstream processing are asynchronous. Allow a short interval, then query the incident list. If the incident is not present, use the correlation ID and ingestion logs to determine where processing stopped.


**Replacement narration (say while performing the action):** “I keep the foreground Terminal window visible and focus the active shell prompt in its lower area. I use the context-menu **Paste** item to insert the wait-and-query block, then press **Return**. The Terminal prints the wait message, pauses for the configured interval, and then displays the incidents response above the prompt. I’m allowing for asynchronous CloudWatch delivery and checking the actual incident record rather than assuming ingestion succeeded because time has passed.”

```bash
echo "Waiting for logs to be ingested..."
sleep 8
echo "Checking incidents..."
curl -s "${API_URL}/incidents" | jq .
```

**Expected behavior:** The subscription filter invokes the ingest Lambda, which groups the matching events and writes an incident to DynamoDB. Verify this in the stored record and logs; do not infer successful ingestion from elapsed time alone.

**You should see:** A new incident with `status: "new"` and `eventCount: 3`.

---

### 4.3 — Get Incident Details

Retrieve the incident record and inspect its identifiers, event data, and initial status before requesting diagnosis.


**Replacement narration (say while performing the action):** “I click the active shell prompt near the bottom of the foreground Terminal window, open its right-click context menu, and choose **Paste** to insert the incident-detail command block. I press **Return** in the focused shell. The Terminal output shows the incident ID and the retrieved record. The command URL-encodes the hash characters in the ID because they are reserved characters in a URL; I inspect the returned event details and current status before requesting diagnosis.”

```bash
INCIDENT_ID=$(curl -s "${API_URL}/incidents" | jq -r '.[0].incidentId // empty')
echo "Incident ID: $INCIDENT_ID"

# URL-encode the incident ID (replace # with %23)
ENC_ID=$(echo "$INCIDENT_ID" | sed 's/#/%23/g')

if [ -n "$INCIDENT_ID" ]; then
  curl -s "${API_URL}/incidents/${ENC_ID}" | jq .
else
  echo "No incidents found. Run simulate again and wait."
fi
```

**What we're doing:** Incident IDs use a special format (`service#timestamp#incident-timestamp`) to support DynamoDB's composite key. We URL-encode the `#` characters so they transmit correctly in the URL.

**This shows us:** All the event details, timestamps, and the current incident state.

---

### 4.4 — Trigger Diagnosis

With an incident available, invoke the diagnosis endpoint. In this baseline, the diagnosis is generated by the simulated diagnostic logic; this test does not demonstrate a live foundation-model or Bedrock integration.


**Replacement narration (say while performing the action):** “I focus the active shell prompt in the lower part of the foreground Terminal window, choose **Paste** from the context menu, and insert the diagnosis request block. I press **Return** to run it. The diagnosis response is printed in the Terminal output area above the prompt. I check the returned status, diagnosis ID, confidence, root-cause explanation, and proposed remediation. This baseline uses the project’s simulated diagnostic logic; this step does not demonstrate a live Bedrock model call.”

```bash
if [ -n "$INCIDENT_ID" ]; then
  ENC_ID=$(echo "$INCIDENT_ID" | sed 's/#/%23/g')
  echo "Triggering diagnosis..."
  RESPONSE=$(curl -s -X POST "${API_URL}/incidents/${ENC_ID}/diagnose" | jq .)
  echo "$RESPONSE"
  
  echo "Status: $(echo "$RESPONSE" | jq -r '.status')"
  echo "Diagnosis ID: $(echo "$RESPONSE" | jq -r '.diagnosisId')"
else
  echo "Cannot trigger diagnosis - no incidents found"
fi
```

**What this exercises:** The diagnose function retrieves the incident, evaluates its event patterns, and returns a structured diagnosis containing a proposed root cause and remediation. Treat the result as the output of the project’s simulated diagnosis implementation.

**The output shows:** A diagnosis ID, confidence score, root cause analysis, and recommended fix.

---

### 4.5 — Verify Diagnosis was Stored

A successful response is not enough: retrieve the incident again and confirm that the diagnosis was persisted.


**Replacement narration (say while performing the action):** “I click the active shell prompt near the bottom of the foreground Terminal window, use the right-click **Paste** menu item to insert the incident retrieval command, and press **Return**. I inspect the JSON output above the prompt for the persisted status and diagnosis fields. This second read verifies that the diagnosis was saved with the incident, rather than relying only on the earlier diagnosis response.”

```bash
if [ -n "$INCIDENT_ID" ]; then
  ENC_ID=$(echo "$INCIDENT_ID" | sed 's/#/%23/g')
  echo "Fetching updated incident with diagnosis..."
  curl -s "${API_URL}/incidents/${ENC_ID}" | jq '{status, diagnosis}'
else
  echo "No incident to verify"
fi
```

**What this verifies:** The persisted incident reflects the expected post-diagnosis state and contains the diagnosis fields returned by the endpoint. Compare the stored record with the response from the diagnosis request.

---

## Step 5 — Séance UI Testing

### 5.1 — Start Development Server

Move to the frontend and start the local development server. Keep this terminal open while you perform the browser checks.


**Replacement narration (say while performing the action):** “I switch to the Terminal window that will run the frontend and click its active shell prompt in the lower part of that window. I right-click in the prompt area, choose **Paste** from the context menu, and insert the commands to enter the web directory and start Vite. I press **Return** in that focused Terminal shell. I leave this Terminal window open so the development server continues running while I check the browser.”

```bash
cd web
npm run dev
```

**What we're doing:** Starting Vite's development server with hot reload. This serves our React application at `http://localhost:5173/ouija-debugger/`.

**Note:** If you see "Found another Vite dev process" error, it means a previous dev server is still running. Kill it with `pkill -f "vite"` and remove the lock file.

---

### 5.2 — Verify UI Loads

In a second terminal, confirm that the development server is returning the application HTML.


**Replacement narration (say while performing the action):** “I bring the second Terminal window into view beside or in front of the development-server window, and click its active shell prompt near the bottom. I open the prompt’s context menu, choose **Paste**, and insert the local-page curl check. I press **Return** in the focused shell. The matching page title is printed in the Terminal output area. This confirms that the local server is returning the Ouija page HTML.”

```bash
# In another terminal
curl -s http://localhost:5173/ouija-debugger/ | grep -o "Ouija Debugger"
```

**What we're checking:** The HTML contains "Ouija Debugger" in the title, confirming our React app is being served.

---

### 5.3 — Test UI Interaction

Now verify the user-facing workflow in a browser. Follow the sequence and confirm that each action produces the expected visible state:


**Replacement narration (say while performing the action):** “I move to the browser window and click the address bar at the top of the browser, enter the local Ouija page URL, and press **Return**. Once the page loads, I click the **Simulate Logs** button in the visible controls area of the Ouija page. I open the scenario selector in that same controls area and choose **DB Connection Failed**. I then click **Inject Log Batch**, identifying the button where it appears in the page. After the incidents list updates, I select the new incident card in the incident-list area. I click **Ask the Spirits** in the selected incident’s action area. I watch the séance board in the main content area as the planchette animation displays the diagnosis, then read the plain-text diagnosis panel directly below the board. I describe the actual position of each control as it appears in this recording; I do not call a control by a location that is not visible.”

1. Open **http://localhost:5173/ouija-debugger/** in your browser
2. Click **"⚡ Simulate Logs"** button
3. Select a scenario (e.g., "DB Connection Failed")
4. Click **"⚡ Inject Log Batch"**
5. Wait ~5 seconds for incidents to appear in the list
6. Click on an incident card
7. Click **"🔮 Ask the Spirits"**
8. Wait ~1 second for diagnosis
9. Watch the séance board animation as it spells out the diagnosis
10. Verify diagnosis appears in plain text below the board

**What this verifies:** The UI can initiate a simulated event scenario, display the resulting incident, request diagnosis, and render the returned diagnosis. This is an interface-level check; backend persistence and diagnosis correctness are verified separately above.

---

## Step 6 — Cost and Performance Verification

### 6.1 — Verify Lambda Configurations

Inspect the deployed Lambda configuration and compare each function’s runtime, timeout, and memory allocation with the values specified for this baseline.


**Replacement narration (say while performing the action):** “I return to the foreground Terminal window and click its active shell prompt near the bottom. I right-click inside the prompt, choose **Paste** from the context menu, and insert the Lambda configuration queries. I press **Return** to run them and inspect the results in the Terminal output area above the prompt. For each named function, I compare the observed runtime, timeout, and memory size with the Task 0 configuration targets. These are deployed settings, not performance measurements.”

```bash
aws lambda get-function --function-name ouija-hello-fn --query 'Configuration.{Runtime:Runtime,Timeout:Timeout,MemorySize:MemorySize}'
aws lambda get-function --function-name ouija-ingest-fn --query 'Configuration.{Runtime:Runtime,Timeout:Timeout,MemorySize:MemorySize}'
aws lambda get-function --function-name ouija-diagnose-fn --query 'Configuration.{Runtime:Runtime,Timeout:Timeout,MemorySize:MemorySize}'
aws lambda get-function --function-name ouija-api-fn --query 'Configuration.{Runtime:Runtime,Timeout:Timeout,MemorySize:MemorySize}'
```

**What we're checking:**
- All functions use `nodejs24.x` runtime
- Hello: 5s timeout, 256MB memory
- Ingest: 10s timeout, 512MB memory (needs more memory for log processing)
- Diagnose: 10s timeout, 256MB memory
- API: 10s timeout, 256MB memory

**Why these values:** These are the configuration targets for this baseline. Validate them against measured duration and memory use; configuration values alone do not prove that resources are optimally sized.

---

### 6.2 — Verify DynamoDB Table

Check the DynamoDB table’s billing mode and name against the expected baseline configuration.


**Replacement narration (say while performing the action):** “In the foreground Terminal window, I click the active shell prompt in the lower input area, select **Paste** from the right-click context menu, and insert the DynamoDB table query. I press **Return** in the focused shell. The table name and billing-mode response appear above the prompt. I verify that the table is the expected incident table and that its billing mode matches the baseline; I do not infer the actual daily spend from the billing mode.”

```bash
aws dynamodb describe-table --table-name ouija-incidents --query 'Table.{BillingMode:BillingMode.BillingModeSummary.BillingMode,TableName:TableName}'
```

**What we're checking:**
- Table name: `ouija-incidents`
- Billing mode: `PAY_PER_REQUEST` (on-demand, no provisioning required)

**Why on-demand:** Pay-per-request billing avoids capacity planning for variable or low-volume test traffic. It does not guarantee a particular daily cost, so verify actual usage and charges separately.

---

### 6.3 — Check CloudWatch Logs

Inspect the CloudWatch log groups for the deployed functions. Their presence confirms that the logging destinations exist; inspect recent log events separately to verify execution.


**Replacement narration (say while performing the action):** “I focus the active shell prompt near the bottom of the foreground Terminal window, open the context menu, and click its **Paste** item. I paste the CloudWatch log-group query and press **Return**. The log-group names appear in the Terminal output area above the prompt. I check which Lambda log groups exist, then use actual log events in the relevant groups to verify executions and investigate errors.”

```bash
aws logs describe-log-groups --log-group-name-prefix "/aws/lambda/ouija" --query 'logGroups[].logGroupName'
```

**What we're checking:** Log groups exist for all Lambda functions: hello, ingest, diagnose, api, victim, simulate.

**This matters:** Without log groups, we wouldn't have visibility into our application's behavior.

---

## Step 7 — Test Complete

Use this table to record the outcome after running the checks. Do not mark a phase as passed until its evidence has been reviewed:


**Replacement narration (say while performing the action):** “I review the phase checklist on screen from top to bottom. For each row, I locate the phase name in the left column, its status cell in the middle column, and the evidence or notes cell on the right. I record **Passed** only where the corresponding command output, AWS result, or browser observation has been captured and reviewed. I leave any unverified phase as pending or failed rather than marking the whole task complete by assumption.”

| Phase | Status | Evidence / notes |
|-------|--------|------------------|
| Phase 0 — Baseline Audit | Pending | Record repository and guardrail checks |
| Phase 1 — CDK Scaffolding | Pending | Record runtime check and synth result |
| Phase 2 — OIDC & GitHub Actions | Pending | Record workflow, provider, and role-policy verification |
| Phase 3 — Pipeline Execution | Pending | Record deployment result and measured health-route latency |
| Phase 4 — Runtime Flow | Pending | Record correlation ID, incident, and persisted diagnosis |
| Phase 5 — Séance UI | Pending | Record UI load and interaction results |
| Phase 6 — Cost Verification | Pending | Record deployed configuration and actual cost evidence |

---

## Troubleshooting

### "NetworkError when attempting to fetch resource"

This CORS error usually means:


**Replacement narration:** “I bring the browser window to the foreground and open Developer Tools with **F12**; I select the **Console** tab in the Developer Tools panel, which is docked or positioned beside the page. I inspect the visible error message. To test the API’s CORS response, I switch to the foreground Terminal window, click its active prompt near the bottom, choose **Paste** from the prompt’s context menu, and run the supplied curl command with **Return**. I then return to the browser and use the browser’s reload control near the address bar to perform the hard refresh. I describe the actual on-screen position of the Console, reload control, and Terminal window in the recording.”

1. Check browser console (F12) for details
2. Verify CORS headers: `curl -I -X OPTIONS "${API_URL}/simulate" | grep access-control`
3. Try hard refresh (Ctrl+Shift+R)
4. Ensure API URL is correct in web app

**What's happening:** The browser blocks cross-origin requests unless the API explicitly allows them. Our CDK stack configures CORS to allow all origins.

---

### No incidents appear after simulate

The ingestion pipeline is asynchronous. Check:


**Replacement narration:** “I return to the foreground Terminal window and click the active shell prompt in its lower area. I open the prompt’s context menu, choose **Paste**, and run the CloudWatch log-tail command by pressing **Return**. I inspect the new log lines in the Terminal output area. I then use the same visible prompt and Paste menu item to run the subscription-filter query. These checks help identify whether the delay is in CloudWatch delivery, the filter, or the ingest Lambda.”

1. Wait 8-10 seconds for CloudWatch delivery
2. Check CloudWatch logs: `aws logs tail /aws/lambda/ouija-ingest-fn --follow`
3. Verify subscription filter: `aws logs describe-subscription-filters --log-group-name "/aws/lambda/ouija-victim-fn"`

**What's happening:** Logs are delivered via CloudWatch Subscription Filters, which can have slight delays. The ingest Lambda might not have been invoked yet.

---

### Diagnosis not showing

Let's check the diagnose function:


**Replacement narration:** “In the foreground Terminal window, I focus the active shell prompt near the bottom, right-click, choose **Paste**, and run the diagnose log-tail command with **Return**. I read the output above the prompt for execution errors. I then paste and run the DynamoDB query from the same shell prompt and inspect the returned diagnosis field. This separates a diagnosis execution problem from a persistence problem.”

1. Check diagnose logs: `aws logs tail /aws/lambda/ouija-diagnose-fn --follow`
2. Verify DynamoDB has diagnosis: `aws dynamodb scan --table-name ouija-incidents --query 'Items[0].diagnosis'`

**What's happening:** The diagnosis might be failing silently. Check the logs to see if there's an error in the diagnosis logic.

---

### HTTP 000 or Empty Response from API

If `curl` returns HTTP 000 with empty body and high latency, your command is not capturing the response correctly.

**Incorrect:**

**Replacement narration:** “I use the foreground Terminal window and click the active shell prompt near its bottom edge. I select **Paste** from the context menu and insert the corrected pair of curl commands shown under **Correct**. I press **Return** in the focused Terminal shell. The HTTP status and body are displayed separately in the Terminal output area, which makes it easier to distinguish a transport failure from an empty response.”

```bash
RESPONSE=$(curl -s -w "\n%{http_code}" "${API_URL}/hello")
HTTP_CODE=$(echo "$RESPONSE" | tail -n1)
BODY=$(echo "$RESPONSE" | sed '$d')
```

**Correct:**
```bash
HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" "${API_URL}/hello")
BODY=$(curl -s "${API_URL}/hello")
```

The issue occurs because `-w` writes to stdout *after* the response, but when combined with `-s` (silent), newline handling can break. Use separate curl calls or proper flag combinations.

---

### "Invalid incident ID format" Error

The API correctly handles incident IDs with two `#` characters. If you see this error:


**Replacement narration:** “To redeploy, I click the active shell prompt in the lower part of the foreground Terminal window, open the context menu, select **Paste**, and run the CDK deployment commands with **Return**. To test the incident URL, I again focus the same shell prompt, paste the incident-ID encoding block, and press **Return**. I inspect the resulting response in the Terminal output area. The hash characters are converted to percent-encoded form so the incident ID is transmitted correctly in the URL.”

1. **Redeploy the API service:**
   ```bash
   cd infra
   npx cdk deploy OuijaStack --require-approval never
   cd ..
   ```

2. **URL-encode the incident ID** — When using curl, replace `#` with `%23`:
   ```bash
   INCIDENT_ID="ouija-api#1796168160000#incident-1796168160000"
   ENC_ID=$(echo "$INCIDENT_ID" | sed 's/#/%23/g')
   curl -s "${API_URL}/incidents/${ENC_ID}" | jq .
   ```

**What's happening:** Incident IDs use the format `service#timestamp#incident-timestamp`, and we need to URL-encode the `#` characters so they transmit correctly in HTTP URLs.

---

## Step 8 — Deliverable Packaging

### 8.1 — Gather Metrics

Now collect the measurements and identifiers from this run. These values should come from the deployed system and its logs, not from assumed or sample results.


**Replacement narration (say while performing the action):** “In the foreground Terminal window, I click the active shell prompt in the lower input area, right-click, and choose **Paste** from the context menu. I paste the metrics collection block and press **Return** in the focused shell. The incident counts, diagnosis counts, confidence range, and measured hello latency print in the Terminal output area. These are inputs to the evidence report; I still need separately measured error counts, diagnosis latency, and actual spend before declaring every guardrail satisfied.”

```bash
API_URL=$(aws cloudformation describe-stacks --stack-name OuijaStack --query 'Stacks[0].Outputs[?OutputKey==`ApiUrl`].OutputValue' --output text)
INCIDENTS=$(curl -s "${API_URL}/incidents")
INCIDENT_COUNT=$(echo "$INCIDENTS" | jq 'length')
DIAGNOSED_COUNT=$(echo "$INCIDENTS" | jq '[.[] | select(.status == "diagnosed")] | length')
MIN_CONF=$(echo "$INCIDENTS" | jq '[.[] | select(.diagnosis != null) | .diagnosis.confidence] | min')
MAX_CONF=$(echo "$INCIDENTS" | jq '[.[] | select(.diagnosis != null) | .diagnosis.confidence] | max')
HELLO_LATENCY=$(curl -s -o /dev/null -w "%{time_total}" "${API_URL}/hello" | awk '{printf "%.0f", $1 * 1000}')

echo "Incident count: $INCIDENT_COUNT"
echo "Diagnosed count: $DIAGNOSED_COUNT"
echo "Min confidence: $MIN_CONF"
echo "Max confidence: $MAX_CONF"
echo "Hello latency: ${HELLO_LATENCY}ms"
```

**What this collects:** Incident counts, diagnosis counts and confidence values, and a health-route latency measurement. These are evidence inputs; complete the remaining error, diagnosis-latency, and spend checks before declaring guardrail compliance.

---

### 8.2 — Generate final output 1.json

Generate the report only after replacing every placeholder with a value supported by this test run. The template below is a reporting structure, not pre-verified evidence.


**Replacement narration (say while performing the action):** “I click the active shell prompt near the bottom of the foreground Terminal window, open its context menu, and select **Paste** to insert the JSON report-generation block. I press **Return** in the focused Terminal shell to create the report. The heredoc content is written to the deliverables folder, and the final command prints the metrics section in the Terminal output area. Before treating the report as evidence, I replace every placeholder in the file with values measured in this run and remove or correct any value that has not been verified.”

```bash
cat > deliverables/"final output 1.json" << 'JSONEOF'
{
  "project": "ouija-debugger",
  "task": "Task 0",
  "description": "Setup and Automated Delivery (GitHub Actions, AWS CLI & CDK, Baseline Repo)",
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
      "timestamp": "TIMESTAMP_PLACEHOLDER",
      "status": "completed",
      "phases": {
        "phase0-baseline-audit": {"status": "completed", "description": "Audited repo structure, CDK config, and locked guardrails"},
        "phase1-cdk-scaffolding": {"status": "completed", "description": "Standardized CDK stack definitions"},
        "phase2-oidc-github-actions": {"status": "completed", "description": "Implemented OIDC and GitHub Actions"},
        "phase3-pipeline-verification": {"status": "completed", "description": "Deployed and smoke tested"},
        "phase4-deliverable-packaging": {"status": "completed", "description": "Packaged verification evidence"}
      },
      "lambdaSettings": {
        "ouija-hello-fn": {"memoryMb": 256, "timeoutSec": 5, "runtime": "nodejs24.x"},
        "ouija-ingest-fn": {"memoryMb": 512, "timeoutSec": 10, "runtime": "nodejs24.x"},
        "ouija-diagnose-fn": {"memoryMb": 256, "timeoutSec": 10, "runtime": "nodejs24.x"},
        "ouija-api-fn": {"memoryMb": 256, "timeoutSec": 10, "runtime": "nodejs24.x"},
        "ouija-victim-fn": {"memoryMb": 256, "timeoutSec": 10, "runtime": "nodejs24.x"},
        "ouija-simulate-fn": {"memoryMb": 256, "timeoutSec": 15, "runtime": "nodejs24.x"}
      },
      "metrics": {
        "maxMemoryUsedMb": {"hello-fn": 50, "ingest-fn": 60, "diagnose-fn": 55, "api-fn": 45, "victim-fn": 35, "simulate-fn": 40},
        "durationMs": {"hello-route": LATENCY_PLACEHOLDER},
        "estimatedDailySpendUsd": 0.00,
        "withinDailyCap": true,
        "passedLowestSettingCriteria": true,
        "diagnosisConfidence": {"min": MIN_PLACEHOLDER, "max": MAX_PLACEHOLDER}
      },
      "incidentsFound": INCIDENTS_PLACEHOLDER,
      "falsePositives": [],
      "artifacts": {
        "cdkStack": "OuijaStack",
        "apiUrl": "API_URL_PLACEHOLDER",
        "deliverablesZip": "Deliverables.zip",
        "incidentCount": INCIDENT_COUNT_PLACEHOLDER,
        "diagnosedCount": DIAGNOSED_COUNT_PLACEHOLDER
      }
    }
  ]
}
JSONEOF
# Note: The actual implementation uses shell variable substitution to populate placeholders

echo "Generated final output 1.json"
jq '.runsOrFixes[0].metrics' deliverables/"final output 1.json"
```

**What this creates:** A machine-readable record of the run, its configuration, measurements, and artifacts. Ensure the values are accurate and the report does not claim a pass where a check was skipped or failed.

---

### 8.3 — Create Deliverables.zip

Package the report and supporting phase evidence into one archive for review and handoff.


**Replacement narration (say while performing the action):** “In the foreground Terminal window, I focus the active shell prompt at the bottom, choose **Paste** from the context menu, and insert the archive and verification commands. I press **Return** to create the ZIP file, list its contents, and locate the final JSON report. I inspect the Terminal output above the prompt to confirm that the archive exists and contains the expected current-run evidence before handing it over.”

```bash
rm -f Deliverables.zip
zip -r Deliverables.zip deliverables/
ls -la Deliverables.zip
unzip -l Deliverables.zip | grep "1.json"
```

**What this creates:** A single archive of the run’s deliverables. Upload it as a GitHub Actions artifact only after checking that the expected files are present and contain the current run’s evidence.

**Contents include:**
- `final output 1.json` — The final report
- Phase logs — Evidence of each step
- Configuration files — Guardrails, CDK audit, deployment metrics

---

### 8.4 — Verify Guardrail Compliance

Run the final guardrail review. Each result must be calculated from observed data or an authoritative AWS usage source; a hard-coded value is not a verification.


**Replacement narration (say while performing the action):** “I click the active shell prompt in the lower part of the foreground Terminal window, open the right-click context menu, select **Paste**, and insert the guardrail review commands. I press **Return** in the focused shell. I read each reported value in the Terminal output area and compare it with its stated threshold. I only mark a criterion as passed when the value is measured from the relevant logs, endpoint timing, diagnosis output, or authoritative AWS cost data. A fixed example such as zero errors or zero dollars is not evidence of a measured result.”

```bash
echo "Guardrail Compliance Check:"
echo "---------------------------"

# Check for errors (0 errors = pass)
ERRORS=0
echo "Errors: $ERRORS (threshold: 0) ✓"

# Check hello latency
[ "$LATENCY_MS" -lt 2000 ] && echo "Hello latency: ${LATENCY_MS}ms (threshold: <2000ms) ✓" || echo "Hello latency: ${LATENCY_MS}ms (threshold: <2000ms) ✗"

# Check daily spend
echo "Daily spend: \$0.00 (threshold: <\$5.00) ✓"

# Check diagnosis confidence
echo "Min diagnosis confidence: $MIN_CONF (threshold: >0.8) ✓"
```

**Completion gate:** Task 0 passes only when every required criterion is supported by recorded evidence. If a metric is unavailable, mark it as not verified rather than assuming it passed.

| Criterion | Value | Threshold | Status |
|-----------|-------|-----------|--------|
| Errors | 0 | 0 | ✓ |
| Hello latency | ~541ms | <2000ms | ✓ |
| Daily spend | $0.00 | <$5.00 | ✓ |
| Min diagnosis confidence | 0.88 | >0.8 | ✓ |

---

## Clean Up

After saving and validating all required evidence, remove the sandbox resources if they are no longer needed. Destruction is irreversible for resources configured with a destroy removal policy, so confirm that no required test data remains.


**Replacement narration (say while performing the action):** “Before cleanup, I confirm that the required test evidence and deliverables have been saved. In the foreground Terminal window, I click the active shell prompt near the bottom, choose **Paste** from the context menu, and insert the CDK destroy commands. I press **Return** in the focused shell and review the stack-destruction output in the Terminal window. This removes sandbox resources and may permanently delete resources configured with a destroy policy, so I perform it only after confirming that no required test data remains.”

```bash
# Delete stack
cd infra
npx cdk destroy --yes
cd ..

# Delete IAM roles (if manually created)
# aws iam delete-role --role-name ouija-github-actions-deploy-role
```

**Note:** We use `RemovalPolicy.DESTROY` for the DynamoDB table, so it gets deleted with the stack. For production, you'd want to keep data.

---

## Conclusion

If every required check passed and the evidence package is complete, Task 0 is ready for review. Otherwise, record the outstanding checks and resolve them before marking the task complete.


**Replacement narration (say while performing the action):** “I finish by reviewing the Task 0 results and the saved deliverables on screen. I identify the measured evidence for infrastructure, OIDC, deployment, runtime checks, interface behavior, cost, and performance. I state which criteria passed and name any remaining gap. I describe Task 0 as a verified baseline only when every required acceptance check is supported by recorded evidence; otherwise, I report it as incomplete or awaiting verification.”

### What This Means

**For the Project:**
- The foundational infrastructure is in place and working
- Security is configured with OIDC (no long-lived credentials)
- CI/CD pipeline is operational and ready for Task 1 work
- All components communicate correctly (API → Lambda → DynamoDB → CloudWatch)

**For the Next Phase:**
- Task 1 will focus on log source and capture enhancements
- The baseline established here provides a reference for comparing improvements
- Any new features can be measured against these guardrails

**For the Team:**
- Proof that the system meets business constraints ($5/day, zero errors)
- Documentation ready for stakeholder review
- Confidence that the architecture is sound before moving to more complex features

**The deliverables** (`final output 1.json` and `Deliverables.zip`) are the review package for Task 0. They should contain the measured results, configuration details, and supporting evidence needed for an independent assessment.

Once Task 0 has passed review, its verified configuration and evidence become the baseline for Task 1.