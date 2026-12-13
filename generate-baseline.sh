#!/usr/bin/env bash
# Ouija Debugger - Task 0 environment preparation, deployment, and smoke test.
# The four investigation phases are performed by following the implementation guide.
# Final evidence generation and Deliverables.zip packaging belong to generate-deliverables.sh.

set -Eeuo pipefail

narrate() {
  printf '\n[Narration] %s\n' "$1"
}

fail() {
  printf '\nERROR: %s\n' "$1" >&2
  exit 1
}

on_error() {
  local exit_code=$?
  printf '\nERROR: command failed at line %s (exit %s). Review the message above before continuing.\n' "${BASH_LINENO[0]:-unknown}" "$exit_code" >&2
  exit "$exit_code"
}
trap on_error ERR

narrate "I start the Task 0 setup script. This first script prepares and deploys the Ouija environment, then performs two smoke requests. It does not run the four investigation phases, generate the final results report, or create Deliverables.zip. Those activities are handled separately in the implementation guide and by generate-deliverables.sh."

PROJECT_DIR="${PROJECT_DIR:-$(pwd)}"
REGION="${REGION:-af-south-1}"
STACK_NAME="${STACK_NAME:-OuijaStack}"

narrate "I move into the local Ouija repository using PROJECT_DIR, or the current directory when no override is supplied. I confirm that I am at the repository root before running build or deployment commands."
cd "$PROJECT_DIR" || fail "Could not enter PROJECT_DIR: $PROJECT_DIR"
[[ -f package.json ]] || fail "package.json was not found. Run this script from the Ouija repository root or set PROJECT_DIR."
[[ -f package-lock.json ]] || fail "package-lock.json was not found at the repository root; npm ci cannot run safely."

narrate "I check the tools required for this setup stage in the current terminal: AWS CLI for account and resource operations, Node.js and npm for the project build, and curl for the API smoke tests."
for command_name in aws node npm curl python3; do
  command -v "$command_name" >/dev/null 2>&1 || fail "Required command is missing: $command_name"
done
printf 'Node: %s\n' "$(node --version)"
printf 'npm:  %s\n' "$(npm --version)"
printf 'AWS CLI: %s\n' "$(aws --version 2>&1)"

narrate "I set the target stack and Region in this shell and export the Region variables used by AWS CLI and CDK. The default is af-south-1, but REGION can override it when the deployed resources are in another verified Region."
export AWS_REGION="$REGION"
export AWS_DEFAULT_REGION="$REGION"
export CDK_DEFAULT_REGION="$REGION"

narrate "I ask AWS STS to identify the credentials active in this terminal. I use the returned account ID for CDK so deployment targets the authenticated account rather than a hard-coded account number."
CALLER_IDENTITY="$(aws sts get-caller-identity --region "$REGION" --output json)"
ACCOUNT_ID="$(printf '%s' "$CALLER_IDENTITY" | python3 -c 'import json,sys; print(json.load(sys.stdin)["Account"])')"
export CDK_DEFAULT_ACCOUNT="$ACCOUNT_ID"
printf 'Authenticated AWS account: %s\nRegion: %s\nStack: %s\n' "$ACCOUNT_ID" "$REGION" "$STACK_NAME"

narrate "I inspect the GitHub Actions workflow from the repository root. If the workflow still contains a different Region, I print a warning so the CI/CD deployment target can be aligned before using that workflow. This local script does not silently edit the workflow."
if [[ -f .github/workflows/main.yml ]] && grep -q 'us-east-1' .github/workflows/main.yml; then
  printf 'WARNING: .github/workflows/main.yml contains us-east-1 while this run targets %s. Review the workflow before using GitHub Actions.\n' "$REGION"
fi

narrate "I check the Lambda account concurrency quota before deploying the ingest reservation. AWS requires an unreserved buffer; when the account has fewer than 15 executions, I use the existing CDK low-quota fallback and report that choice."
ACCOUNT_CONCURRENCY="$(aws lambda get-account-settings --region "$REGION" --query 'AccountLimit.ConcurrentExecutions' --output text)"
CDK_CONTEXT_ARGS=()
if [[ "$ACCOUNT_CONCURRENCY" -lt 15 ]]; then
  CDK_CONTEXT_ARGS=(--context disableIngestReservedConcurrency=true)
  printf 'WARNING: Account concurrency is %s. Deploying without ingest reserved concurrency; restore the required reservation of five after increasing the quota.\n' "$ACCOUNT_CONCURRENCY"
fi

printf '\n==========================================\n'
printf 'Ouija Debugger - Task 0 Setup and Deploy\n'
printf '==========================================\n'

narrate "From the repository root, I run npm ci to install the exact dependency versions recorded in package-lock.json. This keeps the build reproducible and avoids changing the lockfile during setup."
npm ci

narrate "I build each repository workspace that defines a build script. This compiles the CDK infrastructure and application services before I deploy them to AWS."
npm run build --workspaces --if-present

narrate "I run the repository test suite before deployment. If a test fails, fail-fast behaviour stops the script before it changes the deployed stack."
npm test

