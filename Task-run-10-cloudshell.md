# Ouija Debugger Task 0: 100-Event CloudShell Development Runbook

This faster scenario follows `Task-run-final-cloudshell.md`: baseline, Candidate A, and Candidate B each publish **100 events**, while deployment, failure, recovery, reconciliation, and packaging safeguards remain intact.

> **Use an isolated test account, not production.** Scripts temporarily deny DynamoDB writes and change the Lambda DLQ configuration. Run one experiment at a time and keep CloudShell open until cleanup finishes.
>
> **Scope:** 100-event failure runs are smoke tests, not the official 10,000-event final baseline. Reuse an unchanged final evidence set for the final decision. Never label 100-event results as official 10,000-event results.
>
> **Region:** `af-south-1`; stack: `OuijaStack`; Python: `python3` with `boto3` and CRT support.

## 1. Safe time-saving strategy

- Deploy only when source or infrastructure changed. `generate-baseline.sh` prepares the environment; it does not run the failure experiment.
- Do not rerun final 10,000-event experiments when saved source, deployment, and reconciliation evidence remain valid.
- Reuse healthy latency samples when handler code and deployment have not changed. Never repeat measurements to seek a passing result.
- Keep exact run IDs, deny cleanup, retry completion, DLQ readiness, healthy canaries, and final event-level reconciliation.
- Do not skip invocation evidence during a new failure run. It distinguishes persistence failure from events still arriving.
- Do not run phases in parallel: Candidates A and B require different DLQ configurations.

Expected 100-event behavior: three exhaustion records, one Candidate A DLQ message, and a Candidate B metric sum of three, assuming 500-event publisher batches and three asynchronous attempts.

## 2. Prepare CloudShell and the repository

CloudShell supplies console-session credentials. Do not run `aws login` inside CloudShell.

```bash
export PROJECT_DIR="$HOME/ouija-debugger"
if [[ ! -d "$PROJECT_DIR/.git" ]]; then
  git clone https://github.com/mohammedroqa/ouija-debugger.git "$PROJECT_DIR"
fi
cd "$PROJECT_DIR"
git pull --ff-only origin main

export AWS_REGION=af-south-1
export AWS_DEFAULT_REGION="$AWS_REGION"
export AWS_PAGER=""
export AWS_CLI_AUTO_PROMPT=off
export INGEST_FN=ouija-ingest-fn
export TABLE_NAME=ouija-incidents
export POLICY_NAME=Task0-Temporary-DynamoDB-Write-Deny
export ALARM_NAME=Ouija-PersistenceRetryExhausted
export STACK_NAME=OuijaStack
aws sts get-caller-identity --region "$AWS_REGION"

# Isolate SDK dependencies instead of modifying system Python packages.
if [[ ! -x /tmp/ouija-phase1-venv/bin/python ]]; then
  python3 -m venv /tmp/ouija-phase1-venv
fi
/tmp/ouija-phase1-venv/bin/pip install 'boto3[crt]' 'botocore[crt]'
export PYTHON=/tmp/ouija-phase1-venv/bin/python
"$PYTHON" -c 'import boto3, awscrt; print("AWS Python dependencies ready")'
```

Resolve live resource names rather than assuming log-group names:

