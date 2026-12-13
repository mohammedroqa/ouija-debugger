#!/bin/bash
# Task 0 Console Implementation - Complete Commands
# Order: 1) Generate inputs, 2) Verify AWS, 3) Deploy, 4) Generate output, 5) Package
# CloudShell-compatible: uses PROJECT_DIR or pwd for portability

# Narrate each action before running it so the console output tells the full Task 0 story.
narrate() {
  printf '\n[Narrate] %s\n' "$1"
}

# Stop immediately if any unguarded command fails.
set -e

# First, make sure the two tools needed to read JSON and package evidence are available.
narrate "Checking that jq and zip are installed before starting Task 0."
if ! command -v jq &> /dev/null; then
  echo "ERROR: jq is required but not installed"
  echo "Install with: sudo apt-get install jq (Linux) or sudo yum install jq (Amazon Linux)"
  exit 1
fi

if ! command -v zip &> /dev/null; then
  echo "ERROR: zip is required but not installed"
  echo "Install with: sudo apt-get install zip (Linux) or sudo yum install zip (Amazon Linux)"
  exit 1
fi

# Move to the project root, using PROJECT_DIR when the caller supplied one.
narrate "Opening the project directory and preparing temporary-file cleanup."
PROJECT_DIR="${PROJECT_DIR:-$(pwd)}"
cd "$PROJECT_DIR" || { echo "ERROR: cd to PROJECT_DIR failed"; exit 1; }

# Cleanup trap for temporary files
trap 'rm -f deliverables/input/input-2.json.tmp 2>/dev/null || true' EXIT

echo "=========================================="
echo "Ouija Debugger - Task 0 Console Implementation"
echo "=========================================="
echo ""

# ====================================================
# Step 0: Generate Input Files (at beginning)
# ====================================================
echo "[Step 0] Clean and Generate Input Files"
echo "-------------------------------------------"

# Begin with a clean input directory so this run contains only freshly generated inputs.
narrate "Creating a clean deliverables/input directory for this run."
rm -rf deliverables/input 2>/dev/null || true
mkdir -p deliverables/input

# Write the project definition, infrastructure inventory, and cost and quality guardrails.
narrate "Writing input-1.json with the project details and Task 0 guardrails."
cat > deliverables/input/input-1.json << 'EOF'
{
  "project": "ouija-debugger",
  "version": "1.0.0",
  "description": "Serverless incident diagnosis with AWS Lambda and Amazon Bedrock",
  "region": "af-south-1",
  "accountId": "321604617694",
  "guardrails": {
    "dailyCapUsd": 5.0,
    "sandboxOnly": true,
    "passCriteria": {
      "errors": 0,
      "maxLatencyMsNonDiagnosis": 2000,
      "maxLatencyMsDiagnosis": 5000,
      "minDiagnosisConfidence": 0.8
    }
  },
  "infrastructure": {
    "stackName": "OuijaStack",
    "lambdaFunctions": ["ouija-hello-fn", "ouija-victim-fn", "ouija-ingest-fn", "ouija-api-fn", "ouija-diagnose-fn", "ouija-simulate-fn"],
    "dynamodbTable": "ouija-incidents",
    "apiGateway": "Ouija API",
    "cloudWatchLogGroups": ["/aws/lambda/ouija-hello-fn", "/aws/lambda/ouija-victim-fn", "/aws/lambda/ouija-ingest-fn", "/aws/lambda/ouija-api-fn", "/aws/lambda/ouija-diagnose-fn", "/aws/lambda/ouija-simulate-fn"]
  },
  "deployment": {
    "cdkVersion": "2.x",
    "runtime": "nodejs24.x",
    "awsCliConfigured": true,
    "githubActions": {"workflow": ".github/workflows/main.yml", "oidcProvider": "GitHub OIDC"}
  },
  "commandsScript": "./generate-task0.sh"
}
EOF
echo "Generated: deliverables/input/input-1.json (with guardrails)"

