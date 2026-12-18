# Ouija Debugger Task 0: Complete AWS CloudShell Runbook

This runbook prepares the environment, runs the unrecovered baseline, tests both recovery candidates, compares them, and packages only measured evidence.

> **Use an isolated test account, not production.** Failure tests temporarily deny writes to `ouija-incidents` and each full run sends 10,000 synthetic errors. Run one experiment at a time and keep CloudShell open until cleanup finishes.
>
> **Region:** `af-south-1`; stack: `OuijaStack`. Check the account with STS before proceeding.
>
> **Source prerequisite:** Phases 2–4 require the idempotent ingest handler, `Task0EventPersisted`, `PersistenceRetryExhausted`, the CDK DLQ toggle, and helper scripts in `task0-evidence/`. An older `main` branch is insufficient.
>
> **Do not invent evidence.** Failed latency or cost criteria stay failures. Unconfirmed SNS email or a missing GitHub Actions URL stays unverified. Do not use placeholders merely to obtain `Deliverables.zip`.

## 1. Put the correct repository in CloudShell

If the current source and helper scripts exist only locally, package them on the local computer first.

```bash
# Run outside CloudShell, from your local repository root.
cd /path/to/ouija-debugger

# Preserve source and runners without dependencies, build output, or old evidence.
tar \
  --exclude=.git \
  --exclude=node_modules \
  --exclude='*/dist' \
  --exclude=cdk.out \
  --exclude=__pycache__ \
  --exclude=deliverables \
  -czf "$HOME/ouija-task0-cloudshell.tar.gz" .

# Inspect the archive before uploading it.
tar -tzf "$HOME/ouija-task0-cloudshell.tar.gz" | head -n 60
```

Open **CloudShell in `af-south-1`**, choose **Actions -> Upload file**, and upload `$HOME/ouija-task0-cloudshell.tar.gz`. If the complete repository is committed and pushed, cloning that revision is preferable.

```bash
# Extract the uploaded archive into the CloudShell repository directory.
export PROJECT_DIR="$HOME/ouija-debugger"
mkdir -p "$PROJECT_DIR"
tar -tzf "$HOME/ouija-task0-cloudshell.tar.gz" | head -n 30
tar -xzf "$HOME/ouija-task0-cloudshell.tar.gz" -C "$PROJECT_DIR"
cd "$PROJECT_DIR"

# Confirm the application and all helpers are present.
ls -l generate-baseline.sh publish_task0_events.py reconcile_task0_run.py \
  replay_task0_dlq.py recover_task0_missing.py \
  infra/lib/ouija-stack.ts services/ingest/index.ts services/ingest/ingest.test.ts \
  task0-evidence/run-phase1.sh task0-evidence/run-phase2.sh \
  task0-evidence/run-phase3.sh task0-evidence/lib-phase-common.sh \
  task0-evidence/phase_common.py task0-evidence/count-retry-exhaustions.py \
  task0-evidence/measure-phase4-latency.py task0-evidence/calculate-phase4-cost.py

# Verify candidate behavior, not merely script presence.
grep -n 'Task0EventPersisted\|processedSourceEventIds\|PersistenceRetryExhausted' services/ingest/index.ts
grep -n 'enableIngestDlq\|deadLetterQueue\|retryAttempts' infra/lib/ouija-stack.ts

# If using Git, record its status and do not overwrite uncommitted work.
git status --short --branch 2>/dev/null || true
```

## 2. Establish the CloudShell session

CloudShell uses console session credentials. Do not run `aws login` in CloudShell.

