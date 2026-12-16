#!/usr/bin/env bash
# Execute only Phase 1 from Task0_CloudShell_Commands_Runbook.pdf.
set -Eeuo pipefail
export AWS_PAGER=""
export AWS_CLI_AUTO_PROMPT=off
export AWS_REGION="${AWS_REGION:-af-south-1}"
export AWS_DEFAULT_REGION="$AWS_REGION"
export PROJECT_DIR="${PROJECT_DIR:-$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)}"
export INGEST_FN="ouija-ingest-fn"
export TABLE_NAME="ouija-incidents"
export POLICY_NAME="Task0-Temporary-DynamoDB-Write-Deny"
export PYTHON="${PYTHON:-/tmp/ouija-phase1-venv/bin/python}"
[[ -x "$PYTHON" ]] || { printf 'Python interpreter is missing: %s\n' "$PYTHON" >&2; exit 1; }
"$PYTHON" -c 'import boto3,awscrt' || { printf 'boto3 CRT support is unavailable.\n' >&2; exit 1; }
cd "$PROJECT_DIR"
# shellcheck source=lib-phase-common.sh
source "$PROJECT_DIR/task0-evidence/lib-phase-common.sh"

EVIDENCE_ROOT="$PROJECT_DIR/task0-evidence"
mkdir -p "$EVIDENCE_ROOT"
EVIDENCE_DIR=$(mktemp -d "$EVIDENCE_ROOT/phase1-XXXXXX")
chmod 700 "$EVIDENCE_DIR"
printf '%s\n' "$EVIDENCE_DIR" > /tmp/ouija-phase1-current
printf 'Evidence directory: %s\n' "$EVIDENCE_DIR"
export EVIDENCE_DIR

export ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
export ROLE_ARN=$(aws lambda get-function-configuration --function-name "$INGEST_FN" --query Role --output text)
export ROLE_NAME="${ROLE_ARN##*/}"
export LOG_GROUP=$(aws lambda get-function-configuration --function-name ouija-victim-fn --query 'LoggingConfig.LogGroup' --output text)
export INGEST_LOG_GROUP=$(aws lambda get-function-configuration --function-name "$INGEST_FN" --query 'LoggingConfig.LogGroup' --output text)
export TABLE_ARN=$(aws dynamodb describe-table --table-name "$TABLE_NAME" --query Table.TableArn --output text)
export FILTER_NAME=$(aws logs describe-subscription-filters --log-group-name "$LOG_GROUP" --query 'subscriptionFilters[0].filterName' --output text)
for name in ACCOUNT_ID ROLE_NAME LOG_GROUP INGEST_LOG_GROUP TABLE_ARN FILTER_NAME; do
  [[ -n "${!name}" && "${!name}" != "None" ]] || { printf 'Unresolved resource: %s\n' "$name" >&2; exit 1; }
done
DESTINATION=$(aws logs describe-subscription-filters --log-group-name "$LOG_GROUP" --query 'subscriptionFilters[0].destinationArn' --output text)
[[ "$DESTINATION" == "arn:aws:lambda:$AWS_REGION:$ACCOUNT_ID:function:$INGEST_FN" ]] || { printf 'Unexpected subscription destination: %s\n' "$DESTINATION" >&2; exit 1; }

ORIGINAL_INVOKE_CONFIG=""
if aws lambda get-function-event-invoke-config --function-name "$INGEST_FN" > "$EVIDENCE_DIR/original-event-invoke-config.json"; then
  ORIGINAL_INVOKE_CONFIG=$(cat "$EVIDENCE_DIR/original-event-invoke-config.json")
fi
if [[ -n "$ORIGINAL_INVOKE_CONFIG" ]]; then
  aws lambda update-function-event-invoke-config --function-name "$INGEST_FN" --maximum-event-age-in-seconds 14400 --maximum-retry-attempts 2 > "$EVIDENCE_DIR/phase1-event-invoke-config.json"