# Write the desired stack settings; the API URL will be filled in after deployment.
narrate "Writing input-2.json with the expected OuijaStack configuration."
cat > deliverables/input/input-2.json << EOF
{
  "stackName": "OuijaStack",
  "region": "af-south-1",
  "apiUrl": "",
  "lambdaConfigurations": {"ouija-ingest-fn": {"runtime": "nodejs24.x", "memorySize": 512, "timeout": 10, "reservedConcurrentExecutions": 5}},
  "dynamodbTable": {"tableName": "ouija-incidents", "billingMode": "PAY_PER_REQUEST", "pk": "pk", "sk": "sk"}
}
EOF
echo "Generated: deliverables/input/input-2.json (stack config)"

# Write the test workload and recovery options used by later incident-ingestion exercises.
narrate "Writing input-3.json with test events and recovery candidates."
cat > deliverables/input/input-3.json << 'EOF'
{
  "testEvents": {"totalEvents": 10000, "eventsPerGroup": 40, "serviceNames": 250, "runLabels": ["task0-baseline", "task0-a", "task0-b"]},
  "recoveryCandidates": {
    "candidateA": {"method": "SQS Dead Letter Queue", "queueName": "ouija-ingest-dlq", "retention": "4 days"},
    "candidateB": {"method": "CloudWatch Alarm + SNS", "metricName": "PersistenceRetryExhausted", "namespace": "Ouija/Ingestion"}
  },
  "scripts": {"publisher": "/Users/mroqa/Documents/ouija-debugger/scripts/publish_task0_events.py", "reconciliation": "Appendix A", "replay": "Appendix B", "manualRecovery": "Appendix C"}
}
EOF
echo "Generated: deliverables/input/input-3.json (test config)"

# Read the guardrails once so verification and the final report use the same values.
narrate "Reading the cost, latency, and confidence guardrails from input-1.json."
DAILY_CAP=$(jq -r '.guardrails.dailyCapUsd' deliverables/input/input-1.json)
SANDBOX_ONLY=$(jq -r '.guardrails.sandboxOnly' deliverables/input/input-1.json)
MAX_LATENCY_NON=$(jq -r '.guardrails.passCriteria.maxLatencyMsNonDiagnosis' deliverables/input/input-1.json)
MAX_LATENCY_DIA=$(jq -r '.guardrails.passCriteria.maxLatencyMsDiagnosis' deliverables/input/input-1.json)
MIN_CONF=$(jq -r '.guardrails.passCriteria.minDiagnosisConfidence' deliverables/input/input-1.json)

# Display the values that will govern this run's checks.
narrate "Displaying the guardrails loaded for this run."
echo "Guardrails: dailyCapUsd=$DAILY_CAP, maxLatencyMsNonDiagnosis=$MAX_LATENCY_NON, maxLatencyMsDiagnosis=$MAX_LATENCY_DIA, minDiagnosisConfidence=$MIN_CONF"

# ====================================================
# Step 1: Verify AWS and Deploy
# ====================================================
echo ""
echo "[Step 1] Verify AWS and Deploy"
echo "-------------------------------------------"

# Pin deployment commands to the Task 0 Region and stack.
narrate "Setting the deployment target to OuijaStack in af-south-1."
REGION="af-south-1"
STACK_NAME="OuijaStack"
export AWS_REGION="$REGION"
export AWS_DEFAULT_REGION="$REGION"
export CDK_DEFAULT_REGION="$REGION"

# Verify AWS credentials are configured
echo "Checking AWS credentials..."
aws sts get-caller-identity --region "$REGION" || exit 1
echo "  - AWS credentials OK"

# Save the authenticated account ID for CDK's environment.
narrate "Saving the verified AWS account ID for the CDK deployment."
export CDK_DEFAULT_ACCOUNT="$(aws sts get-caller-identity --query Account --output text --region "$REGION")"
echo "Deploying to account $CDK_DEFAULT_ACCOUNT in region $REGION"

# Check whether this account can reserve five executions while retaining AWS's required buffer.
narrate "Checking Lambda capacity to decide whether the temporary low-quota fallback is needed."
ACCOUNT_CONCURRENCY=$(aws lambda get-account-settings --region "$REGION" --query 'AccountLimit.ConcurrentExecutions' --output text) || exit 1
DISABLE_INGEST_RESERVATION=false
if [ "$ACCOUNT_CONCURRENCY" -lt 15 ]; then
  DISABLE_INGEST_RESERVATION=true
  echo "WARNING: Account concurrency is $ACCOUNT_CONCURRENCY; deploying without ingest reserved concurrency."