```bash
# Set one verified Region for every AWS and CDK command.
export AWS_REGION=af-south-1
export AWS_DEFAULT_REGION="$AWS_REGION"
export AWS_PAGER=""
export AWS_CLI_AUTO_PROMPT=off
export PROJECT_DIR="$HOME/ouija-debugger"
export PYTHON=python3
export INGEST_FN=ouija-ingest-fn
export TABLE_NAME=ouija-incidents
export POLICY_NAME=Task0-Temporary-DynamoDB-Write-Deny
cd "$PROJECT_DIR"

# Confirm the intended AWS account before deployment or failure injection.
aws sts get-caller-identity --region "$AWS_REGION"

# Install Python SDK support used by the experiment helpers.
python3 -m pip install --user 'boto3[crt]'
python3 -c 'import boto3, awscrt; print("AWS Python dependencies are ready")'

# Resolve live log groups instead of outdated /aws/lambda/ouija-* defaults.
export LOG_GROUP="$(aws lambda get-function-configuration --function-name ouija-victim-fn --region "$AWS_REGION" --query 'LoggingConfig.LogGroup' --output text)"
export INGEST_LOG_GROUP="$(aws lambda get-function-configuration --function-name "$INGEST_FN" --region "$AWS_REGION" --query 'LoggingConfig.LogGroup' --output text)"
export ROLE_ARN="$(aws lambda get-function-configuration --function-name "$INGEST_FN" --region "$AWS_REGION" --query Role --output text)"
export ROLE_NAME="${ROLE_ARN##*/}"
export TABLE_ARN="$(aws dynamodb describe-table --table-name "$TABLE_NAME" --region "$AWS_REGION" --query Table.TableArn --output text)"
export ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
export QUEUE_URL="https://sqs.$AWS_REGION.amazonaws.com/$ACCOUNT_ID/ouija-ingest-dlq"
export ALARM_NAME=Ouija-PersistenceRetryExhausted

# None of these values should be empty or None.
printf 'Source: %s\nIngest: %s\nRole: %s\nTable: %s\n' "$LOG_GROUP" "$INGEST_LOG_GROUP" "$ROLE_NAME" "$TABLE_ARN"
```

## 3. Prepare and deploy the application

The setup script installs dependencies, builds and tests the project, deploys the stack, checks resources, and sends smoke requests. It does not run the baseline or recovery phases.

```bash
# Align CI with the verified Region if it will deploy to this stack.
grep -n 'AWS_REGION:' .github/workflows/main.yml
# The committed workflow already targets af-south-1; do not rewrite it during the run.

# Use the verified account and Region for local CDK deployment.
export CDK_DEFAULT_REGION="$AWS_REGION"
export CDK_DEFAULT_ACCOUNT="$ACCOUNT_ID"

# Validate source and infrastructure before deployment.
npm ci
npm test
npm run build --workspaces --if-present
npm run synth -w infra -- --context enableIngestDlq=false

# Run environment preparation and smoke tests once, if not already deployed.
chmod +x generate-baseline.sh
./generate-baseline.sh

# Deploy candidate-capable source with a safe, detached-DLQ default.
npm run deploy -w infra -- --require-approval never --context enableIngestDlq=false

# Record live code and check for a leftover temporary deny.
aws lambda get-function-configuration --function-name "$INGEST_FN" --region "$AWS_REGION" --query '{State:State,LastUpdateStatus:LastUpdateStatus,CodeSha256:CodeSha256,LastModified:LastModified,DeadLetterConfig:DeadLetterConfig}' --output json
aws iam list-role-policies --role-name "$ROLE_NAME" --query PolicyNames --output json
```

## 4. Phase 1: establish the unrecovered baseline

### Optional faster smoke runs

For development, set `EVENT_COUNT=1000` (or another positive count) to reduce publishing, replay, and reconciliation work. The default remains the official **10,000-event** workload. Smaller runs are **smoke tests**, not replacements for final evidence. They use `task0-smoke-*` labels and timestamped `phase2-smoke-*` / `phase3-smoke-*` evidence directories; existing final `task0-*` results are not overwritten.

```bash
# Baseline smoke run, safe with either candidate deployment.
cd "$PROJECT_DIR/task0-evidence"
EVENT_COUNT=1000 PYTHON="$(command -v python3)" ./run-phase1.sh

# Candidate A: deploy the attached DLQ, then run its smoke experiment.
cd "$PROJECT_DIR"
npm run deploy -w infra -- --require-approval never --context enableIngestDlq=true
EVENT_COUNT=1000 PYTHON="$(command -v python3)" task0-evidence/run-phase2.sh

# Candidate B: detach the DLQ, configure the alarm, then run its smoke experiment.
npm run deploy -w infra -- --require-approval never --context enableIngestDlq=false
EVENT_COUNT=1000 PYTHON="$(command -v python3)" task0-evidence/run-phase3.sh
```

