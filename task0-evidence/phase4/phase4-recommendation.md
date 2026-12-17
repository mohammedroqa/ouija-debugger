# Task 0 - Final recommendation

Selected outcome: Neither candidate as currently measured.

Candidate A is the preferred recovery design to revisit after performance and delivery evidence are corrected because it automates retained-payload recovery without requiring an operator to select and replay missing IDs. It is not an acceptance-passing selection.

## Decision matrix

| Criterion | Candidate A: SQS DLQ | Candidate B: CloudWatch alert and manual recovery |
|---|---:|---:|
| Source events | 10,000 | 10,000 |
| Persisted after recovery | 10,000 | 10,000 |
| Missing after recovery | 0: PASS | 0: PASS |
| Duplicate IDs | 0: PASS | 0: PASS |
| Wrong incident groups | 0: PASS | 0: PASS |
| Healthy latency observations | 100 | 100 |
| Min / p50 / p95 / max latency | 2,329 / 2,353.5 / 2,383.05 / 2,388 ms: FAIL | 2,550 / 2,584.5 / 2,607 / 2,609 ms: FAIL |
| Estimated daily cost | $1.175869/day: PASS | $1.189109/day: PASS |
| Recovery elapsed time | 527.987 seconds including IAM propagation and delayed canary reconciliation | Not reconstructed after interrupted runner; manual recovery and final reconciliation completed separately |
| Operator effort | Replay invocation and verification after writes are restored | Alarm acknowledgement, reconciliation, dry-run review, manual recovery invocation, and verification |
| Notification evidence | DLQ retained payloads; no observed DeadLetterErrors datapoints | Metric sum 60 and verified 2026-12-16T20:09:12Z OK-to-ALARM transition; SNS email receipt NOT VERIFIED |

## Evidence supporting the decision

- The unrecovered baseline remains 10,000 source events, 0 persisted, and 10,000 missing.
- Both candidates recovered every expected source ID exactly once in its original service/60-second incident group.
- Both exceeded the strictly-below-2,000-ms healthy-path maximum in all measured observations. Neither meets that acceptance criterion.
- Both modeled daily costs are below $5/day at the documented 1,000,000-event/day planning assumption. These forecasts are not actual per-candidate account charges.
- Candidate B requires substantially more operator effort than replaying a retained DLQ payload. Candidate A still requires operational replay automation, monitoring, and access restoration before it can recover.

## Acceptance limits not met or not measured

- Healthy-path maximum latency below 2,000 ms: NOT MET by either candidate.
- SNS email subscription confirmation, delivery, and receipt: NOT VERIFIED because no operator email was supplied. The alarm has the SNS topic as its action, but the topic has no confirmed subscription.
- A GitHub Actions deployment URL tied to the candidate source revision: NOT VERIFIED. The repository lacks AWS_OIDC_ROLE_ARN; local CDK deployment was used.

## Cost assumptions

The forecast uses 1,000,000 events/day, 512 bytes/event, 500 events/subscription invocation, 40 events/incident group, 512 MB Lambda memory, measured warm Lambda duration 350.14 ms, one consistent-read RRU and 40 WRUs per incident, one estimated failure day/month, three SQS requests/retained payload, and two modeled SNS notifications on that failure day. Current Price List inputs for af-south-1 are saved in this directory.

Exclusions: failure retry/replay traffic other than modeled SQS operations, unmeasured incident row size beyond one RRU, DynamoDB storage, log archival and queries, data transfer, API Gateway, victim/diagnosis functions, UI hosting, and unrelated account costs. Historical account Cost Explorer output is retained separately and is not a per-candidate forecast.

## Remaining risks

- Idempotency relies on original CloudWatch log event IDs. Different envelopes for the same application event require preserving that source ID.
- Consistent reads and version checks are necessary for concurrent replay safety and have a cost/latency impact.
- Four-day SQS retention requires timely recovery; the queue is retained but detached for Candidate B.
- The one-week log retention limits later evidence review.
- The CloudWatch alarm returns to OK when failure data ages out; the saved ALARM record is the detection evidence.