else
  aws lambda put-function-event-invoke-config --function-name "$INGEST_FN" --maximum-event-age-in-seconds 14400 --maximum-retry-attempts 2 > "$EVIDENCE_DIR/phase1-event-invoke-config.json"
fi

remove_deny() {
  local attached
  attached=$(aws iam list-role-policies --role-name "$ROLE_NAME" --query "contains(PolicyNames, '$POLICY_NAME')" --output text) || return 1
  if [[ "$attached" == "True" ]]; then
    aws iam delete-role-policy --role-name "$ROLE_NAME" --policy-name "$POLICY_NAME"
    printf 'Temporary DynamoDB deny removed.\n'
  fi
}
restore_config() {
  if [[ -n "$ORIGINAL_INVOKE_CONFIG" ]]; then
    local retries age
    retries=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["MaximumRetryAttempts"])' <<< "$ORIGINAL_INVOKE_CONFIG")
    age=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["MaximumEventAgeInSeconds"])' <<< "$ORIGINAL_INVOKE_CONFIG")
    aws lambda update-function-event-invoke-config --function-name "$INGEST_FN" --maximum-event-age-in-seconds "$age" --maximum-retry-attempts "$retries" > /dev/null
  else
    aws lambda delete-function-event-invoke-config --function-name "$INGEST_FN" > /dev/null 2>&1 || true
  fi
}
cleanup() {
  local exit_code=$?
  trap - EXIT
  set +e
  remove_deny
  local remove_status=$?
  restore_config
  local restore_status=$?
  aws iam list-role-policies --role-name "$ROLE_NAME" --output json > "$EVIDENCE_DIR/role-policies-after.json"
  printf 'Cleanup: deny removal status=%s; async configuration restore status=%s.\n' "$remove_status" "$restore_status"
  exit "$exit_code"
}
trap 'printf "ERROR: Phase 1 command failed at line %s (exit %s). See run log and evidence directory.\n" "${BASH_LINENO[0]}" "$?" >&2' ERR
trap cleanup EXIT
[[ $(aws iam list-role-policies --role-name "$ROLE_NAME" --query "contains(PolicyNames, '$POLICY_NAME')" --output text) == "False" ]] || { printf 'A temporary deny already exists; refusing to replace it.\n' >&2; exit 1; }
printf '{"Version":"2012-10-17","Statement":[{"Sid":"Task0TemporaryDynamoDBWriteBlock","Effect":"Deny","Action":["dynamodb:PutItem","dynamodb:UpdateItem"],"Resource":"%s"}]}\n' "$TABLE_ARN" > "$EVIDENCE_DIR/deny-policy.json"
aws iam put-role-policy --role-name "$ROLE_NAME" --policy-name "$POLICY_NAME" --policy-document "file://$EVIDENCE_DIR/deny-policy.json"
aws iam get-role-policy --role-name "$ROLE_NAME" --policy-name "$POLICY_NAME" --query PolicyDocument --output json | tee "$EVIDENCE_DIR/deny-policy-applied.json"
python3 - "$EVIDENCE_DIR/deny-policy-applied.json" "$TABLE_ARN" <<'PY'
import json, sys
policy = json.load(open(sys.argv[1]))
statement = policy["Statement"][0]
assert statement["Effect"] == "Deny"
assert sorted(statement["Action"]) == ["dynamodb:PutItem", "dynamodb:UpdateItem"]
assert statement["Resource"] == sys.argv[2]
print("Verified the deny affects only PutItem and UpdateItem on the live table.")
PY
wait_for_iam_settle attachment