The shared `lib-phase-common.sh` removes duplicated helpers and uses bounded five-second polling, two stable retry checks, and a 15-second pre-failure IAM margin. It requires `AccessDenied` evidence and verifies recovery with a healthy canary and complete reconciliation. IAM changes are eventually consistent; use `IAM_SETTLE_SECONDS=60` for a conservative propagation margin, or `IAM_SETTLE_SECONDS=0` only when the deployment is already settled. A failed canary stops the run rather than treating partial IAM propagation as a broken normal path.

Expected retry counts are three asynchronous attempts per CloudWatch subscription invocation. The handler stops at its first failed incident group in an invocation, so later groups do not emit additional exhaustion records. With 1,000 events and 500-event publisher batches, the known handler produces **6** exhaustion records. Candidate A waits for all expected failures and both DLQ messages before replay; Candidate B uses the full expected metric count. `EXPECTED_EXHAUSTION_COUNT` can override the calculated value only for a deliberately different deployed handler. A short wait for `500/1000` source events or a temporarily missing healthy canary is normal propagation, not immediate test failure. Pending checks remain quiet and retain full evidence on timeout.

If Ctrl-C interrupts Candidate A, the trap removes the temporary deny but does not delete retained messages. Resolve the queue URL, inspect visible and in-flight messages, and recover only the interrupted run ID. Do not purge the queue or start another run until it is empty. After pulling the fixed scripts and confirming healthy writes, use the existing run-info file:

```bash
# Replace with the interrupted run's exact run-info file from CloudShell home.
export RUN_INFO="$HOME/task0-smoke-a-YYYYMMDDTHHMMSSZ-xxxxxx-run-info.json"
export RUN_ID="$(python3 -c 'import json,os; print(json.load(open(os.environ["RUN_INFO"]))["runId"])')"
export LOG_STREAM="$RUN_ID"
export QUEUE_URL="https://sqs.$AWS_REGION.amazonaws.com/$ACCOUNT_ID/ouija-ingest-dlq"
aws sqs get-queue-attributes --queue-url "$QUEUE_URL" \
  --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible
python3 replay_task0_dlq.py --skip-duplicate-test
python3 reconcile_task0_run.py --details
```

The replay utility retains messages when validation or invocation fails. Reconciliation must show all 1,000 source IDs persisted exactly once before the queue is considered recovered.

```bash
# Offline validation; this does not inject failure or contact AWS.
python3 -m pytest -q test_task0_runners.py test_publish_task0_events.py
bash -n task0-evidence/lib-phase-common.sh task0-evidence/run-phase1.sh \
  task0-evidence/run-phase2.sh task0-evidence/run-phase3.sh
```

### Final Phase 1 run

The runner denies only `PutItem` and `UpdateItem`, checks a failure canary, sends the 10,000-event control, waits for retries, reconciles source IDs, then removes the deny and checks a healthy canary. Do not recover the baseline.

```bash
# Run the baseline from its evidence directory.
cd "$PROJECT_DIR/task0-evidence"
chmod +x run-phase1.sh
PYTHON="$(command -v python3)" ./run-phase1.sh

# Record and inspect the new phase1-XXXXXX evidence directory.
cat /tmp/ouija-phase1-current
export PHASE1_DIR="$(cat /tmp/ouija-phase1-current)"
python3 -m json.tool "$PHASE1_DIR/baseline-reconciliation.json" | head -n 45

# Check the restored healthy canary and removal of the temporary policy.
python3 -m json.tool "$PHASE1_DIR/baseline-healthy-canary.json"
aws iam list-role-policies --role-name "$ROLE_NAME" --query PolicyNames --output json
cd "$PROJECT_DIR"
```

Expected control evidence: 10,000 source events and 10,000 missing before recovery. Missing records are intentional evidence, not a failed test procedure.

## 5. Phase 2: Candidate A, SQS DLQ replay

Candidate A retains original CloudWatch subscription envelopes after Lambda asynchronous retries are exhausted. After restoring writes, replay invokes them synchronously and intentionally repeats one payload to test idempotency.