```bash
export ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
export ROLE_ARN="$(aws lambda get-function-configuration --function-name "$INGEST_FN" --region "$AWS_REGION" --query Role --output text)"
export ROLE_NAME="${ROLE_ARN##*/}"
export LOG_GROUP="$(aws lambda get-function-configuration --function-name ouija-victim-fn --region "$AWS_REGION" --query LoggingConfig.LogGroup --output text)"
export INGEST_LOG_GROUP="$(aws lambda get-function-configuration --function-name "$INGEST_FN" --region "$AWS_REGION" --query LoggingConfig.LogGroup --output text)"
export TABLE_ARN="$(aws dynamodb describe-table --table-name "$TABLE_NAME" --region "$AWS_REGION" --query Table.TableArn --output text)"
export QUEUE_URL="https://sqs.$AWS_REGION.amazonaws.com/$ACCOUNT_ID/ouija-ingest-dlq"
export CDK_DEFAULT_REGION="$AWS_REGION"
export CDK_DEFAULT_ACCOUNT="$ACCOUNT_ID"
printf 'Account: %s\nSource: %s\nIngest: %s\nRole: %s\nTable: %s\n' \
  "$ACCOUNT_ID" "$LOG_GROUP" "$INGEST_LOG_GROUP" "$ROLE_NAME" "$TABLE_ARN"

for value in ACCOUNT_ID ROLE_NAME LOG_GROUP INGEST_LOG_GROUP TABLE_ARN QUEUE_URL; do
  [[ -n "${!value}" && "${!value}" != None ]] || {
    printf 'Unresolved resource: %s\n' "$value" >&2
    exit 1
  }
done
```

## 3. Build, deploy, and run setup smoke checks once

Skip `generate-baseline.sh` when the unchanged stack has already passed setup smoke checks. Do not skip deployment when source or infrastructure changed.

```bash
cd "$PROJECT_DIR"
npm ci
npm test
npm run build --workspaces --if-present
npm run synth -w infra -- --context enableIngestDlq=false

# Run this only for a new or changed environment.
chmod +x generate-baseline.sh
./generate-baseline.sh

# Safe initial configuration: Candidate B with the DLQ detached.
npm run deploy -w infra -- --require-approval never --context enableIngestDlq=false
aws lambda get-function-configuration --function-name "$INGEST_FN" \
  --region "$AWS_REGION" \
  --query '{State:State,LastUpdateStatus:LastUpdateStatus,CodeSha256:CodeSha256,DeadLetterConfig:DeadLetterConfig}'
aws iam list-role-policies --role-name "$ROLE_NAME" --query PolicyNames --output json
aws dynamodb describe-table --table-name "$TABLE_NAME" \
  --region "$AWS_REGION" --query Table.TableStatus --output text
aws sqs get-queue-attributes --queue-url "$QUEUE_URL" \
  --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible
```

The table must be `ACTIVE`, the temporary deny absent, and the DLQ empty. Never purge retained messages to satisfy the preflight.

## 4. Phase 1: 100-event unrecovered baseline

The runner checks a failure canary, publishes the baseline, waits for retries, reconciles source IDs, removes the deny, and checks a healthy canary. It intentionally leaves the baseline unrecovered.

```bash
cd "$PROJECT_DIR"
EVENT_COUNT=100 PYTHON="$PYTHON" task0-evidence/run-phase1.sh
export PHASE1_DIR="$(cat /tmp/ouija-phase1-current)"
"$PYTHON" - "$PHASE1_DIR/baseline-reconciliation.json" <<'PY'
import json, sys
report = json.load(open(sys.argv[1]))
assert report['sourceEvents'] == 100, report
assert report['missingCount'] == 100, report
print({key: report[key] for key in ('sourceEvents', 'persistedUniqueEvents', 'missingCount', 'duplicateIdCount', 'wrongGroupCount')})
PY
cat "$PHASE1_DIR/baseline-healthy-canary.json"
```


## 5. Phase 2: Candidate A, DLQ replay

Candidate A requires an attached DLQ. The runner waits for all expected failures and the single retained message before replaying.

```bash
cd "$PROJECT_DIR"
npm run deploy -w infra -- --require-approval never --context enableIngestDlq=true
EVENT_COUNT=100 PYTHON="$PYTHON" task0-evidence/run-phase2.sh
```

Inspect the latest smoke evidence, not the preserved final Phase 2 directory:

