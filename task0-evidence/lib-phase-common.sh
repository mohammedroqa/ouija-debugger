#!/usr/bin/env bash
# Shared, bounded controls for Task 0 experiment runners. Source this file.
PHASE_COMMON_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PHASE_VALIDATOR="$PHASE_COMMON_DIR/phase_common.py"
: "${PYTHON:=python3}"
export PYTHON
# Check the actual paginated inline-policy list. A transient list-role-policies
# result must not skip cleanup or allow a second experiment to begin.
deny_is_attached() {
  if [[ -n "${PHASE_DENY_CHECK_COMMAND:-}" ]]; then
    "$PHASE_DENY_CHECK_COMMAND" "$ROLE_NAME" "$POLICY_NAME"
  else
    "$PYTHON" "$PHASE_VALIDATOR" deny-attached "$ROLE_NAME" "$POLICY_NAME"
  fi
}
require_deny_absent() {
  if deny_is_attached; then
    printf 'A temporary deny already exists; refusing to replace it.\n' >&2
    return 1
  fi
}

remove_temporary_deny() {
  if deny_is_attached; then
    aws iam delete-role-policy --role-name "$ROLE_NAME" --policy-name "$POLICY_NAME"
    printf 'Temporary DynamoDB deny removed.\n'
  fi
  # Read the list again after deletion; absence must be confirmed before the
  # runner publishes its healthy canary.
  if deny_is_attached; then
    printf 'Temporary DynamoDB deny still exists after cleanup.\n' >&2
    return 1
  fi
}
# Defaults retain the official 10,000-event workload and evidence identities.
# Polling is bounded and conservative: at most about 12 minutes for each wait.

EVENT_COUNT="${EVENT_COUNT:-10000}"
[[ "$EVENT_COUNT" =~ ^[1-9][0-9]*$ ]] || {
  printf 'EVENT_COUNT must be a positive integer; received %q.\n' "$EVENT_COUNT" >&2
  exit 2
}
POLL_INTERVAL_SECONDS="${POLL_INTERVAL_SECONDS:-5}"
RECONCILE_INTERVAL_SECONDS="${RECONCILE_INTERVAL_SECONDS:-5}"
# Keep a short propagation margin before a full failure workload. The healthy
# canary proves deny removal, so no fixed recovery sleep is needed.
IAM_SETTLE_SECONDS="${IAM_SETTLE_SECONDS:-15}"
RETRY_QUIET_CHECKS="${RETRY_QUIET_CHECKS:-2}"
RETRY_POLL_INTERVAL_SECONDS="${RETRY_POLL_INTERVAL_SECONDS:-5}"
RECONCILE_ATTEMPTS="${RECONCILE_ATTEMPTS:-144}"
RETRY_ATTEMPTS="${RETRY_ATTEMPTS:-144}"
DLQ_WAIT_ATTEMPTS="${DLQ_WAIT_ATTEMPTS:-120}"
ALARM_ATTEMPTS="${ALARM_ATTEMPTS:-24}"
# Calculated from each publisher's completed run record. Override only when
# the deployed handler or retry behavior differs from this tested configuration.
EXPECTED_EXHAUSTION_COUNT="${EXPECTED_EXHAUSTION_COUNT:--1}"
for setting in POLL_INTERVAL_SECONDS RECONCILE_INTERVAL_SECONDS IAM_SETTLE_SECONDS \
  RETRY_QUIET_CHECKS RETRY_POLL_INTERVAL_SECONDS RECONCILE_ATTEMPTS RETRY_ATTEMPTS \
  DLQ_WAIT_ATTEMPTS ALARM_ATTEMPTS; do
  [[ "${!setting}" =~ ^[0-9]+$ ]] || {
    printf '%s must be a nonnegative integer.\n' "$setting" >&2
    exit 2
  }
