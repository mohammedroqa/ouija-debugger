#!/usr/bin/env bash
# Task 0 Phase 3: Candidate B metric, alarm, and manual recovery.
set -Eeuo pipefail
export AWS_PAGER="" AWS_CLI_AUTO_PROMPT=off
export AWS_REGION="${AWS_REGION:-af-south-1}"
export AWS_DEFAULT_REGION="$AWS_REGION"
export PROJECT_DIR="${PROJECT_DIR:-$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)}"
export PYTHON="${PYTHON:-/tmp/ouija-phase1-venv/bin/python}"
export INGEST_FN=ouija-ingest-fn TABLE_NAME=ouija-incidents
export LOG_GROUP=OuijaStack-VictimLogs7DD71676-xfj3iQkBrnkN
export INGEST_LOG_GROUP=OuijaStack-IngestLogs7327CBDC-GQ4pzn7kfACy
export POLICY_NAME=Task0-Temporary-DynamoDB-Write-Deny
export ALARM_NAME=Ouija-PersistenceRetryExhausted
cd "$PROJECT_DIR"
# shellcheck source=lib-phase-common.sh
source "$PROJECT_DIR/task0-evidence/lib-phase-common.sh"
EVIDENCE_ROOT="$PROJECT_DIR/task0-evidence"
if [[ "$SMOKE_TEST" == true ]]; then
  EVIDENCE_DIR=$(mktemp -d "$EVIDENCE_ROOT/phase3-smoke-XXXXXX")
else
  EVIDENCE_DIR="$EVIDENCE_ROOT/phase3"
fi
mkdir -p "$EVIDENCE_DIR"
export EVIDENCE_ROOT EVIDENCE_DIR
printf 'Evidence directory: %s\n' "$EVIDENCE_DIR"
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
ROLE_ARN=$(aws lambda get-function-configuration --function-name "$INGEST_FN" --query Role --output text)
ROLE_NAME="${ROLE_ARN##*/}"
TABLE_ARN=$(aws dynamodb describe-table --table-name "$TABLE_NAME" --query Table.TableArn --output text)

remove_deny() {
  local attached
  attached=$(aws iam list-role-policies --role-name "$ROLE_NAME" --query "contains(PolicyNames, '$POLICY_NAME')" --output text)
  if [[ "$attached" == True ]]; then
    aws iam delete-role-policy --role-name "$ROLE_NAME" --policy-name "$POLICY_NAME"
    printf 'Temporary DynamoDB deny removed.\n'
  fi
}
cleanup() {
  local status=$?
  trap - EXIT
  set +e
  remove_deny
  printf 'Cleanup status=%s; original exit=%s\n' "$?" "$status"
  exit "$status"
}
trap cleanup EXIT
trap 'printf "ERROR: Phase 3 failed near line %s (exit %s).\n" "$LINENO" "$?" >&2' ERR