```bash
# Attach the DLQ and deploy Candidate A.
cd "$PROJECT_DIR"
npm run deploy -w infra -- --require-approval never --context enableIngestDlq=true

# Verify queue attributes and the live Lambda target before failure injection.
aws sqs get-queue-attributes --queue-url "$QUEUE_URL" --attribute-names QueueArn MessageRetentionPeriod VisibilityTimeout SqsManagedSseEnabled --region "$AWS_REGION" --output json
aws lambda get-function-configuration --function-name "$INGEST_FN" --region "$AWS_REGION" --query '{CodeSha256:CodeSha256,DeadLetterConfig:DeadLetterConfig}' --output json
aws lambda get-function-event-invoke-config --function-name "$INGEST_FN" --region "$AWS_REGION" --query '{MaximumEventAgeInSeconds:MaximumEventAgeInSeconds,MaximumRetryAttempts:MaximumRetryAttempts}'

# Run Candidate A. Do not add a failure canary while this DLQ is attached.
cd "$PROJECT_DIR/task0-evidence"
chmod +x run-phase2.sh
PYTHON="$(command -v python3)" ./run-phase2.sh

# Inspect event-level recovery. Queue deletion alone does not prove recovery.
python3 -m json.tool "$PROJECT_DIR/task0-evidence/phase2/after-replay.json"

# If later messages arrived after the first pass, replay only this Candidate A run.
export RUN_ID="$(cat "$PROJECT_DIR/task0-evidence/phase2/candidate-a-run-id.txt")"
export LOG_STREAM="$RUN_ID"
cd "$PROJECT_DIR"
python3 replay_task0_dlq.py --skip-duplicate-test
python3 reconcile_task0_run.py --details > task0-evidence/phase2/after-drain-reconciliation.json

# Check queue state and removal of the temporary deny.
aws sqs get-queue-attributes --queue-url "$QUEUE_URL" --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible --region "$AWS_REGION" --output json
aws iam list-role-policies --role-name "$ROLE_NAME" --query PolicyNames --output json
```

Expected recovery evidence: `sourceEvents=10000`, `persistedUniqueEvents=10000`, `missingCount=0`, `duplicateIdCount=0`, and `wrongGroupCount=0`.

## 6. Phase 3: Candidate B, CloudWatch alarm and manual recovery

Candidate B retains no DLQ payloads. It publishes a custom metric on final persistence failure, raises an alarm, and uses the original source stream to recover only IDs still missing. An email recipient must confirm the subscription and receive the alarm for full SNS verification. Without an email, mark receipt unverified.

```bash
# Deploy Candidate B with the DLQ detached while retaining the queue and evidence.
cd "$PROJECT_DIR"
npm run deploy -w infra -- --require-approval never --context enableIngestDlq=false

# Verify the detached DLQ and unchanged retry settings.
aws lambda get-function-configuration --function-name "$INGEST_FN" --region "$AWS_REGION" --query '{CodeSha256:CodeSha256,DeadLetterConfig:DeadLetterConfig}' --output json
aws lambda get-function-event-invoke-config --function-name "$INGEST_FN" --region "$AWS_REGION"

# Create or resolve the alert topic.
export SNS_TOPIC_ARN="$(aws sns create-topic --name ouija-ingestion-alerts --region "$AWS_REGION" --query TopicArn --output text)"

# For full SNS verification, enter a real address and confirm the AWS email.
# Skip only if intentionally recording notification receipt as unverified.
read -r -p 'Operator email for Task 0 alerts: ' SNS_EMAIL
if [[ -n "$SNS_EMAIL" ]]; then
  aws sns subscribe --topic-arn "$SNS_TOPIC_ARN" --protocol email --notification-endpoint "$SNS_EMAIL" --region "$AWS_REGION"
fi
aws sns list-subscriptions-by-topic --topic-arn "$SNS_TOPIC_ARN" --region "$AWS_REGION" --output table

# Create the alarm with the verified SNS action.
aws cloudwatch put-metric-alarm \
  --alarm-name "$ALARM_NAME" \
  --namespace Ouija/Ingestion \
  --metric-name PersistenceRetryExhausted \
  --dimensions Name=FunctionName,Value="$INGEST_FN" \
  --statistic Sum --period 60 --threshold 1 \
  --comparison-operator GreaterThanOrEqualToThreshold \
  --evaluation-periods 1 --datapoints-to-alarm 1 \
  --treat-missing-data notBreaching \
  --alarm-actions "$SNS_TOPIC_ARN" \
  --region "$AWS_REGION"

# Confirm the alarm is OK before the full failure run.
aws cloudwatch describe-alarms --alarm-names "$ALARM_NAME" --region "$AWS_REGION" --query 'MetricAlarms[0].{State:StateValue,Actions:AlarmActions}' --output json

# Run Candidate B: metric, alarm, healthy restoration, dry run, and recovery.
cd "$PROJECT_DIR/task0-evidence"
chmod +x run-phase3.sh
PYTHON="$(command -v python3)" ./run-phase3.sh

# Inspect the dry run, execution log, alarm evidence, and reconciliation.
cat "$PROJECT_DIR/task0-evidence/phase3/recovery-dry-run.log"
cat "$PROJECT_DIR/task0-evidence/phase3/recovery-execute.log"
python3 -m json.tool "$PROJECT_DIR/task0-evidence/phase3/alarm-after-failure.json" | head -n 45
python3 -m json.tool "$PROJECT_DIR/task0-evidence/phase3/after-recovery.json"

# Confirm receipt in the operator mailbox before recording SNS success.
# Also verify that the deny is gone and the table is ACTIVE.
aws iam list-role-policies --role-name "$ROLE_NAME" --query PolicyNames --output json
aws dynamodb describe-table --table-name "$TABLE_NAME" --region "$AWS_REGION" --query 'Table.TableStatus' --output text
```