```bash
export PHASE2_SMOKE_DIR="$(find task0-evidence -maxdepth 1 -type d -name 'phase2-smoke-*' -printf '%T@ %p\n' | sort -n | tail -1 | cut -d' ' -f2-)"
"$PYTHON" - "$PHASE2_SMOKE_DIR/after-replay.json" <<'PY'
import json, sys
report = json.load(open(sys.argv[1]))
assert report['sourceEvents'] == 100, report
assert report['persistedUniqueEvents'] == 100, report
assert report['persistedEventOccurrences'] == 100, report
assert report['missingCount'] == 0, report
assert report['duplicateIdCount'] == 0, report
assert report['wrongGroupCount'] == 0, report
print({key: report[key] for key in ('sourceEvents', 'persistedUniqueEvents', 'missingCount', 'duplicateIdCount', 'wrongGroupCount')})
PY
aws sqs get-queue-attributes --queue-url "$QUEUE_URL" \
  --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible
```

Successful SQS deletion is not recovery proof. Final DynamoDB reconciliation must show all 100 source IDs exactly once in the correct groups.

## 6. Phase 3: Candidate B, alarm and manual recovery

Candidate B requires a detached DLQ. Create the alarm once, then reuse it on later runs. Supplying an operator email is optional; without it, SNS receipt remains unverified.

```bash
cd "$PROJECT_DIR"
npm run deploy -w infra -- --require-approval never --context enableIngestDlq=false
export SNS_TOPIC_ARN="$(aws sns create-topic --name ouija-ingestion-alerts --region "$AWS_REGION" --query TopicArn --output text)"

# Optional: set SNS_EMAIL to a real address and confirm its subscription email.
SNS_EMAIL="${SNS_EMAIL:-}"
if [[ -n "$SNS_EMAIL" ]]; then
  aws sns subscribe --topic-arn "$SNS_TOPIC_ARN" --protocol email \
    --notification-endpoint "$SNS_EMAIL" --region "$AWS_REGION"
fi
aws sns list-subscriptions-by-topic --topic-arn "$SNS_TOPIC_ARN" --region "$AWS_REGION" --output table

aws cloudwatch put-metric-alarm \
  --alarm-name "$ALARM_NAME" --namespace Ouija/Ingestion \
  --metric-name PersistenceRetryExhausted \
  --dimensions Name=FunctionName,Value="$INGEST_FN" \
  --statistic Sum --period 60 --threshold 1 \
  --comparison-operator GreaterThanOrEqualToThreshold \
  --evaluation-periods 1 --datapoints-to-alarm 1 \
  --treat-missing-data notBreaching --alarm-actions "$SNS_TOPIC_ARN" \
  --region "$AWS_REGION"

EVENT_COUNT=100 PYTHON="$PYTHON" task0-evidence/run-phase3.sh
```

Verify the latest Candidate B reconciliation:

```bash
export PHASE3_SMOKE_DIR="$(find task0-evidence -maxdepth 1 -type d -name 'phase3-smoke-*' -printf '%T@ %p\n' | sort -n | tail -1 | cut -d' ' -f2-)"
"$PYTHON" - "$PHASE3_SMOKE_DIR/after-recovery.json" <<'PY'
import json, sys
report = json.load(open(sys.argv[1]))
assert report['sourceEvents'] == 100, report
assert report['persistedUniqueEvents'] == 100, report
assert report['missingCount'] == 0, report
assert report['duplicateIdCount'] == 0, report
assert report['wrongGroupCount'] == 0, report
print({key: report[key] for key in ('sourceEvents', 'persistedUniqueEvents', 'missingCount', 'duplicateIdCount', 'wrongGroupCount')})
PY
```


## 7. Phase 4: comparison with evidence reuse

For a development-only comparison, reconcile the three 100-event runs into a separate directory. Do not mix them with final `phase4/` reports.