failed_count() {
  "$PYTHON" "$EVIDENCE_ROOT/count-retry-exhaustions.py" "$1"
}
wait_canary() {
  local count
  for ((attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++)); do
    if ! count=$(failed_count "$CANARY_START_MS"); then
      count=0
      printf 'Retry-count read is not available yet; continuing bounded canary polling.\n'
    fi
    [[ "$count" =~ ^[0-9]+$ ]] || return 1
    if (( count >= 3 )); then
      printf 'Canary exhausted invocations: %s\n' "$count"
      break
    fi
    sleep "$POLL_INTERVAL_SECONDS"
  done
  if (( count < 3 )); then
    printf 'Canary did not exhaust three invocations.\n' >&2
    return 1
  fi
  require_access_denied "$CANARY_START_MS" "$EVIDENCE_DIR/canary-access-denied.json"
}
wait_quiet() {
  local current previous=-1 stable=0
  for ((attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++)); do
    if ! current=$(failed_count "$BASELINE_START_MS"); then
      current=0
      stable=0
      printf 'Retry-count read is not available yet; continuing bounded baseline polling.\n'
    fi
    [[ "$current" =~ ^[0-9]+$ ]] || return 1
    if (( current == 0 )); then stable=0
    elif [[ "$current" == "$previous" ]]; then stable=$((stable+1))
    else stable=0; previous=$current
    fi
    printf 'Retry quiet check: count=%s stable_checks=%s\n' "$current" "$stable"
    if retry_is_quiet "$current" "$previous" "$stable"; then return 0; fi
    sleep "$RETRY_POLL_INTERVAL_SECONDS"
  done
  return 1
}

CANARY_START_MS=$(date -u +%s%3N)
publish_run "$RUN_LABEL_BASELINE-canary" 1 canary-publisher.json
CANARY_RUN_ID="$RUN_ID"
CANARY_LOG_STREAM="$LOG_STREAM"
aws logs filter-log-events --log-group-name "$LOG_GROUP" --log-stream-names "$LOG_STREAM" --output json > "$EVIDENCE_DIR/canary-source-event.json"
"$PYTHON" - "$EVIDENCE_DIR/canary-source-event.json" <<'PY'
import json,sys
records=json.load(open(sys.argv[1]))
events=records.get('events',[])
assert len(events)==1, f'Expected one source event, observed {len(events)}'
print(json.dumps(events[0],indent=2))
PY
wait_canary
aws logs filter-log-events --log-group-name "$INGEST_LOG_GROUP" --start-time "$CANARY_START_MS" --filter-pattern '"AccessDenied"' --output json > "$EVIDENCE_DIR/canary-access-denied.json"
python3 - "$EVIDENCE_DIR/canary-access-denied.json" <<'PY'
import json,sys
records=json.load(open(sys.argv[1]))
events=records.get('events',[])
assert events, 'No AccessDenied record was observed'
print(json.dumps(events[0],indent=2))
PY

BASELINE_START_MS=$(date -u +%s%3N)
publish_run "$RUN_LABEL_BASELINE" "$EVENT_COUNT" baseline-publisher.json
wait_for_source_count "$LOG_GROUP" "$LOG_STREAM" "$EVENT_COUNT"
BASELINE_RUN_ID="$RUN_ID"
BASELINE_LOG_STREAM="$LOG_STREAM"
set_expected_exhaustions
wait_quiet
printf 'Canary and baseline retry cycles completed; collecting evidence.\n'
END_MS=$(date -u +%s%3N)
# Use one exact UTC window for the source count, logs and metrics.
START_EPOCH=$((CANARY_START_MS / 1000 - 60))
END_EPOCH=$((END_MS / 1000 + 120))
QUERY="fields @timestamp, @message, @logStream | filter @logStream = \"$BASELINE_LOG_STREAM\" | stats count() as sourceEvents"
QUERY_ID=$(aws logs start-query --log-group-name "$LOG_GROUP" --start-time "$START_EPOCH" --end-time "$END_EPOCH" --query-string "$QUERY" --query queryId --output text)
for attempt in {1..180}; do
  STATUS=$(aws logs get-query-results --query-id "$QUERY_ID" --query status --output text)
  [[ "$STATUS" == "Complete" || "$STATUS" == "Failed" || "$STATUS" == "Cancelled" ]] && break
  sleep 2
