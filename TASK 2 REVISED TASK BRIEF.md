# Task 2 — Reliable Ingestion and Complete Incident Evidence

**Revision:** 2.0  
**Purpose:** Replace the broad Task 2 wording with a concrete, evidence-led change to the existing Ouija Debugger application.

---

## Goal

Improve the existing Ouija Debugger ingest path so that every qualifying CloudWatch log event has an idempotent persisted effect (one durable record per stable source-event ID) or is explicitly reported as failed/quarantined. Events must not disappear silently when a service produces more than 50 errors in one 60-second incident window, when CloudWatch retries a delivery, or when the ingest Lambda is under memory pressure.

The task will compare two working implementations:

1. **Direct, bounded ingestion:** retain the current CloudWatch Logs subscription-to-Lambda path, but decode and process the batch in bounded chunks and persist events with stable source identities.
2. **Queue-buffered ingestion:** add a small subscription-adapter Lambda and an SQS queue/DLQ between CloudWatch Logs and the persistence worker. The worker uses bounded batches and partial-batch failure reporting.

Both candidates must preserve the current 60-second service grouping and existing API contract while making the full event set recoverable. The incident's 50-event limit may remain as a display/diagnosis preview limit; it must no longer be a data-loss limit. Events beyond the preview must be stored separately and counted. Store individual event records so a group of long messages/stacks cannot push one incident item beyond DynamoDB's 400 KB item ceiling.

The selected implementation must demonstrate all of the following in the sandbox:

- **Zero missing unique events** across the defined test cases. Every generated CloudWatch event ID must be accounted for as persisted or explicitly quarantined with a visible failure state; a silent drop is a failure.
- **No duplicate persisted event records** when the same source payload is delivered or replayed more than once.
- **Ingest handler p95 duration below 2,000 ms** for the defined controlled workloads.
- **Non-diagnosis HTTP route p95 latency below 2,000 ms**, preserving the inherited Task 0 guardrail.
- **Estimated total project spend below $5 per day**, calculated from measured invocation, event, storage, and queue volumes and an explicitly stated daily traffic envelope.
- The comparison uses a fixed Task 2 planning envelope of **10,000 matching error/warn events per day**, **1 KiB average serialized event size**, **a 100-event burst inside one 60-second window**, and **up to five concurrent producers**. This is a test envelope for cost comparison, not a claim about production traffic; replace it only if the accepted Task 0/1 traffic evidence supplies a different envelope.
- The evidence must show the selected candidate improves actual event persistence and incident visibility, not merely that a different Lambda memory value was deployed.

CloudWatch source-to-DynamoDB delivery delay must be measured and reported separately from Lambda handler duration and HTTP route latency. Do not describe the 2-second application latency target as a guaranteed CloudWatch subscription delivery time. CloudWatch subscription metrics are published in the AWS/Logs namespace; interpret them at the subscription-filter dimensions and keep forwarding evidence distinct from DynamoDB persistence evidence.

---

## Expertise

### Specific fault to investigate

The current implementation has a **confirmed silent event-loss defect** in `services/ingest/index.ts` and a separate item-size failure mode:

- `groupEvents()` creates a group for each service and 60-second window.
- It appends an event only while `existing.length < MAX_EVENTS_PER_INCIDENT`.
- `MAX_EVENTS_PER_INCIDENT` is 50.
- When event 51 and later arrive in the same group, they are ignored. No overflow count, warning, or failed status is emitted.
- The handler later logs `Processed ${filteredEvents.length} error/warn event(s)`, which counts the original filtered input, not the number actually retained or persisted.

The existing unit test named `caps events per group at 50` asserts that 100 input events become a group of 50. It currently treats truncation as expected behavior and does not assert that the other 50 are preserved or reported. This is a reproducible code-level loss, regardless of Lambda memory size.

There are two additional risks to investigate rather than assume:

1. **Memory and duration pressure:** `decodeCloudWatchPayload()` uses `zlib.gunzipSync()`; the handler then creates a complete decoded string, a complete parsed JSON object, a parsed-event array, a filtered array, and grouping maps before writing to DynamoDB. The CDK currently gives `ouija-ingest-fn` 512 MB and a 10-second timeout. Under a larger payload or a lower memory configuration, this allocation pattern can increase peak memory and execution time, or result in a timeout/runtime termination before all groups are persisted.
2. **Replay and update correctness:** parsed events currently discard CloudWatch's `logEvents[].id`. When an incident already exists, the handler uses `list_append` to append another batch. There is no source-event idempotency key, so redelivery can append duplicates. The 50-event limit is applied to each incoming group, not to the accumulated `events` list on the incident.

Do not state that low memory is the cause of every missing event. The 50-event cap is directly visible in the code; memory pressure, retry behavior, and partial writes must be demonstrated with measurements.

### AWS Console investigation

Use the same test correlation ID and time window throughout the investigation.

1. **Lambda execution and memory**
   - Open **AWS Console → Lambda → Functions → `ouija-ingest-fn` → Monitor → Metrics**.
   - Inspect **Invocations, Errors, Throttles, Duration, and Concurrent executions** for each controlled run.
   - Open the function's CloudWatch log group, `/aws/lambda/ouija-ingest-fn`, and inspect the START, application, END, and REPORT lines for the matching request.
   - Record the REPORT values **Duration, Memory Size, Max Memory Used, Billed Duration, and Init Duration**. Search for `Task timed out`, out-of-memory/heap errors, runtime exits, decode errors, DynamoDB failures, retry messages, and the final processed/committed counts.
   - Repeat the same workload with 256 MB, the current 512 MB, and a 1,024 MB comparison configuration. Keep the code, payload, concurrency, and test duration unchanged between memory runs.

2. **CloudWatch Logs delivery boundary**
   - Open **CloudWatch → Metrics → All metrics → AWS/Logs**.
   - Filter to the victim log group and its subscription-filter dimensions.
   - Use the controlled fixture's known log-line count and filter levels to calculate the expected number of matching events. Compare that expected matching count with **ForwardedLogEvents** for the victim log group and subscription filter; do not compare ForwardedLogEvents directly with all IncomingLogEvents when the filter intentionally excludes INFO/DEBUG lines.
   - Inspect **DeliveryErrors** and **DeliveryThrottling** with the `LogGroupName`, `DestinationType`, and `FilterName` dimensions. These expose failures/throttling at the subscription destination boundary.
   - Do not use ForwardedLogEvents as proof that the DynamoDB write succeeded; it is a delivery-boundary metric, not a persistence acknowledgement. CloudWatch documents retry behavior for retryable delivery errors, but non-retryable destination errors such as access denied are not automatically redelivered.

3. **DynamoDB persistence**
   - Open **DynamoDB → Tables → ouija-incidents → Explore table items** and inspect the incident's `pk`, `sk`, service, timestamps, event preview, and status.
   - After the new event ledger is implemented, query the related `ouija-incident-events` records and reconcile their stable source IDs against the test fixture.
   - Inspect table metrics for **ThrottledRequests**, **SystemErrors**, **ConsumedWriteCapacityUnits**, and **SuccessfulRequestLatency** where those metrics are emitted. Correlate write failures with the ingest Lambda log stream.

4. **Queue candidate only**
   - Open **SQS → Queues → the Task 2 ingest queue** and inspect visible/in-flight messages, oldest-message age, and the DLQ.
   - In CloudWatch, inspect **ApproximateAgeOfOldestMessage**, **ApproximateNumberOfMessagesVisible**, **NumberOfMessagesDeleted**, and DLQ depth. A non-empty DLQ or an increasing oldest-message age is not a passing result.

### Likely inexperienced-engineer mistake