Expected recovery evidence: nonzero `PersistenceRetryExhausted`, an actual `ALARM` transition, a dry run selecting only missing IDs, and final `sourceEvents=10000` with zero missing, duplicates, and wrong groups.

## 7. Phase 4: compare integrity, latency, cost, and effort

Use the exact three experiment runs, not the healthy canaries. This selects the latest complete 10,000-event run for each label.

```bash
# Reconcile all three runs with the same utility.
cd "$PROJECT_DIR"
mkdir -p task0-evidence/phase4

for spec in baseline:baseline a:a b:b; do
  label=${spec%%:*}
  output=${spec##*:}
  run_info="$(python3 - "$label" <<'PY'
import glob, json, os, sys
label = sys.argv[1]
valid = []
for path in glob.glob(os.path.expanduser(f'~/task0-{label}-*-run-info.json')):
    try:
        with open(path) as stream:
            data = json.load(stream)
        if data['expectedEvents'] == 10000 and data['publishedEvents'] == 10000:
            valid.append(path)
    except (OSError, ValueError, TypeError):
        pass
if not valid:
    raise SystemExit(f'No complete 10,000-event run found for {label}')
print(max(valid, key=os.path.getmtime))
PY
)"
  export RUN_ID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["runId"])' "$run_info")"
  export LOG_STREAM="$RUN_ID"
  python3 reconcile_task0_run.py --details | tee "task0-evidence/phase4/${output}-final-reconciliation.json"
done
```

Measure 100 healthy events separately per candidate. Each maximum must be strictly below 2,000 ms to pass.

