#!/usr/bin/env bash
# Ouija Debugger - Task 0 final evidence generator and ZIP packager.
# Run after Phase 4 has produced task0-evidence/phase4/measured-results.json.
# Saved measured results populate the final report automatically; no manual template editing is needed.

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
  printf '\nERROR: command failed at line %s (exit %s). No final archive should be submitted until this is resolved.\n' "${BASH_LINENO[0]:-unknown}" "$exit_code" >&2
  exit "$exit_code"
}
trap on_error ERR

narrate "I start the final Task 0 deliverables script. This script belongs at the end of the workflow, after the baseline and both recovery candidates have been tested and Phase 4 has produced the comparison decision. It collects live deployment metadata, prepares the input records, preserves the measured output report, validates the evidence, and creates Deliverables.zip. It does not run or invent experiment results."

PROJECT_DIR="${PROJECT_DIR:-$(pwd)}"
REGION="${REGION:-af-south-1}"
STACK_NAME="${STACK_NAME:-OuijaStack}"
OUTPUT_DIR="$PROJECT_DIR/deliverables"
INPUT_DIR="$OUTPUT_DIR/input 1"
OUTPUT_FILE="$INPUT_DIR/final output 1.json"  # Final evidence report
ARCHIVE_PREFIX="input 1/"
ZIP_FILE="$PROJECT_DIR/Deliverables.zip"
ZIP_TMP="$PROJECT_DIR/Deliverables.tmp.zip"
MEASURED_FILE="$PROJECT_DIR/task0-evidence/phase4/measured-results.json"
OFFLINE_PACKAGING="${OFFLINE_PACKAGING:-false}"
ALLOW_INCOMPLETE_EVIDENCE="${ALLOW_INCOMPLETE_EVIDENCE:-false}"

case "$OFFLINE_PACKAGING" in
  true|false) ;;
  *) fail "OFFLINE_PACKAGING must be true or false." ;;
esac
case "$ALLOW_INCOMPLETE_EVIDENCE" in
  true|false) ;;
  *) fail "ALLOW_INCOMPLETE_EVIDENCE must be true or false." ;;
esac

cleanup() {
  rm -f "$ZIP_TMP"
}
trap cleanup EXIT