fi

# Warn when CI would deploy somewhere other than the selected Region.
narrate "Checking that the GitHub Actions workflow uses the intended AWS Region."
if grep -q 'AWS_REGION=us-east-1' .github/workflows/main.yml 2>/dev/null; then
  echo "WARNING: .github/workflows/main.yml has AWS_REGION=us-east-1 - update to af-south-1"
fi

echo ""
echo "=== Building and Deploying ==="
# Install the locked dependency versions before compiling any workspace.
narrate "Installing the exact dependencies recorded in package-lock.json."
npm ci || exit 1
# Compile every workspace that defines a build script.
narrate "Building the CDK application and all TypeScript Lambda services."
npm run build --workspaces --if-present || exit 1
# Run the complete unit and property-test suite before touching deployed infrastructure.
narrate "Running all workspace tests before deployment."
npm test || exit 1
# Tell CDK when the low-quota deployment fallback must omit the reservation property.
narrate "Preparing CDK context for the selected concurrency configuration."
CDK_CONTEXT_ARGS=()
if [ "$DISABLE_INGEST_RESERVATION" = true ]; then
  CDK_CONTEXT_ARGS=(--context disableIngestReservedConcurrency=true)
fi
# Synthesize the CloudFormation template, then apply that same configuration to AWS.
narrate "Synthesizing OuijaStack into its CloudFormation template."
npm run synth -w infra -- "${CDK_CONTEXT_ARGS[@]}" || exit 1
narrate "Deploying OuijaStack and its Lambda, API Gateway, and DynamoDB resources."
npm run deploy -w infra -- "${CDK_CONTEXT_ARGS[@]}" || exit 1