```bash
# Candidate A: attach the DLQ and publish the healthy latency sample.
cd "$PROJECT_DIR"
npm run deploy -w infra -- --require-approval never --context enableIngestDlq=true
aws lambda get-function-configuration --function-name "$INGEST_FN" --region "$AWS_REGION" --query '{LastModified:LastModified,CodeSha256:CodeSha256,DeadLetterConfig:DeadLetterConfig}' --output json > task0-evidence/phase4/latency-a-deployment.json
# LOG_GROUP and INGEST_LOG_GROUP were resolved from the live deployment in step 2.
export LOG_GROUP INGEST_LOG_GROUP
TOTAL_EVENTS=100 RUN_LABEL=task0-latency-a python3 publish_task0_events.py | tee task0-evidence/phase4/latency-a-publisher.json
A_RUN_INFO="$(find "$HOME" -maxdepth 1 -name 'task0-latency-a-*-run-info.json' -printf '%T@ %p\n' | sort -n | tail -1 | cut -d' ' -f2-)"
python3 task0-evidence/measure-phase4-latency.py --candidate a --run-info "$A_RUN_INFO" --evidence-dir task0-evidence/phase4

# Candidate B: detach the DLQ and publish its separate sample.
npm run deploy -w infra -- --require-approval never --context enableIngestDlq=false
aws lambda get-function-configuration --function-name "$INGEST_FN" --region "$AWS_REGION" --query '{LastModified:LastModified,CodeSha256:CodeSha256,DeadLetterConfig:DeadLetterConfig}' --output json > task0-evidence/phase4/latency-b-deployment.json
TOTAL_EVENTS=100 RUN_LABEL=task0-latency-b python3 publish_task0_events.py | tee task0-evidence/phase4/latency-b-publisher.json
B_RUN_INFO="$(find "$HOME" -maxdepth 1 -name 'task0-latency-b-*-run-info.json' -printf '%T@ %p\n' | sort -n | tail -1 | cut -d' ' -f2-)"
python3 task0-evidence/measure-phase4-latency.py --candidate b --run-info "$B_RUN_INFO" --evidence-dir task0-evidence/phase4

# Inspect both reports even when the acceptance assertion fails.
python3 -m json.tool task0-evidence/phase4/latency-a-report.json | head -n 25
python3 -m json.tool task0-evidence/phase4/latency-b-report.json | head -n 25
```

The latency utility returns nonzero if the maximum exceeds 2,000 ms. That is a **measured acceptance failure**, not permission to delete the report or rerun until a favorable result appears.

### Cost inputs and deterministic estimate

The calculator assumes **1,000,000 events/day**, not observed production traffic. It includes measured Lambda duration, DynamoDB requests, log ingestion, and candidate-specific SQS or metric/alarm/SNS costs. Change its assumptions if the intended volume differs.

```bash
# Capture Lambda Duration datapoints for the healthy measurement window.
cd "$PROJECT_DIR"
aws cloudwatch get-metric-statistics \
  --namespace AWS/Lambda --metric-name Duration \
  --dimensions Name=FunctionName,Value="$INGEST_FN" \
  --start-time "$(date -u -d '15 minutes ago' +%Y-%m-%dT%H:%M:%SZ)" \
  --end-time "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --period 60 --statistics Average Maximum \
  --region "$AWS_REGION" --output json \
  > task0-evidence/phase4/latency-lambda-duration.json

# Retrieve Lambda request and GB-second prices.
aws pricing get-products --service-code AWSLambda --region us-east-1 \
  --filters Type=TERM_MATCH,Field=regionCode,Value=af-south-1 Type=TERM_MATCH,Field=productFamily,Value=Serverless \
  --format-version aws_v1 --max-results 100 --output json \
  > task0-evidence/phase4/pricing-lambda-serverless.json
aws pricing get-products --service-code AWSLambda --region us-east-1 \
  --filters Type=TERM_MATCH,Field=regionCode,Value=af-south-1 Type=TERM_MATCH,Field=group,Value=AWS-Lambda-Duration \
  --format-version aws_v1 --output json \
  > task0-evidence/phase4/pricing-lambda-duration.json

# Retrieve on-demand DynamoDB read/write prices.
aws pricing get-products --service-code AmazonDynamoDB --region us-east-1 \
  --filters Type=TERM_MATCH,Field=regionCode,Value=af-south-1 Type=TERM_MATCH,Field=operation,Value=PayPerRequestThroughput \
  --format-version aws_v1 --output json \
  > task0-evidence/phase4/pricing-dynamodb-units.json

# Retrieve Standard SQS request prices.
aws pricing get-products --service-code AWSQueueService --region us-east-1 \
  --filters Type=TERM_MATCH,Field=regionCode,Value=af-south-1 \
  --format-version aws_v1 --max-results 100 --output json \
  > task0-evidence/phase4/pricing-sqs-products.json

# Retrieve CloudWatch metric, alarm, and log-ingestion prices.
aws pricing get-products --service-code AmazonCloudWatch --region us-east-1 \
  --filters Type=TERM_MATCH,Field=regionCode,Value=af-south-1 \
  --format-version aws_v1 --max-results 100 --output json \
  > task0-evidence/phase4/pricing-cloudwatch-af-south-1-page1.json

# Retrieve SNS publish and email delivery prices.
aws pricing get-products --service-code AmazonSNS --region us-east-1 \
  --filters Type=TERM_MATCH,Field=regionCode,Value=af-south-1 \
  --format-version aws_v1 --max-results 100 --output json \
  > task0-evidence/phase4/pricing-sns-af-south-1.json

# Compute costs with a script and retain the assumptions and formulas.
python3 task0-evidence/calculate-phase4-cost.py
python3 -m json.tool task0-evidence/phase4/cost-estimate.json
```

