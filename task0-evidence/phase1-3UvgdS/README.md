# Task 0 Phase 1: Baseline

Status: completed. This is the unrecovered control result, not a recovered candidate.

## Deployment

- Account: 321604617694
- Region: af-south-1
- Stack: OuijaStack
- Source log group: OuijaStack-VictimLogs7DD71676-xfj3iQkBrnkN
- Ingest log group: OuijaStack-IngestLogs7327CBDC-GQ4pzn7kfACy
- The log group names were resolved from the live Lambda LoggingConfig because the runbook's hard-coded /aws/lambda paths do not exist.

## Failure canary

Run ID: task0-baseline-canary-20261214T232919Z-24c53c

The temporary inline policy denied only dynamodb:PutItem and dynamodb:UpdateItem on the live ouija-incidents table ARN. Three exhausted invocation records were observed. canary-access-denied.json contains AccessDeniedException records confirming an explicit identity-based policy deny.

## Baseline

Run ID: task0-baseline-20261214T233236Z-3da9f7
Log stream: task0-baseline-20261214T233236Z-3da9f7

- Published and Logs Insights source events: 10,000
- Persisted unique events: 0
- Persisted event occurrences: 0
- Missing events: 10,000
- Duplicate IDs: 0
- Wrong groups: 0
- Exhausted invocation records: 60, followed by two minutes without new records

The manifest and run-info record are preserved in this directory. baseline-reconciliation.json contains all missing IDs.

## Delivery and execution metrics

The saved CloudWatch metric window includes the failure canary and baseline. AWS/Logs metrics require LogGroupName, DestinationType=Lambda, and the exact FilterName. The original one-dimension responses are retained with the -loggroup-only-empty.json suffix.

- ForwardedLogEvents: 10,001 (10,000 baseline plus one failure canary)
- DeliveryErrors: 0
- DeliveryThrottling: 0
- Lambda Errors: 63 (60 baseline plus three failure-canary exhausted invocations)
- Lambda Throttles: 0
- Maximum Lambda Duration in the saved window: 401.07 ms

Metric totals are limited to the saved JSON datapoints and are not inferred from event counts.

## Restoration

Healthy canary run ID: task0-baseline-healthy-canary-20261214T233917Z-ce4e64

The deny was removed before this canary was published. IAM removal had not fully propagated for its initial invocation; Lambda's later asynchronous retry persisted it successfully. Its final reconciliation shows sourceEvents=1, persistedUniqueEvents=1, missingCount=0, duplicateIdCount=0, and wrongGroupCount=0.

The temporary deny is absent, the DynamoDB table is ACTIVE, and the function's original absent EventInvokeConfig was restored after setting the runbook's two asynchronous retries for the experiment.

## Files

- deny-policy-applied.json: exact temporary IAM deny
- failure-canary-run-info.json and canary-publisher.json: failure-canary publication
- canary-access-denied.json: explicit authorization failure evidence
- baseline-run-info.json, baseline-expected-events.csv: complete 10,000-event manifest
- baseline-source-count.json: Logs Insights source count
- access-denied.json: failure records for the canary and baseline window
- baseline-reconciliation.json: unrecovered baseline event reconciliation
- logs-metric-*.json, lambda-metric-*.json: actual CloudWatch datapoints
- healthy-canary-run-info.json, healthy-canary-ingest-logs.json, baseline-healthy-canary.json: restored-path evidence
- role-policies-after.json: cleanup role-policy state

The reusable runner is ../run-phase1.sh. It includes IAM propagation waits, paginated retry counting, a failure-canary gate, and cleanup on exit. Its normal successful completion message was not reached because the healthy-canary polling window expired before the eventual successful retry; the saved final healthy reconciliation was subsequently rerun and verified.