An inexperienced engineer may see an HTTP 200 from `/simulate`, a non-empty incident in `/incidents`, or a log line saying that 100 events were processed and conclude that all 100 were saved. That conclusion is not supported: the current grouping code retains at most 50 per group, the simulator reports the number it generated, and the handler's processed log counts filtered input rather than persisted unique event IDs.

Another likely mistake is to increase Lambda memory and treat a faster invocation as proof that event loss is fixed. More memory cannot repair the deterministic 50-event truncation or duplicate appends on replay. The engineer must reconcile source event IDs with persisted event IDs.

**Technical references**

- [CloudWatch Logs subscription filters: payload format and unique event IDs](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/SubscriptionFilters.html)
- [CloudWatch Logs metrics: IncomingLogEvents, ForwardedLogEvents, DeliveryErrors, and DeliveryThrottling](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CloudWatch-Logs-Monitoring-CloudWatch-Metrics.html)
- [Lambda REPORT log fields for Node.js](https://docs.aws.amazon.com/lambda/latest/dg/nodejs-logging.html)
- [Lambda memory configuration](https://docs.aws.amazon.com/lambda/latest/dg/configuration-memory.html)
- [Lambda with SQS: failure handling and partial batch responses](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-errorhandling.html)
- [Configuring an SQS event source mapping and DLQ](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html)
- [DynamoDB item-size limits (400 KB) and transaction constraints](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Constraints.html)

---

## Workflow

The decision remains open until the two candidates have been implemented and tested against the same fixtures. Do not decide in advance that either higher memory or a queue is the answer.

### Phase 1 — Map the current path and reproduce the loss

**Starting path:** `services/victim/index.js` → victim Lambda CloudWatch log group → subscription filter in `infra/lib/ouija-stack.ts` → `services/ingest/index.ts` → DynamoDB `ouija-incidents`.

1. Record the current branch/commit, CDK memory (512 MB), timeout (10 seconds), table schema, subscription-filter pattern, and current test results.
2. Use the existing `/simulate` custom scenario to generate events for one service with timestamps inside the same 60-second window. Use test batches of **1, 5, 50, 51, and 100** events. Give every generated CloudWatch log event a stable ID and keep a manifest of the expected IDs.
3. Replay the exact same 50- and 100-event payloads twice. Also run concurrent requests whose events fall in the same service/window.
4. Run the identical large-payload fixture with short messages and with maximum-length configured message/stack fields. Test at **256 MB, 512 MB, and 1,024 MB** while keeping the 10-second timeout and all other variables fixed.
5. For each run, reconcile:
   - expected unique source IDs;
   - unique event IDs persisted;
   - duplicate deliveries;
   - events beyond the 50-event preview;
   - failed, retried, or quarantined records;
   - handler duration and maximum memory used.
6. Separately run the real `/victim/break` path to verify the CloudWatch subscription filter. The existing `/simulate` route invokes the ingest Lambda directly with `RequestResponse`; it is useful for deterministic handler tests but does **not** prove the CloudWatch subscription delivery path.

**Phase 1 output:** A baseline table showing the exact loss/replay/memory behavior, the failing payload and memory configuration, and evidence from Lambda, CloudWatch Logs, and DynamoDB. Do not continue if the fixture IDs cannot be reconciled.

### Phase 2 — Implement Candidate A: direct, bounded, idempotent ingestion

Keep the existing direct subscription filter to `ouija-ingest-fn`. Change the implementation rather than merely changing its memory allocation:

1. Retain each CloudWatch `logEvents[].id`, along with `logGroup`, `logStream`, timestamp, service, and correlation ID. Derive a stable source key from the log-group, log-stream, and event ID.
2. Replace full-payload synchronous decompression and whole-batch materialization with a streaming decode/parse path (for example, Node's `createGunzip()` with an incremental JSON parser). Keep only a bounded working set of events in memory.
3. Persist every unique event as a separate item in a new on-demand `ouija-incident-events` table, keyed by incident identity and stable source-event key. Use conditional/idempotent writes so a repeated delivery cannot create a second copy.
4. Keep the existing incident record as a bounded summary and compatibility preview. Retain up to 50 preview events, but store all overflow events in the event table. Add explicit total, preview, overflow, duplicate, and ingest-completeness fields. Do not increment counters for a duplicate delivery.
5. Make write failures visible and retryable. The handler must not log a group as committed until the corresponding event writes have succeeded. If any event remains unpersisted, record an incomplete/failed state and surface the failure; do not emit a success-only processed count.
6. Update the incident API so `eventCount` reflects the full unique event count, not `incident.events.length`. Add a paginated event-detail read for the full event ledger while preserving the existing summary response.
7. Use bounded write concurrency and record the actual batch size, attempts, and commit result. The concurrency value is a measured implementation parameter, not an assumed performance improvement.

**Candidate A implementation detail:** Use Node's `createGunzip()` with an incremental JSON event parser (add and lock a maintained streaming parser dependency rather than calling `gunzipSync()` and `JSON.parse()` on the full payload). The parser should yield one log event at a time into a bounded working buffer. Use the same persistence module for both candidates: for each chunk, issue a DynamoDB `TransactWriteItems` operation containing conditional event-item puts and one incident-summary update that increments the unique-event count. Keep each transaction to at most 25 event puts plus the summary update. If a conditional event put indicates a duplicate, strongly-read the affected keys, remove already-persisted IDs, and retry only unseen events; if a transaction conflict or throttling occurs, use bounded exponential backoff with jitter. This makes the event records and summary count change atomically for each chunk. The first event must create the summary conditionally; a competing creator must re-read and continue against the existing summary.

**Candidate A hypothesis:** Keeping the direct path should have the lowest component count and queue overhead. Streaming and idempotent event writes should remove the known cap-loss, item-size, and replay-duplication defects, but the candidate may still be vulnerable to burst pressure and failed subscription delivery at the direct Lambda boundary.

### Phase 3 — Implement Candidate B: buffered ingestion with replay and DLQ

Build a separate candidate so it can be measured without contaminating Candidate A:

1. Change the CloudWatch subscription destination to a small `ouija-ingest-forwarder-fn`. It validates and streams the subscription payload, then sends bounded event batches to a new SQS standard queue. It must return success only after every batch has been accepted by SQS; a failed send must be surfaced, not logged as success.
2. Make the existing `ouija-ingest-fn` the SQS consumer. Configure a bounded batch size (start at 10 messages), partial batch failure reporting (`ReportBatchItemFailures`), a source queue redrive policy, and a separate dead-letter queue.
3. Set the source queue visibility timeout to at least six times the consumer Lambda timeout. Set a documented receive-count threshold (at least five) before moving a repeatedly failing message to the DLQ.
4. Reuse the same source-event identity, event ledger, incident grouping, and transactional persistence module as Candidate A. Keep each SQS message below a documented safe payload size (for example, 192 KiB), chunk a CloudWatch payload into messages, and check every per-entry `SendMessageBatch` result. If any message send fails, return an error so CloudWatch can retry the original delivery; already accepted chunks may be sent again, so idempotent writes are still mandatory.
5. Configure the SQS event source mapping with batch size 10, `ReportBatchItemFailures`, and a zero/short batching window. The worker must return each failed SQS `messageId` in `batchItemFailures`; successfully processed messages must not be reported as failed. SQS delivers at least once, so duplicates are expected and must be harmless. Set queue visibility timeout to at least six times the worker Lambda timeout and configure a DLQ redrive threshold of five receives.
6. Update `services/simulate/index.ts` so the buffered candidate can be exercised through the forwarder/queue boundary rather than bypassing it with a direct invocation. Keep a direct deterministic fixture path for unit-level handler tests.
7. Add an operational replay step for DLQ messages and verify that replay does not duplicate event records.

**Candidate B hypothesis:** The queue should absorb short bursts and give failed messages a retry/DLQ path after the forwarder accepts them. It adds another Lambda, SQS request cost, queue delay, IAM/configuration, and operational work. It may therefore fail the latency or daily-cost gate even if its recovery evidence is stronger.

### Phase 4 — Run the controlled comparison and select

Deploy each candidate in an isolated sandbox stack or clearly separated resource namespace. Do not send the same fixture to both candidates' production tables.

For each candidate:

- Run the **1, 5, 50, 51, and 100 event** cases, duplicate replays, concurrent same-window bursts, a 100-event fixture with long stack fields, and the larger synthetic memory-pressure fixture.
- Repeat each workload at least **30 times** at 256 MB, 512 MB, and 1,024 MB where that candidate's worker memory is adjustable.
- Run both a deterministic direct fixture and a real CloudWatch `/victim/break` subscription test.
- Run at least **30 measured repetitions per candidate and workload** after separate warm-up runs. Record p50/p95/max ingest-handler duration, p50/p95 source-to-persistence delay, p50/p95 `/simulate` or queue-acceptance HTTP latency, Max Memory Used from Lambda REPORT lines, Lambda Errors/Throttles, CloudWatch DeliveryErrors/DeliveryThrottling, DynamoDB transaction cancellations/throttles, queue age/retries/DLQ depth (Candidate B), and event reconciliation counts. Include cold-start samples separately and state whether the 2-second p95 gate is being assessed on all samples or warm-only samples; the gate applies to the agreed acceptance population, not just the fastest warm runs.
- Calculate the daily cost estimate from the observed request and data volumes using the actual daily traffic envelope. Include Lambda GB-seconds and requests, CloudWatch Logs ingestion/forwarding, DynamoDB writes and storage, plus SQS requests and storage for Candidate B. State the assumed events/day and average payload bytes. Do not use a hard-coded $0 estimate or treat a configured memory size as a cost measurement.

### Selection rule

Reject a candidate if **any** unique test event is missing without an explicit, inspectable failure record; if duplicate event records are created; if the handler p95 is 2,000 ms or higher; if any non-diagnosis API route p95 is 2,000 ms or higher; or if its estimated daily total is $5 or more.

Among candidates that pass every gate, select the one with the lower measured daily cost and simpler recovery/operational burden. If Candidate A passes all gates, prefer its simpler direct path unless Candidate B demonstrates a material reliability benefit without violating latency or cost. If Candidate A fails under burst or memory pressure and Candidate B passes all gates, select Candidate B. If neither passes, do not claim completion: revise the implementation and repeat the comparison.

Keep CloudWatch source-to-persistence delay separate in the results. Measure it from the test source timestamp to the first durable persistence acknowledgement; do not assign it the 2-second Lambda execution or HTTP route target, and do not claim an unmeasured delivery-time guarantee.

**Phase 4 output:** A comparison table, the selected implementation with measured reasons, raw run evidence, and an explicit pass/fail decision against every gate.

---

## Starting Input

Task 2 starts from the actual Ouija Debugger implementation on the repository's `main` branch, not from the aspirational file layout in the older design note.

### Existing source and current behavior

| Existing component | Current behavior | Relevance to the suspected fault |
|---|---|---|
| `services/victim/index.js` | `POST /victim/break` writes a structured JSON error with `console.error`; it includes level, message, service, correlation ID, timestamp, and stack. | Real source used to exercise the CloudWatch Logs subscription filter. Keep its source contract stable for this task. |
| `services/simulate/index.ts` | Builds a CloudWatch-shaped payload with `logEvents[].id`, timestamps, and JSON messages; gzip/base64 encodes it; invokes `ouija-ingest-fn` synchronously using `RequestResponse`. | Deterministic test entry point. It currently bypasses CloudWatch delivery and should not be mistaken for a subscription-filter end-to-end test. |
| `infra/lib/ouija-stack.ts` | Creates `ouija-victim-fn` and `ouija-ingest-fn`; ingest is Node.js 24, 512 MB, 10 seconds; the victim log group has an ERROR/FATAL/WARN subscription filter directly to ingest. | Defines the current memory/timeout and direct delivery architecture. |
| `services/ingest/index.ts` | Uses `gunzipSync`, parses the entire JSON payload, maps every log line, groups by service and 60-second window, and stores at most 50 events per group. A conditional Put creates an incident; a conditional failure leads to a `list_append` update. | Main implementation to change. It drops events past 50, discards CloudWatch event IDs, and appends retries without source-event deduplication. |
| `services/ingest/ingest.test.ts` | Tests parsing, gzip decoding, grouping, and mocked DynamoDB behavior. One test currently asserts the 50-event cap; handler tests use a mocked DynamoDB client. | Extend these tests so the 51st+ event is preserved, duplicate delivery is idempotent, and failed writes cannot be reported as committed. |
| `services/api/index.ts` | Lists incidents with a DynamoDB Scan and calculates `eventCount` from `item.events.length`; detail returns only the first 10 events. | Must expose the true stored-event count and completeness/overflow information rather than reporting the summary preview as the full set. |
| `services/diagnose/index.ts` | Reads the incident summary and uses up to five events to generate the current simulated diagnosis. | Keep the current diagnosis contract working. Task 2 should make full event evidence available for the next diagnosis improvement without changing the diagnosis algorithm prematurely. |
| `web/src/main.tsx` | Displays `eventCount` from the API and renders incident details. | Update the UI to show the total count and an explicit incomplete/overflow warning when the incident is not fully ingested. |
| `.kiro/specs/log-ingest/requirements.md`, `design.md`, `tasks.md` | Describe the ingest intent, but the design note refers to `services/ingest/src/decode.ts`, `parse.ts`, `group.ts`, and `handler.ts`, which do not match the current single-file implementation. | Correct these specifications as part of the task so future engineers follow the actual source layout and acceptance behavior. |

### Inherited constraints and evidence

- Task 0 sandbox-only deployment and **$5/day total project cap**.
- Non-diagnosis HTTP route latency **strictly below 2,000 ms**.
- Current ingest Lambda timeout **10 seconds** and memory setting **512 MB**; these are the starting configuration, not a preselected final configuration.
- Current grouping contract: same service and **60-second window**.
- Existing display/diagnosis preview: **50 events**; this must not mean 50 is the maximum number of events stored.
- Existing parser message limit: **2,000 characters**; existing stack truncation: **10,000 characters**.
- Task 1 source/log contract and test fixtures must remain compatible.

The repository contains `TASK 1 IMPLEMENTATION COMPLETE.md`. It claims that 40/40 project tests passed and CDK synthesis succeeded, but it is a completion summary rather than the raw test output, CI run, or measured AWS runtime evidence. Re-run the tests and CDK synthesis at the start of Task 2 and preserve their actual output. Also reconcile one configuration discrepancy before treating the Task 1 note as authoritative: that note claims ingest reserved concurrency is 5, but the current `infra/lib/ouija-stack.ts` source does not set `reservedConcurrentExecutions` on `ouija-ingest-fn`. Record the deployed value from the Lambda console and correct the documentation/source mismatch.

---

## Changes

This task must leave the running Ouija Debugger application with a demonstrably safer ingest and incident-evidence path.

| Existing component | Concrete change | New behavior / verification |
|---|---|---|
| `services/ingest/index.ts` | Keep CloudWatch event IDs and source metadata; add bounded decode/parse and bounded write processing; remove silent truncation; add explicit retry/commit accounting. | Events are persisted individually and idempotently; no group is reported committed until its writes succeed. |
| New `ouija-incident-events` DynamoDB table | Add on-demand event storage keyed by incident identity and stable source-event ID. | All unique events, including events beyond the 50-event preview, remain queryable and replay-safe. |
| Existing `ouija-incidents` table | Retain the summary item and bounded event preview; add true unique-event total, overflow/duplicate counts, and ingest completeness status. | The 50-event display preview remains bounded without discarding the full event evidence. |
| `infra/lib/ouija-stack.ts` | Add the event table and least-required grants. Add an isolated CDK switch/stack configuration for the direct and queue candidates; for Candidate B add the forwarder, SQS queue, DLQ, and partial-batch event source mapping. | Both architectures can be deployed and measured independently in the sandbox. |
| `services/simulate/index.ts` | Preserve stable fixture IDs and add deterministic 51/100-event, replay, same-window, and large-message scenarios. Allow the queue candidate to use its actual adapter/queue path. | The same known event set can be replayed against both candidates and reconciled after persistence. |
| `services/ingest/ingest.test.ts` | Replace the current cap-only expectation with tests for all-event preservation, event identity, duplicate redelivery, out-of-order events, concurrent updates, and write failures. Add integration tests using a real sandbox table. | Test success requires exact source-ID to stored-ID reconciliation, not merely a non-empty incident. |
| `services/api/index.ts` | Report total unique events and ingest completeness. Add paginated access to the full event ledger while preserving current incident summary fields. | The application no longer tells a user that 50 preview events are the full incident when more were captured. |
| `web/src/main.tsx` | Show the full event count and a visible warning/state when ingest is partial, overflow exists, or records are awaiting retry/replay. | Operators can see the difference between a complete incident and an incomplete evidence set. |
| `.kiro/specs/log-ingest/*` | Align requirements, design, and tasks with the real code layout, new event schema, failure/replay behavior, and acceptance tests. | Future implementation work has a truthful, current starting contract. |

The victim source format and the existing diagnosis algorithm are intentionally held stable unless the comparison proves an integration change is necessary. This isolates the ingest improvement and keeps the downstream contract compatible.

---

## Final verification and acceptance

A passing implementation must include all of this evidence:

1. **Event reconciliation:** For every test batch, the expected unique source IDs equal the unique event IDs stored in DynamoDB. The 51st and 100th events are present in the event ledger even though the incident preview is capped at 50.
2. **Replay safety:** Replaying an identical payload changes neither the number of unique event records nor the incident's unique-event count. Duplicate delivery is counted separately.
3. **Failure visibility:** Injected persistence failures produce an explicit failed/partial state, retry evidence, or a DLQ record. They never produce a false complete status.
4. **Memory and latency:** Report p50/p95/max Lambda duration, Max Memory Used, Errors and Throttles for 256 MB, 512 MB, and 1,024 MB configurations. The selected configuration must meet the p95 ingest duration and non-diagnosis route latency limits.
5. **CloudWatch delivery:** Reconcile source/forwarded event metrics and record DeliveryErrors/DeliveryThrottling. Keep this separate from persistence reconciliation.
6. **Cost:** Provide the daily cost calculation with event volume/day, average payload size, Lambda request/GB-second use, CloudWatch log volume, DynamoDB writes/storage, and SQS costs where applicable. The total must be below $5/day.
7. **Application behavior:** Use the web UI to show an incident with more than 50 events, verify the full count, open paginated details, and show a visible warning if any event remains unpersisted or in the DLQ.
8. **Regression:** Existing parser, grouping-window, API, and diagnosis tests continue to pass.

Do not fill measured output values with examples or placeholders and mark them as passed. When evidence is missing, the criterion remains **Not verified**.

---

## Chain to the next task

Task 2 must hand Task 3 a more reliable evidence source, not another report-only artifact.

After this change, every captured event has a stable source identity, durable storage, and an explicit relationship to its incident. The incident summary exposes the true unique-event count and whether ingestion is complete; the full event ledger can be queried page by page. Task 3 can therefore improve diagnosis using the complete, traceable event set instead of unknowingly diagnosing from a silently truncated 50-event sample.

The next task can build on this by selecting relevant events, tracing correlations, comparing candidate diagnoses, and measuring diagnosis quality against the full persisted incident evidence. Task 2 does not pre-decide that diagnosis logic; it supplies the reliable evidence required to judge it.
