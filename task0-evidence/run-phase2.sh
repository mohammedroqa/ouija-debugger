#!/usr/bin/env bash
# Task 0 Phase 2: Candidate A failure injection, DLQ replay, and reconciliation.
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
export QUEUE_URL="${QUEUE_URL:-}"
cd "$PROJECT_DIR"
# shellcheck source=lib-phase-common.sh
source "$PROJECT_DIR/task0-evidence/lib-phase-common.sh"
EVIDENCE_ROOT="$PROJECT_DIR/task0-evidence"
if [[ "$SMOKE_TEST" == true ]]; then
  EVIDENCE_DIR=$(mktemp -d "$EVIDENCE_ROOT/phase2-smoke-XXXXXX")
else
  EVIDENCE_DIR="$EVIDENCE_ROOT/phase2"
fi
mkdir -p "$EVIDENCE_DIR"
export EVIDENCE_ROOT EVIDENCE_DIR
printf 'Evidence directory: %s\n' "$EVIDENCE_DIR"
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
export QUEUE_URL="${QUEUE_URL:-https://sqs.$AWS_REGION.amazonaws.com/$ACCOUNT_ID/ouija-ingest-dlq}"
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
trap 'printf "ERROR: Phase 2 failed near line %s (exit %s).\n" "$LINENO" "$?" >&2' ERR


printf '{"Version":"2012-10-17","Statement":[{"Sid":"Task0TemporaryDynamoDBWriteBlock","Effect":"Deny","Action":["dynamodb:PutItem","dynamodb:UpdateItem"],"Resource":"%s"}]}\n' "$TABLE_ARN" > "$EVIDENCE_DIR/deny-policy.json"
[[ $(aws iam list-role-policies --role-name "$ROLE_NAME" --query "contains(PolicyNames, '$POLICY_NAME')" --output text) == False ]]
require_dlq_state attached
aws lambda get-function-configuration --function-name "$INGEST_FN" --query '{CodeSha256:CodeSha256,LastModified:LastModified,DeadLetterConfig:DeadLetterConfig}' --output json | tee "$EVIDENCE_DIR/lambda-before.json"
aws sqs get-queue-attributes --queue-url "$QUEUE_URL" --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible --output json | tee "$EVIDENCE_DIR/queue-before-run.json"
"$PYTHON" - "$EVIDENCE_DIR/queue-before-run.json" <<'PY'
import json,sys
attributes=json.load(open(sys.argv[1])).get('Attributes',{})
counts={name:int(attributes.get(name,'0')) for name in ('ApproximateNumberOfMessages','ApproximateNumberOfMessagesNotVisible')}
if any(counts.values()):
    raise SystemExit(
        'The DLQ must be empty before starting a new candidate run; retained or in-flight '
        f'messages found: {counts}. Recover unrelated retained payloads using their own run IDs; '
        'do not delete them. Wait for in-flight messages to settle and verify the queue is empty.'
    )