## 8. Write the decision and perform safe-state checks

Document recovery integrity, both latency reports, forecast assumptions, operator effort, and every open requirement. Select `candidateA`, `candidateB`, or `neither` only from measured evidence.

```bash
# Review all measured reports before writing the recommendation.
cd "$PROJECT_DIR"
for file in \
  task0-evidence/phase4/baseline-final-reconciliation.json \
  task0-evidence/phase4/a-final-reconciliation.json \
  task0-evidence/phase4/b-final-reconciliation.json \
  task0-evidence/phase4/latency-a-report.json \
  task0-evidence/phase4/latency-b-report.json \
  task0-evidence/phase4/cost-estimate.json; do
  printf '\n--- %s ---\n' "$file"
  python3 -m json.tool "$file" | head -n 35
done

# Write measured results and the recommendation, including open items.
nano task0-evidence/phase4/measured-results.json
nano task0-evidence/phase4/phase4-recommendation.md

# Verify that the temporary deny is absent, not merely assumed removed.
aws iam list-role-policies --role-name "$ROLE_NAME" --query PolicyNames --output json

# Confirm Candidate B's safe default: DLQ detached, function active, table ACTIVE.
aws lambda get-function-configuration --function-name "$INGEST_FN" --region "$AWS_REGION" --query '{State:State,LastUpdateStatus:LastUpdateStatus,DeadLetterConfig:DeadLetterConfig}' --output json
aws dynamodb describe-table --table-name "$TABLE_NAME" --region "$AWS_REGION" --query 'Table.TableStatus' --output text

# Retain the SQS queue and its messages for evidence. Never purge it as a shortcut.
aws sqs get-queue-attributes --queue-url "$QUEUE_URL" --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible --region "$AWS_REGION" --output json

# Publish one fresh healthy event through the real source path.
TOTAL_EVENTS=1 RUN_LABEL=task0-phase4-healthy python3 publish_task0_events.py
export RUN_INFO="$(find "$HOME" -maxdepth 1 -name 'task0-phase4-healthy-*-run-info.json' -printf '%T@ %p\n' | sort -n | tail -1 | cut -d' ' -f2-)"
export RUN_ID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["runId"])' "$RUN_INFO")"
export LOG_STREAM="$RUN_ID"
python3 reconcile_task0_run.py --details | tee task0-evidence/phase4/healthy-reconciliation.json
```

## 9. Generate and inspect the evidence package

The generator collects live AWS metadata by default and copies `task0-evidence/phase4/measured-results.json` into the final report automatically. If saved deployment metadata and measured evidence have already been validated, use `OFFLINE_PACKAGING=true` explicitly. Offline mode requires only the three saved metadata inputs, not a previous output template, and records `packagingMode=offline-preserved-deployment-metadata`; it does not claim a fresh AWS check or rerun experiments.

All numbered inputs and `final output 1.json` are placed in `deliverables/input 1/`. Inside `Deliverables.zip`, they are directly inside the `input 1/` directory, with no other folders and no `source-manifest.json`. Source-to-input mapping remains in `package_deliverables.py` for validation.

Paste this block after Phase 4 has produced and validated `measured-results.json`. It creates the report from those saved measurements in one generator invocation; there is no blank-template or manual `nano` step.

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

# CloudShell refreshes live metadata. To preserve previously validated metadata
# instead, set OFFLINE_PACKAGING=true; inputs 1 through 3 must already exist.
./generate-deliverables.sh || {
  status=$?
  printf 'ERROR: generator failed with status %s; no new archive was accepted.\n' "$status" >&2
  return "$status" 2>/dev/null || exit "$status"
}