require_dlq_state detached
printf '{"Version":"2012-10-17","Statement":[{"Sid":"Task0TemporaryDynamoDBWriteBlock","Effect":"Deny","Action":["dynamodb:PutItem","dynamodb:UpdateItem"],"Resource":"%s"}]}\n' "$TABLE_ARN" > "$EVIDENCE_DIR/deny-policy.json"
[[ $(aws iam list-role-policies --role-name "$ROLE_NAME" --query "contains(PolicyNames, '$POLICY_NAME')" --output text) == False ]]
aws iam put-role-policy --role-name "$ROLE_NAME" --policy-name "$POLICY_NAME" --policy-document "file://$EVIDENCE_DIR/deny-policy.json"
aws iam get-role-policy --role-name "$ROLE_NAME" --policy-name "$POLICY_NAME" --query PolicyDocument --output json > "$EVIDENCE_DIR/deny-applied.json"
wait_for_iam_settle attachment
CANDIDATE_START_MS=$(date -u +%s%3N)
publish_run "$RUN_LABEL_B" "$EVENT_COUNT" candidate-b-publisher.json
RUN_INFO_CANDIDATE="$RUN_INFO" RUN_ID_CANDIDATE="$RUN_ID" LOG_STREAM_CANDIDATE="$LOG_STREAM"
printf '%s\n' "$RUN_ID" > "$EVIDENCE_DIR/candidate-b-run-id.txt"
cp "$RUN_INFO" "$EVIDENCE_DIR/candidate-b-run-info.json"
manifest=$("$PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1]))["manifest"])' "$RUN_INFO")
cp "$manifest" "$EVIDENCE_DIR/candidate-b-expected-events.csv"
wait_for_source_count "$LOG_GROUP" "$LOG_STREAM" "$EVENT_COUNT"
set_expected_exhaustions
wait_retries
require_access_denied "$CANDIDATE_START_MS" "$EVIDENCE_DIR/access-denied.json"
printf 'Retry cycle quiet; collecting metric and alarm evidence.\n'
START_EPOCH=$((CANDIDATE_START_MS/1000-60))
END_EPOCH=$(($(date -u +%s)+120))
EXPECTED_METRIC_SUM=$EXPECTED_EXHAUSTION_COUNT
for ((attempt = 1; attempt <= ALARM_ATTEMPTS; attempt++)); do
  aws cloudwatch get-metric-statistics --namespace Ouija/Ingestion --metric-name PersistenceRetryExhausted --dimensions Name=FunctionName,Value="$INGEST_FN" --start-time "$START_EPOCH" --end-time "$END_EPOCH" --period 60 --statistics Sum --output json > "$EVIDENCE_DIR/persistence-exhaustion-metric.json"
  metric_sum=$("$PYTHON" -c 'import json,sys; print(sum(int(x["Sum"]) for x in json.load(open(sys.argv[1]))["Datapoints"]))' "$EVIDENCE_DIR/persistence-exhaustion-metric.json")
  aws cloudwatch describe-alarms --alarm-names "$ALARM_NAME" --output json > "$EVIDENCE_DIR/alarm-after-failure.json"
  state=$("$PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1]))["MetricAlarms"][0]["StateValue"])' "$EVIDENCE_DIR/alarm-after-failure.json")
  printf 'Metric sum=%s; alarm state=%s\n' "$metric_sum" "$state"
  if (( metric_sum >= EXPECTED_METRIC_SUM )) && [[ "$state" == ALARM ]]; then
    break
  fi
  # A 60-second alarm can return to OK before retries finish. Accept only a
  # timestamped OK-to-ALARM transition during this candidate's measured window.
  if (( metric_sum >= EXPECTED_METRIC_SUM )); then
    aws cloudwatch describe-alarm-history --alarm-name "$ALARM_NAME" \
      --history-item-type StateUpdate --start-date "$START_EPOCH" \
      --end-date "$END_EPOCH" --output json > "$EVIDENCE_DIR/alarm-history.json"
    if "$PYTHON" - "$EVIDENCE_DIR/alarm-history.json" <<'PY'
import json,sys
for item in json.load(open(sys.argv[1])).get('AlarmHistoryItems',[]):
    if item.get('HistorySummary') == 'Alarm updated from OK to ALARM':
        print(item['Timestamp'])
        raise SystemExit(0)
raise SystemExit(1)
PY
    then
      printf 'Candidate window contains a verified OK-to-ALARM transition.\n'
      state=ALARM
      break
    fi
  fi
  sleep "$POLL_INTERVAL_SECONDS"
done
(( metric_sum >= EXPECTED_METRIC_SUM )) && [[ "$state" == ALARM ]] || { printf 'Metric or alarm did not fire.\n' >&2; exit 1; }
RECOVERY_START_MS=$(date -u +%s%3N)
remove_deny
wait_for_iam_settle removal
publish_run "$RUN_LABEL_B-healthy-canary" 1 healthy-canary-publisher.json
reconcile_to "$EVIDENCE_DIR/candidate-b-healthy-canary.json" 1
export RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE"
"$PYTHON" reconcile_task0_run.py --details > "$EVIDENCE_DIR/before-recovery.json"
export RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE" "$PYTHON" recover_task0_missing.py > "$EVIDENCE_DIR/recovery-dry-run.log"
cat "$EVIDENCE_DIR/recovery-dry-run.log"
export RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE" "$PYTHON" recover_task0_missing.py --execute > "$EVIDENCE_DIR/recovery-execute.log"
cat "$EVIDENCE_DIR/recovery-execute.log"
export RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE"
reconcile_to "$EVIDENCE_DIR/after-recovery.json" "$EVENT_COUNT"
RECOVERY_END_MS=$(date -u +%s%3N)
"$PYTHON" - "$EVIDENCE_DIR" "$RECOVERY_START_MS" "$RECOVERY_END_MS" "$EVENT_COUNT" <<'PY'
import json,sys,pathlib
p=pathlib.Path(sys.argv[1])
r=json.load(open(p/'after-recovery.json'))
assert r['persistedUniqueEvents']==int(sys.argv[4]),r
print(json.dumps({k:r[k] for k in ('runId','sourceEvents','persistedUniqueEvents','persistedEventOccurrences','missingCount','duplicateIdCount','wrongGroupCount')},indent=2))
print('Recovery elapsed seconds:',(int(sys.argv[3])-int(sys.argv[2]))/1000)
PY
aws dynamodb describe-table --table-name "$TABLE_NAME" --query Table.TableStatus --output text
printf 'Phase 3 metric, alarm, and manual recovery completed. Evidence: %s\n' "$EVIDENCE_DIR"