```bash
cd "$PROJECT_DIR"
export SMOKE_PHASE4_DIR="$PROJECT_DIR/task0-evidence/phase4-smoke"
export LOG_GROUP="${LOG_GROUP:-$(aws lambda get-function-configuration --function-name ouija-victim-fn --region "$AWS_REGION" --query LoggingConfig.LogGroup --output text)}"
export INGEST_LOG_GROUP="${INGEST_LOG_GROUP:-$(aws lambda get-function-configuration --function-name "$INGEST_FN" --region "$AWS_REGION" --query LoggingConfig.LogGroup --output text)}"
[[ -n "$LOG_GROUP" && "$LOG_GROUP" != None && -n "$INGEST_LOG_GROUP" && "$INGEST_LOG_GROUP" != None ]] || {
  printf 'Cannot reconcile smoke runs without the deployed log groups.\n' >&2
  exit 1
}
mkdir -p "$SMOKE_PHASE4_DIR"
for spec in baseline:baseline a:a b:b; do
  label=${spec%%:*}
  output=${spec##*:}
  run_info="$(python3 - "$label" <<'PY'
import glob, json, os, sys
label = sys.argv[1]
valid = []
for path in glob.glob(os.path.expanduser(f'~/task0-smoke-{label}-*-run-info.json')):
    try:
        data = json.load(open(path))
        if data['expectedEvents'] == 100 and data['publishedEvents'] == 100:
            valid.append(path)
    except (OSError, ValueError, TypeError):
        pass
if not valid:
    raise SystemExit(f'No complete 100-event run found for {label}')
print(max(valid, key=os.path.getmtime))
PY
)"
  export RUN_ID="$("$PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1]))["runId"])' "$run_info")"
  export LOG_STREAM="$RUN_ID"
  "$PYTHON" reconcile_task0_run.py --details > "$SMOKE_PHASE4_DIR/${output}-reconciliation.json"
done
```

### Reuse unchanged latency and cost evidence instead of rerunning it

**Read this before running section 9.** The generator copies `task0-evidence/phase4/measured-results.json` into the final report automatically; do not create or manually edit a blank `deliverables/final output 1.json`. `ALLOW_INCOMPLETE_EVIDENCE=true` permits only the explicitly documented open items: unverified SNS receipt, unavailable recovery elapsed time, and unavailable CI commit/run references. It does **not** fill missing baseline, recovery, latency, cost, run-ID, or decision fields.

A fresh clone does not include ignored final evidence. Choose **one** of these paths:

1. **Reuse a validated evidence archive:** upload and extract it into `$PROJECT_DIR`, then run the validation below. No AWS cost query or repeated measurement is needed.
2. **Generate final evidence:** complete Phase 4 and the measured-result/decision steps in `Task-run-final-cloudshell.md`, then return here. A 100-event smoke run is not a substitute for this final evidence.

The reusable evidence archive must include `task0-evidence/phase4/measured-results.json`, the three final reconciliations, both latency reports, duration and cost inputs, pricing inputs, and the Phase 3 alarm evidence. If any required file is missing, stop and use the second path rather than generating an incomplete ZIP.

```bash
cd "$PROJECT_DIR"
export PYTHON="${PYTHON:-$(command -v python3)}"
"$PYTHON" - <<'PY'
import json
from pathlib import Path
root = Path('task0-evidence')
required = [
    root / 'phase4/measured-results.json',
    root / 'phase4/baseline-final-reconciliation.json',
    root / 'phase4/a-final-reconciliation.json',
    root / 'phase4/b-final-reconciliation.json',
    root / 'phase4/latency-a-report.json',
    root / 'phase4/latency-b-report.json',
    root / 'phase4/latency-lambda-duration.json',
    root / 'phase4/cost-estimate.json',
    root / 'phase3/alarm-after-failure.json',
    root / 'phase3/alarm-history.json',
]
required += [root / 'phase4' / name for name in (
    'pricing-lambda-serverless.json', 'pricing-lambda-duration.json',
    'pricing-dynamodb-units.json', 'pricing-sqs-products.json',
    'pricing-cloudwatch-af-south-1-page1.json', 'pricing-sns-af-south-1.json',
)]
for path in required:
    if not path.is_file():
        raise SystemExit(f'Missing required evidence: {path}; complete Phase 4 first')
for name in ('latency-a-report.json', 'latency-b-report.json'):
    report = json.loads((root / 'phase4' / name).read_text())
    assert report['observations'] == 100, report
    print(name, report['runId'], 'maxMs=', report['maxMs'], 'passes=', report['maxMs'] < 2000)
for name in ('baseline-final-reconciliation.json', 'a-final-reconciliation.json', 'b-final-reconciliation.json'):
    report = json.loads((root / 'phase4' / name).read_text())
    print(name, report['runId'], report['sourceEvents'], report['persistedUniqueEvents'])
duration = json.loads((root / 'phase4/latency-lambda-duration.json').read_text())
points = duration.get('Datapoints', [])
assert len(points) == 1 and 0 < points[0].get('Average', 0) < 2000, duration
print('Reusing measured Lambda duration:', points[0])
PY
```

