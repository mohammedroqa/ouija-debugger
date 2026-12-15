#!/usr/bin/env bash
# Task 0 Phase 2: Candidate A failure injection, DLQ replay, and reconciliation.
set -Eeuo pipefail
export AWS_PAGER="" AWS_CLI_AUTO_PROMPT=off
export AWS_REGION="${AWS_REGION:-af-south-1}"
export AWS_DEFAULT_REGION="$AWS_REGION"
export PROJECT_DIR="${PROJECT_DIR:-/home/overdev/Downloads/ouija-debugger}"
export PYTHON="${PYTHON:-/tmp/ouija-phase1-venv/bin/python}"
export INGEST_FN=ouija-ingest-fn TABLE_NAME=ouija-incidents
export LOG_GROUP=OuijaStack-VictimLogs7DD71676-xfj3iQkBrnkN
export INGEST_LOG_GROUP=OuijaStack-IngestLogs7327CBDC-GQ4pzn7kfACy
export POLICY_NAME=Task0-Temporary-DynamoDB-Write-Deny
export QUEUE_URL="${QUEUE_URL:-https://sqs.af-south-1.amazonaws.com/321604617694/ouija-ingest-dlq}"
cd "$PROJECT_DIR"
EVIDENCE_DIR="$PROJECT_DIR/task0-evidence/phase2"
mkdir -p "$EVIDENCE_DIR"
export EVIDENCE_ROOT="$PROJECT_DIR/task0-evidence"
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
trap 'printf "ERROR: Phase 2 failed near line %s (exit %s).\n" "$LINENO" "$?" >&2' ERR

