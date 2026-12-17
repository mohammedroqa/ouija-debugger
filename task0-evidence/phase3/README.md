# Task 0 Phase 3: Candidate B, CloudWatch alert and manual recovery

Status: metric, alarm, and manual recovery completed. SNS email verification is open.

- Run ID: task0-b-20261215T215646Z-3889fd
- Live code SHA256: 1QiwzP0RtdwiVXyYqQw0gbldhBD6K9FJQ/F9BfNfcoI=
- Candidate B has DeadLetterConfig=null; the empty Candidate A queue is retained
- Maximum event age: 14400 seconds; maximum retry attempts: 2
- Metric: Ouija/Ingestion / PersistenceRetryExhausted, FunctionName=ouija-ingest-fn
- Alarm: Ouija-PersistenceRetryExhausted, Sum, period 60 seconds, threshold >=1, evaluation 1 of 1, missing data notBreaching
- Temporary deny removed; DynamoDB ACTIVE

## Detection

- Exhausted invocation records: 60
- PersistenceRetryExhausted sum over the failure window: 60
- alarm-history.json records the verified 2026-12-15T21:57:12.216000Z OK-to-ALARM transition. The polling runner missed the live transition and later observed OK; it timed out before the automatic recovery step.

## Recovery

- Healthy canary: one event persisted with zero missing, duplicates, or wrong groups
- Before recovery: 10000 source events, 10000 missing
- Dry run: selected 10000 missing IDs and made no Lambda invocations
- Execution: 50 batches of 200 source events, no reported FunctionError
- Final reconciliation: sourceEvents=10000, persistedUniqueEvents=10000, persistedEventOccurrences=10000, missingCount=0, duplicateIdCount=0, wrongGroupCount=0
- Recovery elapsed time is not reported for this run because the runner stopped before recording its recovery interval. The subsequent explicit current-run recovery and final DynamoDB reconciliation are recorded separately.

## SNS limitation

No operator email address was supplied. The topic arn:aws:sns:af-south-1:321604617694:ouija-ingestion-alerts is configured as the alarm action, but it has no email subscription. Therefore email confirmation, notification delivery, and notification receipt are NOT VERIFIED. This is not a claim of full runbook SNS completion.

After recovery, the alarm returned to OK because missing data is treated as notBreaching. The ALARM evidence is retained in alarm-after-failure.json.
