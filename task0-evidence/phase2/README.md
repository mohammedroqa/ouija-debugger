# Task 0 Phase 2: Candidate A, SQS DLQ recovery

Status: completed and reconciled.

- Run ID: task0-a-20261216T195117Z-c27c2d
- Live code SHA256: 1QiwzP0RtdwiVXyYqQw0gbldhBD6K9FJQ/F9BfNfcoI=
- Queue ARN: arn:aws:sqs:af-south-1:321604617694:ouija-ingest-dlq
- Queue retention: 345600 seconds; visibility timeout: 300 seconds; SQS-managed encryption
- Lambda maximum event age: 14400 seconds; maximum retry attempts: 2
- Temporary deny removed; DynamoDB ACTIVE; DLQ detached for Candidate B after this experiment
- Final visible and in-flight queue messages: 0

The runbook's separate OuijaIngestSendToDLQ inline policy is represented in CDK by the scoped IngestFnServiceRoleDefaultPolicy2D066896 statement. It grants sqs:SendMessage only on the exact queue ARN.

## Result

- Exhausted invocation records: 60
- Retained messages at first inspection: 20, each containing 500 intended Candidate A source events
- Initial replay: 20 messages, 10000 matching events, with an intentional duplicate challenge
- Final reconciliation: sourceEvents=10000, persistedUniqueEvents=10000, persistedEventOccurrences=10000, missingCount=0, duplicateIdCount=0, wrongGroupCount=0
- Recovery elapsed time including deny-removal propagation and healthy-canary check: 527.987 seconds
- Healthy canary: one event persisted with zero missing, duplicates, or wrong groups
- DeadLetterErrors: no datapoints returned for the captured window; no delivery-error datapoint was observed, rather than a fabricated numeric measurement

SQS deletion was not used as recovery evidence. after-drain-reconciliation.json is the authoritative event-level result.