narrate "I ask the infrastructure workspace to synthesize the OuijaStack CloudFormation template using the same CDK context selected for deployment. This checks the CDK application and produces the deployment template locally before AWS resources are changed."
npm run synth -w infra -- "${CDK_CONTEXT_ARGS[@]}"

narrate "I deploy OuijaStack without an interactive approval prompt because this script runs in a noninteractive terminal. The user-requested deployment includes its IAM roles and policies; CDK applies them in the account and Region verified above."
npm run deploy -w infra -- --require-approval never "${CDK_CONTEXT_ARGS[@]}"

narrate "I query CloudFormation in the selected Region and read the ApiUrl output from the deployed stack. I use the URL returned by AWS rather than guessing or manually constructing the endpoint."
API_URL="$(aws cloudformation describe-stacks \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue | [0]" \
  --output text)"
if [[ -z "$API_URL" || "$API_URL" == "None" ]]; then
  fail "CloudFormation did not return an ApiUrl for $STACK_NAME in $REGION. Check the stack outputs."
fi
API_URL="${API_URL%/}"
printf 'Deployed API URL: %s\n' "$API_URL"

narrate "I verify the six expected Lambda functions in the selected Region. For each function, I print its ARN, execution role, runtime, memory, and timeout. This confirms that the deployed functions exist and lets me compare the live configuration with the repository."
LAMBDA_FUNCTIONS=(
  "ouija-hello-fn"
  "ouija-victim-fn"
  "ouija-ingest-fn"
  "ouija-api-fn"
  "ouija-diagnose-fn"
  "ouija-simulate-fn"
)
for function_name in "${LAMBDA_FUNCTIONS[@]}"; do
  printf '\n--- %s ---\n' "$function_name"
  aws lambda get-function-configuration \
    --function-name "$function_name" \
    --region "$REGION" \
    --query '{FunctionArn:FunctionArn,Role:Role,Runtime:Runtime,Timeout:Timeout,MemorySize:MemorySize}' \
    --output json
done

narrate "I inspect the ouija-incidents table in DynamoDB. I confirm its live status, ARN, and key schema. The table must be ACTIVE before the smoke request and the later failure experiments can proceed."
TABLE_STATUS="$(aws dynamodb describe-table \
  --table-name ouija-incidents \
  --region "$REGION" \
  --query 'Table.TableStatus' \
  --output text)"
aws dynamodb describe-table \
  --table-name ouija-incidents \
  --region "$REGION" \
  --query 'Table.{TableArn:TableArn,TableStatus:TableStatus,KeySchema:KeySchema,BillingMode:BillingModeSummary.BillingMode}' \
  --output json
[[ "$TABLE_STATUS" == "ACTIVE" ]] || fail "ouija-incidents is not ACTIVE (current status: $TABLE_STATUS)."

narrate "I read the deployed reserved-concurrency setting for ouija-ingest-fn. I report the live value only; this setup script does not assume that a reservation of five is configured or change the Lambda concurrency setting."
RESERVED_CONCURRENCY="$(aws lambda get-function-concurrency \
  --function-name ouija-ingest-fn \
  --region "$REGION" \
  --query 'ReservedConcurrentExecutions' \
  --output text 2>/dev/null || true)"
printf 'ouija-ingest-fn ReservedConcurrentExecutions: %s\n' "${RESERVED_CONCURRENCY:-None}"

narrate "From this terminal, I send an HTTP GET request to the deployed API Gateway /hello route. A successful response confirms that API Gateway can reach the hello Lambda. This is an API smoke test, not a measurement of the ingestion pipeline's end-to-end latency."
curl --fail-with-body --show-error --silent "$API_URL/hello"
printf '\n'

narrate "I create a unique correlationId and POST an ERROR event to /victim/break. This exercises the victim route and gives me a traceable event to locate in CloudWatch Logs and DynamoDB. The HTTP response confirms request handling; I still need to verify ingestion and persistence in the AWS Console."
SMOKE_ID="task0-cli-smoke-$(date -u +%Y%m%dT%H%M%SZ)"
SMOKE_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
curl --fail-with-body --show-error --silent \
  -X POST "$API_URL/victim/break" \
  -H "Content-Type: application/json" \
  --data-binary @- <<JSON
{
  "message": "Task 0 CLI smoke test ${SMOKE_ID}",
  "level": "ERROR",
  "service": "task0-cli-smoke",
  "correlationId": "${SMOKE_ID}",
  "timestamp": "${SMOKE_TIME}"
}
JSON
printf '\nSmoke-test correlationId: %s\n' "$SMOKE_ID"

printf '\n==========================================\n'
printf 'Task 0 setup and deployment checks finished\n'
printf '==========================================\n'
printf 'Account: %s\nRegion: %s\nStack: %s\nAPI URL: %s\nSmoke-test ID: %s\n' \
  "$ACCOUNT_ID" "$REGION" "$STACK_NAME" "$API_URL" "$SMOKE_ID"

narrate "I have completed environment preparation, deployment, resource checks, and the API smoke requests. I now switch to the implementation guide and complete Phase 1 (baseline), Phase 2 (SQS DLQ), Phase 3 (CloudWatch alarm and manual recovery), and Phase 4 (comparison and decision). After all four phases are complete and the measured results are entered, I run generate-deliverables.sh to validate and package the final evidence."