narrate "I move into the local repository root and confirm that the expected project and deployment files are present. I create the deliverables folders if needed, but I do not delete existing evidence."
cd "$PROJECT_DIR" || fail "Could not enter PROJECT_DIR: $PROJECT_DIR"
[[ -f package.json ]] || fail "package.json was not found. Set PROJECT_DIR to the Ouija repository root."
mkdir -p "$INPUT_DIR"
# Migrate an older deliverables tree into the required input 1 directory.
if [[ -d "$OUTPUT_DIR/input" ]]; then
  for legacy_input in "$OUTPUT_DIR/input"/*; do
    [[ -f "$legacy_input" ]] || continue
    destination="$INPUT_DIR/$(basename "$legacy_input")"
    [[ ! -e "$destination" ]] || fail "Refusing to overwrite $destination during input layout migration."
    mv "$legacy_input" "$destination"
  done
  rmdir "$OUTPUT_DIR/input"
fi
for legacy_input in "$OUTPUT_DIR"/input*.json "$OUTPUT_DIR/final output 1.json" "$OUTPUT_DIR/output-1.json"; do
  [[ -f "$legacy_input" ]] || continue
  destination="$INPUT_DIR/$(basename "$legacy_input")"
  [[ ! -e "$destination" ]] || fail "Refusing to overwrite $destination during input layout migration."
  mv "$legacy_input" "$destination"
done

narrate "I check for AWS CLI, jq, zip, unzip, and Python 3 in this terminal. AWS CLI retrieves the deployed account and resource values, jq creates and updates structured JSON safely, Python validates JSON syntax, and ZIP tools build and inspect the final archive."
for command_name in jq zip unzip python3; do
  command -v "$command_name" >/dev/null 2>&1 || fail "Required command is missing: $command_name"
done
if [[ "$OFFLINE_PACKAGING" != true ]]; then
  command -v aws >/dev/null 2>&1 || fail "Required command is missing: aws"
fi

[[ -f "$MEASURED_FILE" ]] || fail "Missing measured evidence: $MEASURED_FILE. Complete Phase 4 or restore a validated evidence archive before packaging."
python3 - "$MEASURED_FILE" <<'PY'
import json
import sys
from pathlib import Path

path = Path(sys.argv[1])
try:
    report = json.loads(path.read_text(encoding='utf-8'))
except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
    raise SystemExit(
        f'Invalid JSON in {path}: {error}. '
        'Rebuild this file from the completed 100-event evidence; do not hand-edit it.'
    )
if report.get('workload', {}).get('eventsPerFailureRun') != 100:
    raise SystemExit(
        f'Workload mismatch in {path}: expected 100 events per failure run. '
        'The saved file contains another workload, including the old 10,000-event results. '
        'Run task0-evidence/build-smoke-results.py with the completed 100-event run directories.'
    )
if any(report.get('results', {}).get(section, {}).get('sourceEvents') != 100
       for section in ('baseline', 'candidateA', 'candidateB')):
    raise SystemExit(f'All three reconciliations must contain exactly 100 source events: {path}')
print('Measured JSON and 100-event workload validated.')
PY
if [[ "$ALLOW_INCOMPLETE_EVIDENCE" == true ]]; then
  [[ "$(jq -r '.openItems | type == "array" and length > 0' "$MEASURED_FILE")" == true ]] ||
    fail "ALLOW_INCOMPLETE_EVIDENCE=true requires a nonempty openItems array documenting the intentionally incomplete evidence."
fi

narrate "I collect live deployment metadata by default. With explicit offline packaging, I instead preserve previously saved metadata and measured evidence; this does not revalidate live AWS state."
if [[ "$OFFLINE_PACKAGING" == true ]]; then
  for metadata_file in "$INPUT_DIR/input 1.json" "$INPUT_DIR/input 2.json" "$INPUT_DIR/input 3.json"; do
    [[ -f "$metadata_file" ]] || fail "Offline packaging requires saved metadata: $metadata_file. Run once with OFFLINE_PACKAGING=false in CloudShell or restore a validated deliverables directory."
  done
  ACCOUNT_ID="$(jq -r '.accountId // empty' "$INPUT_DIR/input 1.json")"
  API_URL="$(jq -r '.apiUrl // empty' "$INPUT_DIR/input 2.json")"
  REGION="$(jq -r '.region // empty' "$INPUT_DIR/input 1.json")"
  STACK_NAME="$(jq -r '.stackName // empty' "$INPUT_DIR/input 2.json")"
  SOURCE_LOG_GROUP="$(jq -r '.sourceLogGroup // empty' "$INPUT_DIR/input 2.json")"
  for metadata_value in ACCOUNT_ID API_URL REGION STACK_NAME SOURCE_LOG_GROUP; do
    [[ -n "${!metadata_value}" ]] || fail "Offline metadata is missing $metadata_value. Refresh it in CloudShell with OFFLINE_PACKAGING=false."
  done
else
ACCOUNT_ID="$(aws sts get-caller-identity --region "$REGION" --query 'Account' --output text)"
API_URL="$(aws cloudformation describe-stacks \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --query "Stacks[0].Outputs[?OutputKey=='ApiUrl'].OutputValue | [0]" \
  --output text)"
[[ -n "$ACCOUNT_ID" && "$ACCOUNT_ID" != "None" ]] || fail "Could not resolve the AWS account ID."
[[ -n "$API_URL" && "$API_URL" != "None" ]] || fail "Could not resolve ApiUrl for $STACK_NAME in $REGION. Run the setup/deployment script first."
API_URL="${API_URL%/}"
SOURCE_LOG_GROUP="$(aws cloudformation describe-stack-resources \
  --stack-name "$STACK_NAME" --region "$REGION" \
  --query 'StackResources[?ResourceType==`AWS::Logs::LogGroup` && starts_with(LogicalResourceId, `VictimLogs`)].PhysicalResourceId | [0]' \
  --output text)"
[[ -n "$SOURCE_LOG_GROUP" && "$SOURCE_LOG_GROUP" != "None" ]] || fail "Could not resolve the deployed victim source log group."

narrate "I retrieve the active ouija-ingest-fn configuration and the DynamoDB table details from AWS. I also read the function's actual reserved-concurrency value; if AWS reports None, I store JSON null rather than assuming a value."
LAMBDA_CONFIG="$(aws lambda get-function-configuration \
  --function-name ouija-ingest-fn \
  --region "$REGION" \
  --query '{functionArn:FunctionArn,executionRole:Role,runtime:Runtime,memorySize:MemorySize,timeoutSeconds:Timeout,lastModified:LastModified}' \
  --output json)"
RESERVED_CONCURRENCY="$(aws lambda get-function-concurrency \
  --function-name ouija-ingest-fn \
  --region "$REGION" \
  --query 'ReservedConcurrentExecutions' \
  --output text 2>/dev/null || true)"
if [[ -z "$RESERVED_CONCURRENCY" || "$RESERVED_CONCURRENCY" == "None" ]]; then
  RESERVED_CONCURRENCY_JSON='null'
else
  [[ "$RESERVED_CONCURRENCY" =~ ^[0-9]+$ ]] || fail "Unexpected reserved concurrency value: $RESERVED_CONCURRENCY"
  RESERVED_CONCURRENCY_JSON="$RESERVED_CONCURRENCY"
fi
TABLE_CONFIG="$(aws dynamodb describe-table \
  --table-name ouija-incidents \
  --region "$REGION" \
  --query 'Table.{tableName:TableName,status:TableStatus,tableArn:TableArn,billingMode:BillingModeSummary.BillingMode,keySchema:KeySchema}' \
  --output json)"
fi

RUN_ID="task-0-$(date -u +%Y%m%dT%H%M%SZ)"
TIMESTAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
LEGACY_OUTPUT_FILE="$OUTPUT_DIR/output-1.json"

# Migrate the previous report name without discarding an existing report.
if [[ -f "$LEGACY_OUTPUT_FILE" ]]; then
  if [[ ! -f "$OUTPUT_FILE" ]]; then
    narrate "I found the previous output-1.json filename. I rename it to final output 1.json so its measured results are retained under the new naming convention."
    mv "$LEGACY_OUTPUT_FILE" "$OUTPUT_FILE"
  else
    LEGACY_BACKUP="$PROJECT_DIR/output-1.legacy-backup-$RUN_ID.json"
    narrate "I found both the old and new report filenames. I preserve the old report as a repository-root backup and keep final output 1.json as the active report."
    mv "$LEGACY_OUTPUT_FILE" "$LEGACY_BACKUP"
    printf 'Legacy report preserved at: %s\n' "$LEGACY_BACKUP"
  fi
fi

# Preserve a legacy output report that does not use the current evidence schema.
if [[ -f "$OUTPUT_FILE" ]] && ! jq -e '(.results.baseline != null) and (.results.candidateA != null) and (.results.candidateB != null) and (.metrics != null) and (.evidence != null)' "$OUTPUT_FILE" >/dev/null 2>&1; then
  LEGACY_BACKUP="$PROJECT_DIR/output-1.legacy-backup-$RUN_ID.json"
  narrate "I found a final output 1.json that does not contain the current phase-results structure. I preserve it as a legacy backup in the repository root and create a fresh evidence template, rather than silently reusing old fixed success values."
  mv "$OUTPUT_FILE" "$LEGACY_BACKUP"
  printf 'Legacy report preserved at: %s\n' "$LEGACY_BACKUP"
fi

if [[ "$OFFLINE_PACKAGING" != true ]]; then
  narrate "I generate input 1.json beside the final output in deliverables/. It records the verified project identity, AWS account and Region, primary ingestion path, and the acceptance limits that guide the four phases. These are requirements, not claims that the tests have passed."
jq -n \
  --arg project "ouija-debugger" \
  --arg task "Task 0" \
  --arg description "Ingestion failure handling and evidence-based comparison" \
  --arg region "$REGION" \
  --arg accountId "$ACCOUNT_ID" \
  '{
    project: $project,
    task: $task,
    description: $description,
    region: $region,
    accountId: $accountId,
    guardrails: {
      sandboxOnly: true,
      dailyCapUsd: 5.0,
      maxHealthyPathLatencyMsExclusive: 2000,
      zeroLostEventsAfterRecovery: true,
      zeroDuplicates: true,
      correctIncidentGrouping: true
    },
    primaryPath: [
      "CloudWatch Logs subscription",
      "ouija-ingest-fn",
      "ouija-incidents DynamoDB table"
    ]
  }' > "$INPUT_DIR/input 1.json"

narrate "I generate input 2.json from the live AWS values collected above. It records the stack, API URL, ingest Lambda configuration, source log group, subscription destination, and DynamoDB table details. The concurrency field reflects AWS and remains null when no reservation is configured."
jq -n \
  --arg stackName "$STACK_NAME" \
  --arg region "$REGION" \
  --arg apiUrl "$API_URL" \
  --argjson lambdaConfig "$LAMBDA_CONFIG" \
  --argjson reservedConcurrency "$RESERVED_CONCURRENCY_JSON" \
  --arg sourceLogGroup "$SOURCE_LOG_GROUP" \
  --argjson tableConfig "$TABLE_CONFIG" \
  '{
    stackName: $stackName,
    region: $region,
    apiUrl: $apiUrl,
    lambdaConfigurations: {
      "ouija-ingest-fn": ($lambdaConfig + {reservedConcurrentExecutions: $reservedConcurrency})
    },
    sourceLogGroup: $sourceLogGroup,
    subscriptionDestination: "ouija-ingest-fn",
    dynamodbTable: $tableConfig
  }' > "$INPUT_DIR/input 2.json"

narrate "I generate input 3.json from the completed 100-event smoke workload and the two recovery candidates. This records three service names with 40 events in the first two groups and 20 in the last group, rather than the official 10,000-event design."
jq -n '{
  testEvents: {
    totalEventsPerRun: 100,
    eventsPerGroup: 40,
    serviceNames: 3,
    runLabels: ["task0-smoke-baseline", "task0-smoke-a", "task0-smoke-b"]
  },
  failureInjection: {
    method: "Temporary scoped IAM Deny",
    actions: ["dynamodb:PutItem", "dynamodb:UpdateItem"],
    resource: "ouija-incidents"
  },
  recoveryCandidates: {
    candidateA: {
      method: "SQS Lambda Dead Letter Queue with replay",
      queueName: "ouija-ingest-dlq",
      retentionSeconds: 345600,
      lambdaMaximumRetryAttempts: 2,
      lambdaMaximumEventAgeSeconds: 14400
    },
    candidateB: {
      method: "CloudWatch custom metric, alarm, SNS notification, and manual recovery",
      metricName: "PersistenceRetryExhausted",
      namespace: "Ouija/Ingestion",
      alarmThreshold: 1,
      alarmPeriodSeconds: 60
    }
  }
}' > "$INPUT_DIR/input 3.json"
else
  narrate "I preserve the three existing deployment metadata inputs in offline mode."
fi

# Remove obsolete hyphenated input aliases after generating the new filenames.
rm -f "$INPUT_DIR/input-1.json" "$INPUT_DIR/input-2.json" "$INPUT_DIR/input-3.json"

if [[ ! -f "$OUTPUT_FILE" || "$OFFLINE_PACKAGING" == true ]]; then
  if [[ "$OFFLINE_PACKAGING" == true ]]; then
    narrate "I rebuild the final report from the preserved deployment metadata and saved Phase 4 measurements. No previous output template is required."
  else
    narrate "I create final output 1.json from the deployment metadata and saved Phase 4 measurements. No manual template editing is required."
  fi
  jq -n \
    --arg timestamp "$TIMESTAMP" \
    --arg runId "$RUN_ID" \
    --arg stackName "$STACK_NAME" \
    --arg sourceLogGroup "$SOURCE_LOG_GROUP" \
    --arg region "$REGION" \
    --arg accountId "$ACCOUNT_ID" \
    --arg apiUrl "$API_URL" \
    '{
      project: "ouija-debugger",
      task: "Task 0",
      description: "Ingestion failure handling and evidence-based comparison",
      timestamp: $timestamp,
      runId: $runId,
      status: "awaiting-measured-results",
      phases: {
        baseline: {status: "record-after-test"},
        candidateA_dlq: {status: "record-after-test"},
        candidateB_cloudwatch: {status: "record-after-test"},
        finalDecision: {status: "record-after-comparison"}
      },
      infrastructure: {
        stackName: $stackName,
        region: $region,
        accountId: $accountId,
        apiUrl: $apiUrl,
        sourceLogGroup: $sourceLogGroup,
        ingestFunction: "ouija-ingest-fn",
        dynamodbTable: "ouija-incidents"
      },
      testConfiguration: {
        totalEventsPerFailureRun: 100,
        eventsPerGroup: 40,
        serviceNames: 3,
        runLabels: ["task0-smoke-baseline", "task0-smoke-a", "task0-smoke-b"]
      },
      results: {
        baseline: {
          sourceEvents: null,
          persistedBeforeRecovery: null,
          missingBeforeRecovery: null,
          alertRaised: null
        },
        candidateA: {
          sourceEvents: null,
          dlqMessagesReceived: null,
          persistedAfterReplay: null,
          missingAfterReplay: null,
          duplicates: null,
          wrongIncidentGroups: null,
          recoveryTimeMinutes: null
        },
        candidateB: {
          sourceEvents: null,
          alarmTriggered: null,
          snsNotificationReceived: null,
          manuallyRecoveredEvents: null,
          persistedAfterManualRecovery: null,
          missingAfterRecovery: null,
          duplicates: null,
          wrongIncidentGroups: null,
          recoveryTimeMinutes: null
        }
      },
      metrics: {
        healthyPathLatencyMsCandidateA: null,
        healthyPathLatencyMsCandidateB: null,
        estimatedDailySpendUsdCandidateA: null,
        estimatedDailySpendUsdCandidateB: null,
        productionEventsPerDayAssumption: null
      },
      acceptanceCriteria: {
        zeroLostEventsAfterRecovery: true,
        zeroDuplicates: true,
        correctIncidentGrouping: true,
        maxHealthyPathLatencyMsExclusive: 2000,
        maxDailySpendUsd: 5.0
      },
      evidence: {
        baselineRunId: null,
        candidateARunId: null,
        candidateBRunId: null,
        githubCommitSha: null,
        githubActionsRunUrl: null
      },
      decision: {
        selectedCandidate: null,
        rationale: null
      },
      notes: "Enter actual results from the four phases. Use measured values, preserve failures as failures, and do not claim acceptance until evidence supports it."
    }' > "$OUTPUT_FILE"
else
  narrate "I preserve the report structure and update only its deployment metadata. Saved Phase 4 measurements replace the results, metrics, evidence, and decision below."
  jq --arg timestamp "$TIMESTAMP" \
    --arg stackName "$STACK_NAME" \
    --arg sourceLogGroup "$SOURCE_LOG_GROUP" \
    --arg region "$REGION" \
    --arg accountId "$ACCOUNT_ID" \
    --arg apiUrl "$API_URL" \
    '.infrastructure = ((.infrastructure // {}) + {
       stackName: $stackName,
       region: $region,
       accountId: $accountId,
       apiUrl: $apiUrl,
       sourceLogGroup: $sourceLogGroup,
       ingestFunction: "ouija-ingest-fn",
       dynamodbTable: "ouija-incidents"
     })
     | .decision //= {selectedCandidate: null, rationale: null}
     | .metadataUpdatedAt = $timestamp' \
    "$OUTPUT_FILE" > "$OUTPUT_FILE.tmp"
  mv "$OUTPUT_FILE.tmp" "$OUTPUT_FILE"
fi

if [[ "$OFFLINE_PACKAGING" == true ]]; then
  jq '.packagingMode = "offline-preserved-deployment-metadata"' \
    "$OUTPUT_FILE" > "$OUTPUT_FILE.tmp"
else
  jq 'del(.packagingMode)' "$OUTPUT_FILE" > "$OUTPUT_FILE.tmp"
fi
mv "$OUTPUT_FILE.tmp" "$OUTPUT_FILE"

jq --slurpfile measured "$MEASURED_FILE" '
    .workload = $measured[0].workload
    | .testConfiguration = {
        totalEventsPerFailureRun: $measured[0].workload.eventsPerFailureRun,
        eventsPerGroup: $measured[0].workload.eventsPerGroup,
        serviceNames: $measured[0].workload.serviceNames,
        runLabels: $measured[0].workload.runLabels
      }
    | .results = $measured[0].results
    | .metrics = $measured[0].metrics
    | .evidence = $measured[0].evidence
    | .decision = $measured[0].decision
    | .openItems = ($measured[0].openItems // [])
' "$OUTPUT_FILE" > "$OUTPUT_FILE.tmp"
mv "$OUTPUT_FILE.tmp" "$OUTPUT_FILE"

narrate "I validate input 1.json, input 2.json, input 3.json, and final output 1.json with Python's JSON parser. This catches malformed files before they can enter the final archive."
for json_file in \
  "$INPUT_DIR/input 1.json" \
  "$INPUT_DIR/input 2.json" \
  "$INPUT_DIR/input 3.json" \
  "$OUTPUT_FILE"; do
  python3 -m json.tool "$json_file" >/dev/null
  printf 'JSON valid: %s\n' "${json_file#"$PROJECT_DIR"/}"
done

narrate "I check that the output report contains the results required for the final comparison. A value of zero or false is valid measured evidence; a null or missing value means the report is not ready. I will not create a submission archive while required measurements, run references, or the decision are still blank."
MISSING_FIELDS="$(jq -r '
  [
    ["results.baseline.sourceEvents", .results.baseline.sourceEvents],
    ["results.baseline.persistedBeforeRecovery", .results.baseline.persistedBeforeRecovery],
    ["results.baseline.missingBeforeRecovery", .results.baseline.missingBeforeRecovery],
    ["results.baseline.alertRaised", .results.baseline.alertRaised],
    ["results.candidateA.sourceEvents", .results.candidateA.sourceEvents],
    ["results.candidateA.dlqMessagesReceived", .results.candidateA.dlqMessagesReceived],
    ["results.candidateA.persistedAfterReplay", .results.candidateA.persistedAfterReplay],
    ["results.candidateA.missingAfterReplay", .results.candidateA.missingAfterReplay],
    ["results.candidateA.duplicates", .results.candidateA.duplicates],
    ["results.candidateA.wrongIncidentGroups", .results.candidateA.wrongIncidentGroups],
    ["results.candidateA.recoveryTimeMinutes", .results.candidateA.recoveryTimeMinutes],
    ["results.candidateB.sourceEvents", .results.candidateB.sourceEvents],
    ["results.candidateB.alarmTriggered", .results.candidateB.alarmTriggered],
    ["results.candidateB.snsNotificationReceived", .results.candidateB.snsNotificationReceived],
    ["results.candidateB.manuallyRecoveredEvents", .results.candidateB.manuallyRecoveredEvents],
    ["results.candidateB.persistedAfterManualRecovery", .results.candidateB.persistedAfterManualRecovery],
    ["results.candidateB.missingAfterRecovery", .results.candidateB.missingAfterRecovery],
    ["results.candidateB.duplicates", .results.candidateB.duplicates],
    ["results.candidateB.wrongIncidentGroups", .results.candidateB.wrongIncidentGroups],
    ["results.candidateB.recoveryTimeMinutes", .results.candidateB.recoveryTimeMinutes],
    ["metrics.healthyPathLatencyMsCandidateA", .metrics.healthyPathLatencyMsCandidateA],
    ["metrics.healthyPathLatencyMsCandidateB", .metrics.healthyPathLatencyMsCandidateB],
    ["metrics.estimatedDailySpendUsdCandidateA", .metrics.estimatedDailySpendUsdCandidateA],
    ["metrics.estimatedDailySpendUsdCandidateB", .metrics.estimatedDailySpendUsdCandidateB],
    ["metrics.productionEventsPerDayAssumption", .metrics.productionEventsPerDayAssumption],
    ["evidence.baselineRunId", .evidence.baselineRunId],
    ["evidence.candidateARunId", .evidence.candidateARunId],
    ["evidence.candidateBRunId", .evidence.candidateBRunId],
    ["evidence.githubCommitSha", .evidence.githubCommitSha],
    ["evidence.githubActionsRunUrl", .evidence.githubActionsRunUrl],
    ["decision.selectedCandidate", .decision.selectedCandidate],
    ["decision.rationale", .decision.rationale]
  ]
  | .[]
  | select(.[1] == null or .[1] == "")
  | .[0]
' "$OUTPUT_FILE")"
if [[ -n "$MISSING_FIELDS" ]]; then
  if [[ "$ALLOW_INCOMPLETE_EVIDENCE" == true ]]; then
    # Null SNS receipt, CI references, and recovery elapsed times may be explicit
    # open items. All measured results, run IDs, and the decision remain required.
    REMAINING_FIELDS="$(jq -nr --argjson existing "$(jq -n --args '$ARGS.positional' $MISSING_FIELDS)" '
      ["results.candidateA.recoveryTimeMinutes", "results.candidateB.recoveryTimeMinutes",
       "results.candidateB.snsNotificationReceived", "evidence.githubCommitSha",
       "evidence.githubActionsRunUrl"] as $allowed
      | $existing[] | select(. as $field | $allowed | index($field) | not)
    ')"
    if [[ -z "$REMAINING_FIELDS" ]]; then
      printf 'Packaging with explicitly acknowledged open evidence fields:\n'
      printf '  - %s\n' $MISSING_FIELDS
      MISSING_FIELDS=''
    fi
  fi
fi
if [[ -n "$MISSING_FIELDS" ]]; then
  printf '\nDeliverables are not ready for final packaging. Missing measured fields in %s:\n' "${MEASURED_FILE#"$PROJECT_DIR"/}" >&2
  printf '  - %s\n' $MISSING_FIELDS >&2
  printf '\nComplete or restore the Phase 4 measured evidence, then rerun this script. No ZIP archive was created or accepted for submission.\n' >&2
  exit 2
fi

narrate "All required results and references are present. The Python packager builds a temporary complete archive containing every maintained source input. The previous package is replaced only after the new archive passes integrity and root-layout checks."
jq ' .status = "evidence-collected" ' "$OUTPUT_FILE" > "$OUTPUT_FILE.tmp"
mv "$OUTPUT_FILE.tmp" "$OUTPUT_FILE"
python3 -m json.tool "$OUTPUT_FILE" >/dev/null

SELECTED_CANDIDATE="$(jq -r '.decision.selectedCandidate' "$OUTPUT_FILE")"
case "$SELECTED_CANDIDATE" in
  candidateA|candidateB|neither) ;;
  *) fail "decision.selectedCandidate must be candidateA, candidateB, or neither." ;;
esac

# Build and validate the complete temporary archive before replacing the previous package.
python3 package_deliverables.py "$ZIP_TMP"
if unzip -Z1 "$ZIP_TMP" | grep -Ev "^${ARCHIVE_PREFIX}[^/]+$" | grep -q .; then
  fail 'Complete archive must contain files only in the input 1 directory, with no deeper nesting.'
fi
mv "$ZIP_TMP" "$ZIP_FILE"

printf '\n==========================================\n'
printf 'Task 0 deliverables packaged successfully\n'
printf '==========================================\n'
printf 'Account: %s\nRegion: %s\nStack: %s\nAPI URL: %s\nArchive: %s\n' \
  "$ACCOUNT_ID" "$REGION" "$STACK_NAME" "$API_URL" "$ZIP_FILE"
printf 'Complete archive contains %s numbered inputs plus the final report in %s.\n' \
  "$(unzip -Z1 "$ZIP_FILE" | grep -Ec '^input 1/input [0-9]+\.json$')" "$ARCHIVE_PREFIX"
unzip -Z1 "$ZIP_FILE"

narrate "The final archive has passed JSON validation, required-file checks, and ZIP integrity testing. I now print the measured candidate comparison, final decision, archive checksum, and open evidence items. These outcomes come from the archived report, not hardcoded success values."
python3 show_deliverables_summary.py