done
(( POLL_INTERVAL_SECONDS > 0 && RECONCILE_INTERVAL_SECONDS > 0 &&
   RETRY_QUIET_CHECKS > 0 && RETRY_POLL_INTERVAL_SECONDS > 0 &&
   RECONCILE_ATTEMPTS > 0 && RETRY_ATTEMPTS > 0 &&
   DLQ_WAIT_ATTEMPTS > 0 && ALARM_ATTEMPTS > 0 )) || {
  printf 'Polling intervals, quiet checks, and attempt limits must be positive.\n' >&2
  exit 2
}

if (( EVENT_COUNT == 10000 )); then
  RUN_PREFIX="${RUN_PREFIX:-task0}"
else
  # A smaller workload is a smoke test, never a replacement for final evidence.
  RUN_PREFIX="${RUN_PREFIX:-task0-smoke}"
  [[ "$RUN_PREFIX" == *smoke* ]] || {
    printf 'EVENT_COUNT=%s requires RUN_PREFIX containing "smoke".\n' "$EVENT_COUNT" >&2
    exit 2
  }
fi
RUN_LABEL_BASELINE="${RUN_PREFIX}-baseline"
RUN_LABEL_A="${RUN_PREFIX}-a"
RUN_LABEL_B="${RUN_PREFIX}-b"
SMOKE_TEST=false
[[ "$EVENT_COUNT" -ne 10000 || "$RUN_PREFIX" != task0 ]] && SMOKE_TEST=true
if [[ "$SMOKE_TEST" == true && "$RUN_PREFIX" != *smoke* ]]; then
  printf 'Smoke tests require RUN_PREFIX containing "smoke"; received %s.\n' "$RUN_PREFIX" >&2
  exit 2
fi
[[ "$EXPECTED_EXHAUSTION_COUNT" =~ ^-1$|^[0-9]+$ ]] || {
  printf 'EXPECTED_EXHAUSTION_COUNT must be a nonnegative integer.\n' >&2
  exit 2
}
printf 'Workload: %s events; run prefix: %s; smoke test: %s.\n' \
  "$EVENT_COUNT" "$RUN_PREFIX" "$SMOKE_TEST"

wait_for_iam_settle() {
  local operation=$1
  if (( IAM_SETTLE_SECONDS > 0 )); then
    printf 'Waiting %s seconds after IAM %s.\n' "$IAM_SETTLE_SECONDS" "$operation"
    sleep "$IAM_SETTLE_SECONDS"
  else
    printf 'IAM %s: using behavioral readiness checks, not a fixed sleep.\n' "$operation"
  fi
}

retry_is_quiet() {
  local current=$1 previous=$2 stable=$3
  if (( EXPECTED_EXHAUSTION_COUNT >= 0 )); then
    (( current >= EXPECTED_EXHAUSTION_COUNT && current == previous && stable + 1 >= RETRY_QUIET_CHECKS ))
  else
    (( current > 0 && current == previous && stable + 1 >= RETRY_QUIET_CHECKS ))
  fi
}

set_expected_exhaustions() {
  if (( EXPECTED_EXHAUSTION_COUNT >= 0 )); then
    :
  else
    EXPECTED_EXHAUSTION_COUNT=$("$PYTHON" "$PHASE_VALIDATOR" expected-exhaustions "$RUN_INFO")
  fi
  printf 'Expected persistence exhaustion records for this run: %s.\n' "$EXPECTED_EXHAUSTION_COUNT"
}

reconcile_is_complete() {
  local destination=$1 expected=$2
  "$PYTHON" "$PHASE_VALIDATOR" reconciliation "$destination" "$expected" 2>/dev/null
}

reconcile_to() {
  local destination=$1 expected=$2
  for ((attempt = 1; attempt <= RECONCILE_ATTEMPTS; attempt++)); do
    if RUN_ID="$RUN_ID" LOG_STREAM="$LOG_STREAM" "$PYTHON" reconcile_task0_run.py --details > "$destination" &&
      reconcile_is_complete "$destination" "$expected"; then
      printf 'Reconciliation complete on attempt %s: %s source events.\n' "$attempt" "$expected"
      return 0
    fi
    printf 'Reconciliation pending: attempt %s/%s; waiting for propagation or recovery.\n' "$attempt" "$RECONCILE_ATTEMPTS"
    sleep "$RECONCILE_INTERVAL_SECONDS"
  done
  printf 'Reconciliation did not complete; inspect %s.\n' "$destination" >&2
  return 1
}