done
[[ "$STATUS" == "Complete" ]] || { printf 'Logs Insights query status: %s\n' "$STATUS" >&2; exit 1; }
aws logs get-query-results --query-id "$QUERY_ID" --output json | tee "$EVIDENCE_DIR/baseline-source-count.json"
"$PYTHON" - "$EVIDENCE_DIR/baseline-source-count.json" "$EVENT_COUNT" <<'PY'
import json,sys
r=json.load(open(sys.argv[1]))
values={f['field']:f['value'] for row in r.get('results',[]) for f in row}
assert int(values.get('sourceEvents',0))==int(sys.argv[2]), values
print('Verified exactly', sys.argv[2], 'source events in the baseline stream.')
PY
aws logs filter-log-events --log-group-name "$INGEST_LOG_GROUP" --start-time "$CANARY_START_MS" --end-time "$END_MS" --filter-pattern '"AccessDenied"' --output json > "$EVIDENCE_DIR/access-denied.json"
python3 - "$EVIDENCE_DIR/access-denied.json" <<'PY'
import json,sys
r=json.load(open(sys.argv[1]))
events=r.get('events',[])
assert events,'No AccessDenied events observed'
print(json.dumps(events[0],indent=2))
print('AccessDenied records returned:',len(events))
PY
for metric in ForwardedLogEvents DeliveryErrors DeliveryThrottling; do
  aws cloudwatch get-metric-statistics --namespace AWS/Logs --metric-name "$metric" --dimensions Name=LogGroupName,Value="$LOG_GROUP" Name=DestinationType,Value=Lambda Name=FilterName,Value="$FILTER_NAME" --start-time "$START_EPOCH" --end-time "$END_EPOCH" --period 60 --statistics Sum --output json > "$EVIDENCE_DIR/logs-metric-$metric.json"
done
for metric in Errors Throttles; do
  aws cloudwatch get-metric-statistics --namespace AWS/Lambda --metric-name "$metric" --dimensions Name=FunctionName,Value="$INGEST_FN" --start-time "$START_EPOCH" --end-time "$END_EPOCH" --period 60 --statistics Sum --output json > "$EVIDENCE_DIR/lambda-metric-$metric.json"
done
aws cloudwatch get-metric-statistics --namespace AWS/Lambda --metric-name Duration --dimensions Name=FunctionName,Value="$INGEST_FN" --start-time "$START_EPOCH" --end-time "$END_EPOCH" --period 60 --statistics Average Maximum --output json > "$EVIDENCE_DIR/lambda-metric-Duration.json"
RUN_ID="$BASELINE_RUN_ID" LOG_STREAM="$BASELINE_LOG_STREAM" "$PYTHON" reconcile_task0_run.py --details > "$EVIDENCE_DIR/baseline-reconciliation.json"
"$PYTHON" - "$EVIDENCE_DIR/baseline-reconciliation.json" "$EVENT_COUNT" <<'PY'
import json,sys
r=json.load(open(sys.argv[1]))
assert r['sourceEvents']==int(sys.argv[2]),r
print(json.dumps({k:r[k] for k in ('sourceEvents','persistedUniqueEvents','persistedEventOccurrences','missingCount','duplicateIdCount','wrongGroupCount')},indent=2))
PY

remove_deny
[[ $(aws iam list-role-policies --role-name "$ROLE_NAME" --query "contains(PolicyNames, '$POLICY_NAME')" --output text) == "False" ]]
wait_for_iam_settle removal
publish_run "$RUN_LABEL_BASELINE-healthy-canary" 1 healthy-canary-publisher.json
reconcile_to "$EVIDENCE_DIR/baseline-healthy-canary.json" 1
aws dynamodb describe-table --table-name "$TABLE_NAME" --query 'Table.TableStatus' --output text | tee "$EVIDENCE_DIR/table-status-after.txt"
[[ $(cat "$EVIDENCE_DIR/table-status-after.txt") == "ACTIVE" ]]
cat "$EVIDENCE_DIR/baseline-healthy-canary.json"
printf 'Phase 1 completed successfully. Evidence: %s\n' "$EVIDENCE_DIR"
