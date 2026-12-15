#!/usr/bin/env bash
# Task 0 Phase 3: Candidate B metric, alarm, and manual recovery.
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
export ALARM_NAME=Ouija-PersistenceRetryExhausted
cd "$PROJECT_DIR"
EVIDENCE_DIR="$PROJECT_DIR/task0-evidence/phase3"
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
trap 'printf "ERROR: Phase 3 failed near line %s (exit %s).\n" "$LINENO" "$?" >&2' ERR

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

publish_run() {
  local label=$1 count=$2
  TOTAL_EVENTS="$count" RUN_LABEL="$label" "$PYTHON" publish_task0_events.py > "$EVIDENCE_DIR/$label-publisher.json"
  cat "$EVIDENCE_DIR/$label-publisher.json"
  load_run "$label" "$count"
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

[[ $(aws lambda get-function-configuration --function-name "$INGEST_FN" --query 'DeadLetterConfig.TargetArn' --output text) == None ]]
printf '{"Version":"2012-10-17","Statement":[{"Sid":"Task0TemporaryDynamoDBWriteBlock","Effect":"Deny","Action":["dynamodb:PutItem","dynamodb:UpdateItem"],"Resource":"%s"}]}\n' "$TABLE_ARN" > "$EVIDENCE_DIR/deny-policy.json"
[[ $(aws iam list-role-policies --role-name "$ROLE_NAME" --query "contains(PolicyNames, '$POLICY_NAME')" --output text) == False ]]
aws iam put-role-policy --role-name "$ROLE_NAME" --policy-name "$POLICY_NAME" --policy-document "file://$EVIDENCE_DIR/deny-policy.json"
aws iam get-role-policy --role-name "$ROLE_NAME" --policy-name "$POLICY_NAME" --query PolicyDocument --output json > "$EVIDENCE_DIR/deny-applied.json"
printf 'Waiting for IAM propagation.\n'
sleep 60
CANDIDATE_START_MS=$(date -u +%s%3N)
publish_run task0-b 10000
RUN_INFO_CANDIDATE="$RUN_INFO" RUN_ID_CANDIDATE="$RUN_ID" LOG_STREAM_CANDIDATE="$LOG_STREAM"
printf '%s\n' "$RUN_ID" > "$EVIDENCE_DIR/candidate-b-run-id.txt"
cp "$RUN_INFO" "$EVIDENCE_DIR/candidate-b-run-info.json"
manifest=$("$PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1]))["manifest"])' "$RUN_INFO")
cp "$manifest" "$EVIDENCE_DIR/candidate-b-expected-events.csv"
wait_retries
printf 'Retry cycle quiet; collecting metric and alarm evidence.\n'
START_EPOCH=$((CANDIDATE_START_MS/1000-60))
END_EPOCH=$(($(date -u +%s)+120))
for attempt in {1..12}; do
  aws cloudwatch get-metric-statistics --namespace Ouija/Ingestion --metric-name PersistenceRetryExhausted --dimensions Name=FunctionName,Value="$INGEST_FN" --start-time "$START_EPOCH" --end-time "$END_EPOCH" --period 60 --statistics Sum --output json > "$EVIDENCE_DIR/persistence-exhaustion-metric.json"
  metric_sum=$("$PYTHON" -c 'import json,sys; print(sum(x["Sum"] for x in json.load(open(sys.argv[1]))["Datapoints"]))' "$EVIDENCE_DIR/persistence-exhaustion-metric.json")
  aws cloudwatch describe-alarms --alarm-names "$ALARM_NAME" --output json > "$EVIDENCE_DIR/alarm-after-failure.json"
  state=$("$PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1]))["MetricAlarms"][0]["StateValue"])' "$EVIDENCE_DIR/alarm-after-failure.json")
  printf 'Metric sum=%s; alarm state=%s\n' "$metric_sum" "$state"
  if [[ "$metric_sum" != 0* && "$state" == ALARM ]]; then
    break
  fi
  # A 60-second alarm can return to OK before retries finish. Accept only a
  # timestamped OK-to-ALARM transition during this candidate's measured window.
  if [[ "$metric_sum" != 0* ]]; then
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
  sleep 15
done
[[ "$metric_sum" != 0* && "$state" == ALARM ]] || { printf 'Metric or alarm did not fire.\n' >&2; exit 1; }
RECOVERY_START_MS=$(date -u +%s%3N)
remove_deny
printf 'Waiting for deny removal before healthy canary and manual recovery.\n'
sleep 60
publish_run task0-b-healthy-canary 1
reconcile_to "$EVIDENCE_DIR/candidate-b-healthy-canary.json" 1
RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE"
"$PYTHON" reconcile_task0_run.py --details > "$EVIDENCE_DIR/before-recovery.json"
RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE" "$PYTHON" recover_task0_missing.py > "$EVIDENCE_DIR/recovery-dry-run.log"
cat "$EVIDENCE_DIR/recovery-dry-run.log"
RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE" "$PYTHON" recover_task0_missing.py --execute > "$EVIDENCE_DIR/recovery-execute.log"
cat "$EVIDENCE_DIR/recovery-execute.log"
RUN_ID="$RUN_ID_CANDIDATE" LOG_STREAM="$LOG_STREAM_CANDIDATE"
reconcile_to "$EVIDENCE_DIR/after-recovery.json" 10000
RECOVERY_END_MS=$(date -u +%s%3N)
"$PYTHON" - "$EVIDENCE_DIR" "$RECOVERY_START_MS" "$RECOVERY_END_MS" <<'PY'
import json,sys,pathlib
p=pathlib.Path(sys.argv[1])
r=json.load(open(p/'after-recovery.json'))
assert r['persistedUniqueEvents']==10000,r
print(json.dumps({k:r[k] for k in ('runId','sourceEvents','persistedUniqueEvents','persistedEventOccurrences','missingCount','duplicateIdCount','wrongGroupCount')},indent=2))
print('Recovery elapsed seconds:',(int(sys.argv[3])-int(sys.argv[2]))/1000)
PY
aws dynamodb describe-table --table-name "$TABLE_NAME" --query Table.TableStatus --output text
printf 'Phase 3 metric, alarm, and manual recovery completed. Evidence: %s\n' "$EVIDENCE_DIR"