load_run() {
  local label=$1 count=$2
  RUN_INFO=$("$PYTHON" - "$label" "$count" <<'PY'
import glob,json,os,sys
label,count=sys.argv[1],int(sys.argv[2])
valid=[]
for path in glob.glob(os.path.expanduser('~/{}-*-run-info.json'.format(label))):
  try:
    data=json.load(open(path))
    if data.get('runId','').startswith(label+'-') and data.get('expectedEvents')==count and data.get('publishedEvents')==count:
      valid.append(path)
  except (OSError,ValueError,TypeError): pass
if not valid: raise SystemExit('No complete run info found')
print(max(valid,key=os.path.getmtime))
PY
)
  RUN_ID=$("$PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1]))["runId"])' "$RUN_INFO")
  LOG_STREAM=$("$PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1]))["logStream"])' "$RUN_INFO")
  printf 'Run ID: %s\nRun info: %s\n' "$RUN_ID" "$RUN_INFO"
}
publish_run() {
  local label=$1 count=$2
  TOTAL_EVENTS="$count" RUN_LABEL="$label" "$PYTHON" publish_task0_events.py > "$EVIDENCE_DIR/$label-publisher.json"
  cat "$EVIDENCE_DIR/$label-publisher.json"
  load_run "$label" "$count"
}

reconcile_to() {
  local destination=$1 expected=$2
  for attempt in {1..72}; do
    RUN_ID="$RUN_ID" LOG_STREAM="$LOG_STREAM" "$PYTHON" reconcile_task0_run.py --details > "$destination"
    if "$PYTHON" - "$destination" "$expected" <<'PY'
import json,sys
r=json.load(open(sys.argv[1]))
assert r['sourceEvents']==int(sys.argv[2]),r
assert r['missingCount']==0,r
assert r['duplicateIdCount']==0,r
assert r['wrongGroupCount']==0,r
PY
      then return 0
    fi
    sleep 10
  done
  return 1
}
wait_retries() {
  local current previous=-1 stable=0
  for attempt in {1..48}; do
    current=$("$PYTHON" "$EVIDENCE_ROOT/count-retry-exhaustions.py" "$CANDIDATE_START_MS") || { current=0; stable=0; }
    [[ "$current" =~ ^[0-9]+$ ]] || return 1
    if ((current==0)); then stable=0
    elif [[ "$current" == "$previous" ]]; then stable=$((stable+1))
    else stable=0; previous=$current
    fi
    printf 'Exhausted invocations=%s stable_checks=%s\n' "$current" "$stable"
    if ((current>0 && stable>=8)); then return 0; fi
    sleep 15
  done
  return 1
}

printf '{"Version":"2012-10-17","Statement":[{"Sid":"Task0TemporaryDynamoDBWriteBlock","Effect":"Deny","Action":["dynamodb:PutItem","dynamodb:UpdateItem"],"Resource":"%s"}]}\n' "$TABLE_ARN" > "$EVIDENCE_DIR/deny-policy.json"
[[ $(aws iam list-role-policies --role-name "$ROLE_NAME" --query "contains(PolicyNames, '$POLICY_NAME')" --output text) == False ]]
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
printf 'Waiting for IAM propagation.\n'
sleep 60
CANDIDATE_START_MS=$(date -u +%s%3N)
publish_run task0-a 10000
RUN_INFO_CANDIDATE="$RUN_INFO" RUN_ID_CANDIDATE="$RUN_ID" LOG_STREAM_CANDIDATE="$LOG_STREAM"
printf '%s\n' "$RUN_ID" > "$EVIDENCE_DIR/candidate-a-run-id.txt"
cp "$RUN_INFO" "$EVIDENCE_DIR/candidate-a-run-info.json"
manifest=$("$PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1]))["manifest"])' "$RUN_INFO")
cp "$manifest" "$EVIDENCE_DIR/candidate-a-expected-events.csv"
wait_retries
printf 'Waiting for retained messages to reach the DLQ.\n'
for attempt in {1..40}; do
  aws sqs get-queue-attributes --queue-url "$QUEUE_URL" --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible --output json > "$EVIDENCE_DIR/queue-before-replay.json"
  count=$("$PYTHON" -c 'import json,sys; print(int(json.load(open(sys.argv[1]))["Attributes"]["ApproximateNumberOfMessages"]))' "$EVIDENCE_DIR/queue-before-replay.json")
  ((count>0)) && break
  sleep 15
done
((count>0)) || { printf 'No DLQ messages arrived.\n' >&2; exit 1; }
cat "$EVIDENCE_DIR/queue-before-replay.json"
RECOVERY_START_MS=$(date -u +%s%3N)
remove_deny
printf 'Waiting for deny removal before healthy canary and replay.\n'
sleep 60
publish_run task0-a-healthy-canary 1
reconcile_to "$EVIDENCE_DIR/healthy-canary-reconciliation.json" 1
cp "$EVIDENCE_DIR/healthy-canary-reconciliation.json" "$EVIDENCE_DIR/candidate-a-healthy-canary.json"
RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE" RUN_INFO="$RUN_INFO_CANDIDATE" "$PYTHON" reconcile_task0_run.py --details > "$EVIDENCE_DIR/before-replay.json"
START_EPOCH=$((CANDIDATE_START_MS/1000-60))
END_EPOCH=$(($(date -u +%s)+120))
aws cloudwatch get-metric-statistics --namespace AWS/Lambda --metric-name DeadLetterErrors --dimensions Name=FunctionName,Value="$INGEST_FN" --start-time "$START_EPOCH" --end-time "$END_EPOCH" --period 60 --statistics Sum --output json > "$EVIDENCE_DIR/dead-letter-errors.json"
RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE" "$PYTHON" replay_task0_dlq.py > "$EVIDENCE_DIR/replay.log" 2>&1
cat "$EVIDENCE_DIR/replay.log"
RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE"
reconcile_to "$EVIDENCE_DIR/after-replay.json" 10000
aws sqs get-queue-attributes --queue-url "$QUEUE_URL" --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible --output json > "$EVIDENCE_DIR/queue-after-replay.json"
RECOVERY_END_MS=$(date -u +%s%3N)
"$PYTHON" - "$EVIDENCE_DIR" "$RECOVERY_START_MS" "$RECOVERY_END_MS" <<'PY'
import json,sys,pathlib
p=pathlib.Path(sys.argv[1])
r=json.load(open(p/'after-replay.json'))
assert r['persistedUniqueEvents']==10000,r
print(json.dumps({k:r[k] for k in ('runId','sourceEvents','persistedUniqueEvents','persistedEventOccurrences','missingCount','duplicateIdCount','wrongGroupCount')},indent=2))
print('Recovery elapsed seconds:',(int(sys.argv[3])-int(sys.argv[2]))/1000)
PY
aws dynamodb describe-table --table-name "$TABLE_NAME" --query Table.TableStatus --output text
printf 'Phase 2 completed. Evidence: %s\n' "$EVIDENCE_DIR"