[[ -s Deliverables.zip ]] || {
  printf 'ERROR: Deliverables.zip was not generated.\n' >&2
  return 1 2>/dev/null || exit 1
}
unzip -t Deliverables.zip
unzip -Z1 Deliverables.zip | grep -Fx \
  -e 'input 1/input 1.json' -e 'input 1/input 2.json' \
  -e 'input 1/input 3.json' -e 'input 1/final output 1.json'
if unzip -Z1 Deliverables.zip | grep -Ev '^input 1/[^/]+$' | grep -q . || \
   unzip -Z1 Deliverables.zip | grep -q 'source-manifest\.json'; then
  printf 'ERROR: archive must contain only files directly inside input 1/\n' >&2
  return 1 2>/dev/null || exit 1
fi

"$PYTHON" show_deliverables_summary.py
printf '\nDownload this file through CloudShell Actions -> Download file:\n%s/Deliverables.zip\n' "$PROJECT_DIR"
```

Required archive layout (the number of source inputs varies by repository revision):

```text
Deliverables.zip
└── input 1/
    ├── input 1.json        # AWS account, Region, and acceptance requirements
    ├── input 2.json        # Live deployment configuration
    ├── input 3.json        # Workload and recovery test design
    ├── input 4.json        # First application source file
    ├── ...                 # Additional .py, .sh, .ts, and runbook files
    ├── input N.json        # Last application source file
    └── final output 1.json # All measured Phase 4 results and final decision
```

### Result narration

The final command prints a pass/fail comparison and a brief narration: both candidates recovered all events without duplicates or wrong groups and stayed below the cost cap, but both failed the strict latency limit. The selected outcome is therefore `neither`. Unverified SNS receipt and GitHub Actions deployment evidence remain open. Archive-generation success does not change that measured result.

## 10. Preserve and download the evidence

CloudShell's home directory is not a durable evidence store. Download the manifests, reconciliation reports, metrics, and recommendation after the experiments finish.

```bash
# Package evidence and publisher records without deleting cloud evidence.
cd "$PROJECT_DIR"
tar -czf "$HOME/task0-evidence-results.tar.gz" \
  task0-evidence \
  "$HOME"/task0-*-run-info.json \
  "$HOME"/task0-*-expected-events.csv

# Inspect the archive before downloading it via Actions -> Download file.
tar -tzf "$HOME/task0-evidence-results.tar.gz" | head -n 80
printf 'Completed evidence: %s/task0-evidence\n' "$PROJECT_DIR"
```

## Rerun and recovery notes

When I need to repeat a test, I will first identify the specific phase I intend to rerun. Every full failure test publishes a fresh workload of 10,000 events, so I will record its unique run ID and keep its evidence separate from the other runs.

If a test is interrupted while DynamoDB writes are being denied, I will verify the ingest function's live execution role and remove only the temporary `Task0-Temporary-DynamoDB-Write-Deny` policy. I will not remove or alter the role's default execution policy. After removing the temporary deny, if a healthy canary fails immediately, I will allow time for IAM changes to propagate and inspect the Lambda retry logs before concluding that normal processing is still broken.

When I count exhausted retries, I will paginate through all relevant CloudWatch Logs results; a single page or a multiline query is not a reliable total. During reconciliation, I will also distinguish the one-event healthy canary from the separate 10,000-event candidate run by checking each run ID.

I will leave the baseline unrecovered. Replaying it would change the control result and make the comparison unreliable. Likewise, successful event recovery alone does not mean the candidate passed: latency, estimated cost, SNS notification, and deployment evidence must each be checked against their own acceptance criteria.

Before starting Candidate A again, I will confirm that both visible and in-flight SQS DLQ message counts are zero. The `run-phase2.sh` runner checks this before applying the temporary deny. If the queue contains messages from another run, I will preserve them and recover them using their own original run IDs; I will never delete or purge retained events as a shortcut.

During Candidate A replay, I will process only events matching the intended run ID. I will handle unrelated retained payloads separately, then resume the intended run. If replay stops, I will treat recovery as incomplete until reconciliation confirms the final result.

Finally, I will preserve the Phase 4 report mapping exactly: `baseline:baseline a:a b:b`. This keeps each reconciliation report associated with the correct run and prevents the Candidate A report from overwriting the baseline evidence.