After validating the evidence, run the cost calculator only if you need to recalculate from those saved duration and pricing inputs. Do not replace them with an empty 15-minute CloudWatch window.

```bash
"$PYTHON" task0-evidence/calculate-phase4-cost.py
```

If no new healthy sample justifies a cost refresh, reuse the existing cost estimate and its documented duration. If a refresh is required, query the actual sample's time window; an empty `Datapoints` list is not a valid substitute. Pricing inputs may be reused when still valid; the calculator documents its assumptions and exclusions.

## 8. Safe state and final decision

A fresh clone does not contain ignored `task0-evidence/phase*/` or `deliverables/` files. Before packaging, upload and extract your validated evidence archive into `$PROJECT_DIR`, or complete the measurement steps in `Task-run-final-cloudshell.md`. A 100-event smoke run must not replace final 10,000-event evidence.

### 8.1 Check cleanup before creating more events

Run these from the repository root. Do not continue with failure injection or replay if the temporary deny is still attached.

```bash
cd "$PROJECT_DIR"
export AWS_REGION="${AWS_REGION:-af-south-1}"
export AWS_DEFAULT_REGION="$AWS_REGION"
export AWS_PAGER=""
export AWS_CLI_AUTO_PROMPT=off
export PYTHON="${PYTHON:-$(command -v python3)}"
export INGEST_FN="${INGEST_FN:-ouija-ingest-fn}"
export TABLE_NAME="${TABLE_NAME:-ouija-incidents}"
export POLICY_NAME="${POLICY_NAME:-Task0-Temporary-DynamoDB-Write-Deny}"

# Re-resolve required shell state if this section runs in a new CloudShell.
if [[ -z "${ROLE_NAME:-}" ]]; then
  ROLE_ARN="$(aws lambda get-function-configuration --function-name "$INGEST_FN" \
    --region "$AWS_REGION" --query Role --output text)"
  export ROLE_NAME="${ROLE_ARN##*/}"
fi
export LOG_GROUP="${LOG_GROUP:-$(aws lambda get-function-configuration --function-name ouija-victim-fn --region "$AWS_REGION" --query LoggingConfig.LogGroup --output text)}"
export INGEST_LOG_GROUP="${INGEST_LOG_GROUP:-$(aws lambda get-function-configuration --function-name "$INGEST_FN" --region "$AWS_REGION" --query LoggingConfig.LogGroup --output text)}"
if [[ -z "${QUEUE_URL:-}" ]]; then
  export ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
  export QUEUE_URL="https://sqs.$AWS_REGION.amazonaws.com/$ACCOUNT_ID/ouija-ingest-dlq"
fi
for required in ROLE_NAME LOG_GROUP INGEST_LOG_GROUP TABLE_NAME QUEUE_URL; do
  [[ -n "${!required}" && "${!required}" != None ]] || {
    printf 'Cannot continue: %s is unresolved.\n' "$required" >&2
    exit 1
  }
done
printf 'Using role: %s\n' "$ROLE_NAME"

aws iam list-role-policies --role-name "$ROLE_NAME" --query PolicyNames --output json
set +e
"$PYTHON" task0-evidence/phase_common.py deny-attached "$ROLE_NAME" "$POLICY_NAME"
attached_status=$?
set -e
if [[ "$attached_status" -eq 0 ]]; then
  aws iam delete-role-policy --role-name "$ROLE_NAME" --policy-name "$POLICY_NAME"
fi
if [[ "$attached_status" -gt 1 ]]; then
  printf 'ERROR: failed to inspect the temporary deny.\n' >&2
  exit 1
fi
if "$PYTHON" task0-evidence/phase_common.py deny-attached "$ROLE_NAME" "$POLICY_NAME"; then
  printf 'ERROR: temporary deny still exists after cleanup.\n' >&2
  exit 1
fi

aws lambda get-function-configuration --function-name "$INGEST_FN" \
  --region "$AWS_REGION" \
  --query '{State:State,LastUpdateStatus:LastUpdateStatus,DeadLetterConfig:DeadLetterConfig}'
aws dynamodb describe-table --table-name "$TABLE_NAME" \
  --region "$AWS_REGION" --query Table.TableStatus --output text
aws sqs get-queue-attributes --queue-url "$QUEUE_URL" \
  --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible
```