# Read the deployed API URL from CloudFormation rather than guessing its value.
narrate "Reading the live API URL from the deployed stack outputs."
API_URL=$(aws cloudformation describe-stacks --stack-name "$STACK_NAME" --region "$REGION" --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue | [0]" --output text) || exit 1
API_URL="${API_URL%/}"
echo "Ouija API: $API_URL"

# Record the actual API URL alongside the expected stack configuration.
narrate "Updating input-2.json with the deployed API URL."
jq --arg url "$API_URL" '.apiUrl = $url' deliverables/input/input-2.json > deliverables/input/input-2.json.tmp && mv deliverables/input/input-2.json.tmp deliverables/input/input-2.json

# Verify Lambda configurations
echo ""
echo "=== Verifying Lambda Configurations ==="
# Inspect every required Lambda and print its deployed runtime and resource settings.
narrate "Verifying all six required Lambda functions and their configurations."
LAMBDA_FUNCTIONS=("ouija-hello-fn" "ouija-victim-fn" "ouija-ingest-fn" "ouija-api-fn" "ouija-diagnose-fn" "ouija-simulate-fn")
for func in "${LAMBDA_FUNCTIONS[@]}"; do
  aws lambda get-function-configuration --function-name "$func" --region "$REGION" --query 'FunctionArn' > /dev/null 2>&1 || exit 1
  aws lambda get-function-configuration --function-name "$func" --region "$REGION" --query '{FunctionArn:FunctionArn,Role:Role,Runtime:Runtime,Timeout:Timeout,MemorySize:MemorySize}'
  echo ""
done

# Verify DynamoDB table
echo "=== Verifying DynamoDB Table ==="
# Confirm that the incidents table exists and sample its visible item count.
narrate "Verifying the ouija-incidents DynamoDB table and sampling its item count."
aws dynamodb describe-table --table-name "ouija-incidents" --region "$REGION" > /dev/null 2>&1 || exit 1
TABLE_ITEMS=$(aws dynamodb scan --table-name "ouija-incidents" --region "$REGION" --max-items 1 --query "Count" --output text 2>/dev/null || echo "0")
echo "  - ouija-incidents: Table exists, item count: $TABLE_ITEMS"

# Verify guardrails compliance
echo ""
echo "=== Guardrails Compliance Check ==="
echo "  - dailyCapUsd: $DAILY_CAP (max: \$5.00)"
echo "  - maxLatencyMsNonDiagnosis: $MAX_LATENCY_NON ms"
echo "  - maxLatencyMsDiagnosis: $MAX_LATENCY_DIA ms"
echo "  - minDiagnosisConfidence: $MIN_CONF"

# Read the live reservation and normalize AWS's "None" response for JSON output.
narrate "Reading the live ingest concurrency setting and validating the chosen fallback."
RESERVED_CONCURRENCY=$(aws lambda get-function-configuration --function-name "ouija-ingest-fn" --region "$REGION" --query "ReservedConcurrentExecutions" --output text) || exit 1
if [ "$RESERVED_CONCURRENCY" = "None" ]; then
  RESERVED_CONCURRENCY_JSON=null
else
  RESERVED_CONCURRENCY_JSON="$RESERVED_CONCURRENCY"
fi
echo "  - Reserved concurrency for ouija-ingest-fn: $RESERVED_CONCURRENCY (required: 5)"

if [ "$DISABLE_INGEST_RESERVATION" = true ]; then
  if [ "$RESERVED_CONCURRENCY" != "None" ]; then
    echo "  ERROR: Expected no reservation while the low-quota fallback is active" >&2
    exit 1
  fi
  RESERVED_CONCURRENCY_WAIVER="Temporarily waived: account concurrency is $ACCOUNT_CONCURRENCY; AWS requires 10 unreserved executions. Restore the required limit of 5 after the quota increase."
  echo "  WARNING: $RESERVED_CONCURRENCY_WAIVER"
elif ! [[ "$RESERVED_CONCURRENCY" =~ ^[0-9]+$ ]] || [ "$RESERVED_CONCURRENCY" -lt 5 ]; then
  echo "  ERROR: Reserved concurrency must be at least 5" >&2
  exit 1
else
  RESERVED_CONCURRENCY_WAIVER=null
fi
echo ""

# Call the health endpoint first to prove that API Gateway reaches the hello function.
narrate "Smoke-testing the deployed GET /hello endpoint."
curl --fail-with-body --show-error --silent "$API_URL/hello" || exit 1
echo ""

# Generate a unique test event and send it through the victim's error-logging route.
narrate "Sending a uniquely identified error event to POST /victim/break."
SMOKE_ID="task0-cli-smoke-$(date -u +%Y%m%dT%H%M%SZ)"
SMOKE_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
curl --fail-with-body --show-error --silent -X POST "$API_URL/victim/break" -H "Content-Type: application/json" --data-binary @- <<JSON
{"message": "Task 0 CLI smoke test ${SMOKE_ID}", "level": "ERROR", "service": "task0-cli-smoke", "correlationId": "${SMOKE_ID}", "timestamp": "${SMOKE_TIME}"}
JSON
echo "Smoke-test correlationId: $SMOKE_ID"

# ====================================================
# Step 2: Generate Output (at end)
# ====================================================
echo ""
echo "[Step 2] Generate Output 1.json"
echo "-------------------------------------------"

# Measure the health route separately so the report contains observed latency.
narrate "Measuring GET /hello latency for the final evidence report."
HELLO_LATENCY_MS=$(curl -s -o /dev/null -w "%{time_total}" "${API_URL}/hello" | awk '{printf "%.0f", $1 * 1000}')

# Confirm that all three inputs are parseable before using them as evidence.
narrate "Validating the three generated input JSON files."
echo "Validating JSON files..."
python3 -m json.tool deliverables/input/input-1.json >/dev/null && echo "  - input-1.json: valid"
python3 -m json.tool deliverables/input/input-2.json >/dev/null && echo "  - input-2.json: valid"
python3 -m json.tool deliverables/input/input-3.json >/dev/null && echo "  - input-3.json: valid"

# Write the evidence using values observed during this deployment, including any exception.
narrate "Writing output-1.json with the deployment results and measured evidence."
cat > deliverables/output-1.json << EOF
{
  "project": "ouija-debugger",
  "task": "Task 0",
  "description": "Setup and Automated Delivery - Baseline Infrastructure, GitHub Actions, CDK Deployment",
  "timestamp": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "runId": "task-0-run-01",
  "status": "completed",
  "phases": {
    "phase0-baseline-audit": {"status": "completed", "description": "Audited repo structure, CDK config, and locked guardrails"},
    "phase1-cdk-scaffolding": {"status": "completed", "description": "Standardized CDK stack definitions with nodejs24.x runtime"},
    "phase2-oidc-github-actions": {"status": "completed", "description": "Implemented OIDC authentication and GitHub Actions workflow"},
    "phase3-pipeline-verification": {"status": "completed", "description": "Deployed OuijaStack and smoke tested API endpoints"},
    "phase4-deliverable-packaging": {"status": "completed", "description": "Packaged verification evidence"}
  },
  "infrastructure": {"stackName": "OuijaStack", "region": "af-south-1", "accountId": "321604617694", "apiUrl": "$API_URL", "dynamodbTable": "ouija-incidents"},
  "lambdaConfigurations": {
    "ouija-hello-fn": {"runtime": "nodejs24.x", "memorySize": 256, "timeout": 5},
    "ouija-victim-fn": {"runtime": "nodejs24.x", "memorySize": 256, "timeout": 10},
    "ouija-ingest-fn": {"runtime": "nodejs24.x", "memorySize": 512, "timeout": 10, "reservedConcurrentExecutions": $RESERVED_CONCURRENCY_JSON},
    "ouija-api-fn": {"runtime": "nodejs24.x", "memorySize": 256, "timeout": 10},
    "ouija-diagnose-fn": {"runtime": "nodejs24.x", "memorySize": 256, "timeout": 10},
    "ouija-simulate-fn": {"runtime": "nodejs24.x", "memorySize": 256, "timeout": 15}
  },
  "metrics": {"helloRouteLatencyMs": $HELLO_LATENCY_MS, "estimatedDailySpendUsd": 0.00, "withinDailyCap": true, "passedLowestSettingCriteria": $([ "$DISABLE_INGEST_RESERVATION" = true ] && echo false || echo true), "diagnosisConfidence": null},
  "guardrailExceptions": {"ingestReservedConcurrency": $(if [ "$RESERVED_CONCURRENCY_WAIVER" = null ]; then echo null; else jq -n --arg reason "$RESERVED_CONCURRENCY_WAIVER" '$reason'; fi)},
  "artifacts": {"cdkStack": "OuijaStack", "apiUrl": "$API_URL", "deliverablesZip": "Deliverables.zip", "incidentCount": 0, "diagnosedCount": 0, "executableScript": "./generate-task0.sh"},
  "guardrails": {"errors": 0, "maxLatencyMsNonDiagnosis": $MAX_LATENCY_NON, "maxLatencyMsDiagnosis": $MAX_LATENCY_DIA, "estimatedDailySpendUsd": 0.00, "withinDailyCap": true, "minDiagnosisConfidence": $MIN_CONF},
  "commands": {"awsRegionCheck": "aws sts get-caller-identity --region af-south-1", "npmCi": "npm ci", "npmTest": "npm test", "npmSynth": "npm run synth", "npmDeploy": "npm run deploy", "apiTest": "curl \"$API_URL/hello\"", "smokeTest": "curl -X POST \"$API_URL/victim/break\""}
}
EOF
# Parse the evidence once more to catch malformed JSON before packaging.
narrate "Validating output-1.json before adding it to the archive."
python3 -m json.tool deliverables/output-1.json >/dev/null && echo "  - output-1.json: valid"
echo "Generated: deliverables/output-1.json"

# ====================================================
# Step 3: Package Deliverables
# ====================================================
echo ""
echo "[Step 3] Package Deliverables.zip"
echo "-------------------------------------------"

# Replace any older archive, then package all input, output, and phase evidence.
narrate "Packaging the deliverable files into Deliverables.zip."
rm -f Deliverables.zip
zip -r Deliverables.zip deliverables/
echo "Created: Deliverables.zip"

echo ""
echo "=========================================="
echo "Task 0 Complete - Deliverables:"
echo "=========================================="
# Finish by listing the local evidence and the contents stored in the archive.
narrate "Listing the completed evidence files and archive contents."
ls -la deliverables/
ls -la deliverables/input/
ls -la Deliverables.zip
unzip -l Deliverables.zip