wait_retries() {
  local current previous=-1 stable=0
  for ((attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++)); do
    if ! current=$("$PYTHON" "$EVIDENCE_ROOT/count-retry-exhaustions.py" "$CANDIDATE_START_MS"); then
      current=0
      stable=0
    fi
    [[ "$current" =~ ^[0-9]+$ ]] || return 1
    if (( current == 0 )); then
      stable=0
    elif [[ "$current" == "$previous" ]]; then
      stable=$((stable + 1))
    else
      stable=0
      previous=$current
    fi
    printf 'Exhausted invocations=%s/%s stable_checks=%s\n' "$current" "$EXPECTED_EXHAUSTION_COUNT" "$stable"
    if retry_is_quiet "$current" "$previous" "$stable"; then
      return 0
    fi
    sleep "$RETRY_POLL_INTERVAL_SECONDS"
  done
  printf 'Retry exhaustion did not settle within %s attempts.\n' "$RETRY_ATTEMPTS" >&2
  return 1
}

wait_for_source_count() {
  local log_group=$1 stream=$2 expected=$3
  for ((attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++)); do
    if "$PYTHON" "$PHASE_VALIDATOR" source-count \
      "$log_group" "$stream" "$expected"; then
      printf 'Observed all %s source events on attempt %s.\n' "$expected" "$attempt"
      return 0
    fi
    printf 'Source event count pending: attempt %s/%s.\n' "$attempt" "$RETRY_ATTEMPTS"
    sleep "$POLL_INTERVAL_SECONDS"
  done
  printf 'Did not observe exactly %s source events in %s/%s.\n' \
    "$expected" "$log_group" "$stream" >&2
  return 1
}

require_access_denied() {
  local start_ms=$1 destination=$2
  "$PYTHON" "$PHASE_VALIDATOR" wait-access-denied \
    "$start_ms" "$destination" "$INGEST_LOG_GROUP" "$POLL_INTERVAL_SECONDS" "$RETRY_ATTEMPTS"
}

load_published_run() {
  local publisher_log=$1 expected=$2
  local record output
  if ! output=$("$PYTHON" "$PHASE_VALIDATOR" published-log \
    "$publisher_log" "$expected"); then
    printf 'Publisher did not produce a complete, valid run record: %s\n' "$publisher_log" >&2
    return 1
  fi
  mapfile -t record <<< "$output"
  RUN_INFO="${record[0]}"
  RUN_ID="${record[1]}"
  LOG_STREAM="${record[2]}"
  printf 'Run ID: %s\nRun info: %s\n' "$RUN_ID" "$RUN_INFO"
}

publish_run() {
  local label=$1 count=$2 file=$3
  TOTAL_EVENTS="$count" RUN_LABEL="$label" "$PYTHON" publish_task0_events.py > "$EVIDENCE_DIR/$file"
  cat "$EVIDENCE_DIR/$file"
  load_published_run "$EVIDENCE_DIR/$file" "$count"
}

require_dlq_state() {
  local expected=$1
  local actual
  actual=$(aws lambda get-function-configuration --function-name "$INGEST_FN" \
    --query 'DeadLetterConfig.TargetArn' --output text)
  if [[ "$expected" == attached ]]; then
    [[ "$actual" != None && -n "$actual" ]] || {
      printf 'Candidate A requires an attached Lambda DLQ; observed %s.\n' "$actual" >&2
      exit 1
    }
    printf 'Verified Lambda DLQ target: %s\n' "$actual"
  else
    [[ "$actual" == None ]] || {
      printf 'Candidate B requires a detached Lambda DLQ; observed %s.\n' "$actual" >&2
      exit 1
    }
    printf 'Verified Lambda DLQ is detached.\n'
  fi
}