The function should be active, the table `ACTIVE`, and the queue empty. Do not purge messages to make the queue appear empty.

### 8.2 Publish and validate one healthy event

Wait briefly for IAM propagation, then capture the exact publisher record. The bounded retry loop tolerates normal CloudWatch and IAM propagation without hiding a final failure.

```bash
cd "$PROJECT_DIR"
export LOG_GROUP="${LOG_GROUP:-$(aws lambda get-function-configuration --function-name ouija-victim-fn --region "$AWS_REGION" --query LoggingConfig.LogGroup --output text)}"
export INGEST_LOG_GROUP="${INGEST_LOG_GROUP:-$(aws lambda get-function-configuration --function-name "$INGEST_FN" --region "$AWS_REGION" --query LoggingConfig.LogGroup --output text)}"
[[ -n "$LOG_GROUP" && "$LOG_GROUP" != None && -n "$INGEST_LOG_GROUP" && "$INGEST_LOG_GROUP" != None ]] || {
  printf 'Cannot publish the healthy canary without the deployed log groups.\n' >&2
  exit 1
}
sleep 15
TOTAL_EVENTS=1 RUN_LABEL=task0-phase4-healthy "$PYTHON" publish_task0_events.py \
  > task0-evidence/phase4/healthy-publisher.json
export RUN_INFO="$(find "$HOME" -maxdepth 1 -name 'task0-phase4-healthy-*-run-info.json' -printf '%T@ %p\n' | sort -n | tail -1 | cut -d' ' -f2-)"
[[ -n "$RUN_INFO" && -f "$RUN_INFO" ]] || {
  printf 'No healthy publisher record found. Inspect task0-evidence/phase4/healthy-publisher.json\n' >&2
  exit 1
}
export RUN_ID="$(python3 -c 'import json,os; print(json.load(open(os.environ["RUN_INFO"]))["runId"])')"
export LOG_STREAM="$RUN_ID"
printf 'Healthy run: %s\n' "$RUN_ID"

for attempt in {1..24}; do
  "$PYTHON" reconcile_task0_run.py --details \
    > task0-evidence/phase4/healthy-reconciliation.json
  if "$PYTHON" - task0-evidence/phase4/healthy-reconciliation.json <<'PY'
import json, sys
report = json.load(open(sys.argv[1]))
assert report['sourceEvents'] == 1, report
assert report['persistedUniqueEvents'] == 1, report
assert report['missingCount'] == 0, report
assert report['duplicateIdCount'] == 0, report
assert report['wrongGroupCount'] == 0, report
print('Healthy source path verified:', report['runId'])
PY
  then
    break
  fi
  printf 'Healthy event pending: attempt %s/24\n' "$attempt"
  sleep 5
done

# Fail clearly if the bounded healthy check did not complete.
"$PYTHON" - task0-evidence/phase4/healthy-reconciliation.json <<'PY'
import json, sys
report = json.load(open(sys.argv[1]))
assert report['sourceEvents'] == 1, report
assert report['persistedUniqueEvents'] == 1, report
assert report['missingCount'] == 0, report
assert report['duplicateIdCount'] == 0, report
assert report['wrongGroupCount'] == 0, report
PY
```