PY
aws iam put-role-policy --role-name "$ROLE_NAME" --policy-name "$POLICY_NAME" --policy-document "file://$EVIDENCE_DIR/deny-policy.json"
aws iam get-role-policy --role-name "$ROLE_NAME" --policy-name "$POLICY_NAME" --query PolicyDocument --output json > "$EVIDENCE_DIR/deny-applied.json"
wait_for_iam_settle attachment
CANDIDATE_START_MS=$(date -u +%s%3N)
publish_run "$RUN_LABEL_A" "$EVENT_COUNT" candidate-a-publisher.json
RUN_INFO_CANDIDATE="$RUN_INFO" RUN_ID_CANDIDATE="$RUN_ID" LOG_STREAM_CANDIDATE="$LOG_STREAM"
printf '%s\n' "$RUN_ID" > "$EVIDENCE_DIR/candidate-a-run-id.txt"
cp "$RUN_INFO" "$EVIDENCE_DIR/candidate-a-run-info.json"
manifest=$("$PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1]))["manifest"])' "$RUN_INFO")
cp "$manifest" "$EVIDENCE_DIR/candidate-a-expected-events.csv"
wait_for_source_count "$LOG_GROUP" "$LOG_STREAM" "$EVENT_COUNT"
set_expected_exhaustions
EXPECTED_DLQ_MESSAGES=$(( (EVENT_COUNT + 499) / 500 ))
printf 'Waiting for %s expected exhaustion records and %s DLQ messages.\n' \
  "$EXPECTED_EXHAUSTION_COUNT" "$EXPECTED_DLQ_MESSAGES"
for ((attempt = 1; attempt <= DLQ_WAIT_ATTEMPTS; attempt++)); do
  current=$("$PYTHON" "$EVIDENCE_ROOT/count-retry-exhaustions.py" "$CANDIDATE_START_MS")
  [[ "$current" =~ ^[0-9]+$ ]] || { printf 'Invalid exhaustion count.\n' >&2; exit 1; }
  aws sqs get-queue-attributes --queue-url "$QUEUE_URL" --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible --output json > "$EVIDENCE_DIR/queue-before-replay.json"
  count=$("$PYTHON" -c 'import json,sys; print(int(json.load(open(sys.argv[1]))["Attributes"]["ApproximateNumberOfMessages"]))' "$EVIDENCE_DIR/queue-before-replay.json")
  printf 'DLQ readiness: batches=%s/%s; messages=%s/%s; attempt=%s/%s.\n' \
    "$current" "$EXPECTED_EXHAUSTION_COUNT" "$count" "$EXPECTED_DLQ_MESSAGES" "$attempt" "$DLQ_WAIT_ATTEMPTS"
  if (( current >= EXPECTED_EXHAUSTION_COUNT && count >= EXPECTED_DLQ_MESSAGES )); then
    break
  fi
  sleep "$POLL_INTERVAL_SECONDS"
done
(( current >= EXPECTED_EXHAUSTION_COUNT && count >= EXPECTED_DLQ_MESSAGES )) || {
  printf 'Retry/DLQ delivery did not complete; leaving messages retained for inspection.\n' >&2
  exit 1
}
require_access_denied "$CANDIDATE_START_MS" "$EVIDENCE_DIR/access-denied.json"
cat "$EVIDENCE_DIR/queue-before-replay.json"
RECOVERY_START_MS=$(date -u +%s%3N)
remove_deny
wait_for_iam_settle removal
publish_run "$RUN_LABEL_A-healthy-canary" 1 healthy-canary-publisher.json
reconcile_to "$EVIDENCE_DIR/healthy-canary-reconciliation.json" 1
cp "$EVIDENCE_DIR/healthy-canary-reconciliation.json" "$EVIDENCE_DIR/candidate-a-healthy-canary.json"
RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE" RUN_INFO="$RUN_INFO_CANDIDATE" "$PYTHON" reconcile_task0_run.py --details > "$EVIDENCE_DIR/before-replay.json"
START_EPOCH=$((CANDIDATE_START_MS/1000-60))
END_EPOCH=$(($(date -u +%s)+120))
aws cloudwatch get-metric-statistics --namespace AWS/Lambda --metric-name DeadLetterErrors --dimensions Name=FunctionName,Value="$INGEST_FN" --start-time "$START_EPOCH" --end-time "$END_EPOCH" --period 60 --statistics Sum --output json > "$EVIDENCE_DIR/dead-letter-errors.json"
RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE" "$PYTHON" replay_task0_dlq.py > "$EVIDENCE_DIR/replay.log" 2>&1
cat "$EVIDENCE_DIR/replay.log"
# Drain messages that became visible after the first replay pass, without
# repeating the intentional duplicate challenge.
RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE" "$PYTHON" replay_task0_dlq.py --skip-duplicate-test > "$EVIDENCE_DIR/replay-drain.log" 2>&1
cat "$EVIDENCE_DIR/replay-drain.log"
RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE"
reconcile_to "$EVIDENCE_DIR/after-replay.json" "$EVENT_COUNT"
aws sqs get-queue-attributes --queue-url "$QUEUE_URL" --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible --output json > "$EVIDENCE_DIR/queue-after-replay.json"
RECOVERY_END_MS=$(date -u +%s%3N)
"$PYTHON" - "$EVIDENCE_DIR" "$RECOVERY_START_MS" "$RECOVERY_END_MS" "$EVENT_COUNT" <<'PY'
import json,sys,pathlib
p=pathlib.Path(sys.argv[1])
r=json.load(open(p/'after-replay.json'))
assert r['persistedUniqueEvents']==int(sys.argv[4]),r
print(json.dumps({k:r[k] for k in ('runId','sourceEvents','persistedUniqueEvents','persistedEventOccurrences','missingCount','duplicateIdCount','wrongGroupCount')},indent=2))
print('Recovery elapsed seconds:',(int(sys.argv[3])-int(sys.argv[2]))/1000)
PY
aws dynamodb describe-table --table-name "$TABLE_NAME" --query Table.TableStatus --output text
printf 'Phase 2 completed. Evidence: %s\n' "$EVIDENCE_DIR"