### 8.3 Verify final evidence before packaging

`nano` is optional here; do not manually invent values. Populate `measured-results.json` from the actual reconciliation, latency, cost, and run-info records. If it still contains nulls for required measured fields, stop and complete Phase 4.

```bash
cd "$PROJECT_DIR"
export PYTHON="${PYTHON:-$(command -v python3)}"
for required in \
  task0-evidence/phase4/measured-results.json \
  task0-evidence/phase4/baseline-final-reconciliation.json \
  task0-evidence/phase4/a-final-reconciliation.json \
  task0-evidence/phase4/b-final-reconciliation.json \
  task0-evidence/phase4/latency-a-report.json \
  task0-evidence/phase4/latency-b-report.json \
  task0-evidence/phase4/cost-estimate.json \
  task0-evidence/phase4/healthy-reconciliation.json \
  task0-evidence/phase3/alarm-after-failure.json \
  task0-evidence/phase3/alarm-history.json; do
  [[ -f "$required" ]] || {
    printf 'Missing required final evidence: %s\n' "$required" >&2
    printf 'Upload the validated evidence archive or complete the original measurements.\n' >&2
    exit 1
  }
done

"$PYTHON" - task0-evidence/phase4/measured-results.json <<'PY'
import json, sys
report = json.load(open(sys.argv[1]))
required = {
    'results.baseline.sourceEvents': report['results']['baseline']['sourceEvents'],
    'results.baseline.persistedBeforeRecovery': report['results']['baseline']['persistedBeforeRecovery'],
    'results.baseline.missingBeforeRecovery': report['results']['baseline']['missingBeforeRecovery'],
    'results.baseline.alertRaised': report['results']['baseline']['alertRaised'],
    'results.candidateA.sourceEvents': report['results']['candidateA']['sourceEvents'],
    'results.candidateA.dlqMessagesReceived': report['results']['candidateA']['dlqMessagesReceived'],
    'results.candidateA.persistedAfterReplay': report['results']['candidateA']['persistedAfterReplay'],
    'results.candidateB.sourceEvents': report['results']['candidateB']['sourceEvents'],
    'results.candidateB.persistedAfterManualRecovery': report['results']['candidateB']['persistedAfterManualRecovery'],
    'metrics.healthyPathLatencyMsCandidateA': report['metrics']['healthyPathLatencyMsCandidateA'],
    'metrics.healthyPathLatencyMsCandidateB': report['metrics']['healthyPathLatencyMsCandidateB'],
    'metrics.estimatedDailySpendUsdCandidateA': report['metrics']['estimatedDailySpendUsdCandidateA'],
    'metrics.estimatedDailySpendUsdCandidateB': report['metrics']['estimatedDailySpendUsdCandidateB'],
    'metrics.productionEventsPerDayAssumption': report['metrics']['productionEventsPerDayAssumption'],
    'evidence.baselineRunId': report['evidence']['baselineRunId'],
    'evidence.candidateARunId': report['evidence']['candidateARunId'],
    'evidence.candidateBRunId': report['evidence']['candidateBRunId'],
    'decision.selectedCandidate': report['decision']['selectedCandidate'],
    'decision.rationale': report['decision']['rationale'],
}
missing = [name for name, value in required.items() if value is None or value == '']
if missing:
    raise SystemExit('Complete measured evidence before packaging: ' + ', '.join(missing))
if report['decision']['selectedCandidate'] not in {'candidateA', 'candidateB', 'neither'}:
    raise SystemExit('Invalid final decision')
print('Required measured results and decision are present.')
PY

for file in task0-evidence/phase4/{baseline,a,b}-final-reconciliation.json \
  task0-evidence/phase4/latency-{a,b}-report.json \
  task0-evidence/phase4/cost-estimate.json; do
  printf '\n--- %s ---\n' "$file"
  "$PYTHON" -m json.tool "$file" | head -n 20
done

# Only after reviewing actual evidence, optionally refine the recommendation.
nano task0-evidence/phase4/measured-results.json
nano task0-evidence/phase4/phase4-recommendation.md
```

## 9. Generate and verify Deliverables.zip

Run this block from the repository root after section 8.3 passes. It is safe to paste into a new CloudShell session: all packaging variables are initialized here. The generator imports the saved Phase 4 measurements, refreshes deployment metadata through CloudShell's AWS credentials, creates the ZIP, and runs the summary validator. No `nano` step or second generator invocation is needed.

The `return`/`exit` guard stops the sequence if generation fails, preventing `unzip` from inspecting a missing or stale archive. `ALLOW_INCOMPLETE_EVIDENCE=true` retains the documented open items; it does not turn them into successes.

```bash
cd "${PROJECT_DIR:-$HOME/ouija-debugger}" || exit 1
export PROJECT_DIR="$PWD"
export PYTHON="$(command -v python3)"
export AWS_REGION="${AWS_REGION:-af-south-1}"
export AWS_DEFAULT_REGION="$AWS_REGION"
export AWS_PAGER=""
export AWS_CLI_AUTO_PROMPT=off
export REGION="$AWS_REGION"
export STACK_NAME=OuijaStack
export OFFLINE_PACKAGING=false
export ALLOW_INCOMPLETE_EVIDENCE=true

# Keep only acknowledged open items. Required measured results, run IDs,
# latency/cost metrics, and the decision remain mandatory.
./generate-deliverables.sh || {
  status=$?
  printf 'ERROR: generator failed with status %s; no new archive was accepted.\n' "$status" >&2
  return "$status" 2>/dev/null || exit "$status"
}

[[ -s Deliverables.zip ]] || {
  printf 'ERROR: Deliverables.zip was not generated.\n' >&2
  return 1 2>/dev/null || exit 1
}

# The complete archive has numbered source inputs in addition to these four entries.
unzip -t Deliverables.zip
unzip -Z1 Deliverables.zip | grep -Fx \
  -e 'input 1.json' -e 'input 2.json' -e 'input 3.json' -e 'final output 1.json'
if unzip -Z1 Deliverables.zip | grep -Eq '/|source-manifest\.json'; then
  printf 'ERROR: archive contains a nested folder or source manifest\n' >&2
  return 1 2>/dev/null || exit 1
fi

"$PYTHON" show_deliverables_summary.py
printf '\nDownload this file through CloudShell Actions -> Download file:\n%s/Deliverables.zip\n' "$PROJECT_DIR"
```

The archive contains numbered inputs and `final output 1.json` directly at its root, with no manifest. Source count is computed by the packager. The ZIP remains excluded from Git.

## 10. Preserve evidence and handle interruptions

```bash
cd "$PROJECT_DIR"
tar -czf "$HOME/task0-evidence-results.tar.gz" \
  task0-evidence "$HOME"/task0-*-run-info.json "$HOME"/task0-*-expected-events.csv
tar -tzf "$HOME/task0-evidence-results.tar.gz" | head -n 40
```

- If interrupted, verify removal of `Task0-Temporary-DynamoDB-Write-Deny` and restoration of the original async configuration before starting another phase.
- For an interrupted Candidate A run, replay only its exact run ID after writes are restored. Do not delete or purge unrelated DLQ messages.
- A stopped replay, quiet log count, or deleted SQS message is not proof of recovery. Reconciliation is the proof.
- Reuse final latency/cost evidence only when it still matches the measured source and deployment. Do not use the 100-event smoke baseline to overwrite the official 10,000-event control.
- Keep failures and unverified evidence visible. Archive-generation success does not change the final acceptance decision.

## Command notes

- `EVENT_COUNT=100` deliberately selects `task0-smoke-*` labels and timestamped Phase 2/3 smoke evidence directories.
- For existing final reports, do not rerun `generate-baseline.sh` or healthy latency samples solely to save time; validate and reuse them.
- A healthy canary after deny removal is still required because IAM propagation is eventually consistent.
- If a latency command returns nonzero because the measured maximum exceeds 2,000 ms, retain its report and continue the comparison; do not hide the acceptance failure.
