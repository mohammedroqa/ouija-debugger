# Task 2 – Log Ingestion and Incident Persistence
**Technical Implementation Plan — Ouija Debugger**  
**Prepared:** 8 December 2026

## 1. Goal

The goal of Task 2 is to build and verify a reliable, fault-tolerant log ingestion and incident persistence pipeline. Using Task 1’s accepted log delivery contract, it must correctly identify, deduplicate, group and persist events despite concurrent writes, duplicate deliveries, out-of-order timestamps and partial failures. The implementation must preserve evidence, prevent silent data loss, enforce incident capacity limits, and satisfy inherited performance, reliability, security and cost guardrails before handover to Task 3.

## 2. Inputs and Outputs

### Inputs

- **Primary input:** Task 1’s accepted verification record and pinned source revision, including the CloudWatch subscription-delivery contract, log-group/source details, event envelope, representative fixtures and evidence that the source-to-ingestion delivery path is accepted.
- **Runtime input:** CloudWatch Logs subscription events containing a base64-encoded, gzip-compressed payload. The decoded payload includes log-group and log-stream metadata plus log events with identifiers, timestamps and messages.
- **Application event data:** Structured victim-service log messages containing fields such as message, level, service, correlation identifier, application timestamp and stack trace, where present.
- **Inherited constraints:** Task 0’s sandbox-only execution, project-wide AWS spend below $5/day, zero unexpected errors, non-diagnosis latency below 2,000 ms and applicable configuration/security requirements. The diagnosis threshold below 5,000 ms remains a project-level constraint, but diagnosis is outside Task 2’s implementation scope.
- **Prerequisite:** The accepted Task 1 verification record and exact source revision must be pinned before real delivery is treated as verified. Synthetic direct-invocation fixtures support testing but do not independently prove real CloudWatch subscription delivery.

### Outputs

- **Primary output:** Verified, structured incident records persisted in DynamoDB and consumable by Task 3 through the agreed downstream contract.
- **Evidence outputs:** Baseline report; versioned implementation candidates; automated correctness and integration tests; controlled-test dataset; candidate comparison and eligibility assessment; failure analysis; final verification results; and acceptance record.
- **Operational outputs:** Documented event identity and grouping rules, deduplication behaviour, timestamp semantics, persistence/write strategy, bounded retry and recovery policy, 50-event retention behaviour, and identity-level overflow accounting.
- **Handover package:** Exact selected source revision, deployment/configuration references, test evidence, known limitations and unresolved risks. Task 2 does not produce diagnoses or replace Task 1’s source infrastructure.

## 3. How This Continues the Parent Task

Task 2 continues Task 1 by transforming its accepted CloudWatch log-delivery output into reliable, structured and persistent incident records. Task 1 owns the log source and delivery mechanism; Task 2 owns decoding, parsing, event identification, deduplication, grouping, retry handling and persistence. Task 2 inherits Task 0’s validated environment and acceptance guardrails without changing previously accepted work. Its verified incident records become the trusted input to Task 3’s diagnosis stage.

## 4. Judgment Calls

### 1. Event Integrity and Incident Management
Determine how to identify unique events, group them into the correct incidents, handle duplicate and out-of-order deliveries, and preserve accurate timestamps. Establish how to enforce the 50-event capacity limit while explicitly accounting for overflow without silently losing evidence.

### 2. Persistence and Failure-Recovery Strategy
Determine which DynamoDB write strategy provides reliable, consistent and idempotent persistence under concurrent writes. Evaluate conditional writes, retries, backoff and partial-failure recovery without introducing duplicate records or losing committed events.

### 3. Evidence-Based Implementation Selection
Determine which implementation satisfies mandatory acceptance criteria using controlled testing and measurable evidence. Compare correctness, reliability, performance and cost under normal and failure scenarios. Reject candidates that fail mandatory requirements, and select a winner only when the evidence supports it.

## 5. Three-Phase Workflow

### Phase 1 – Baseline Investigation and Candidate Development
Establish the existing ingestion pipeline’s correctness, reliability and performance against Task 1’s accepted delivery contract and Task 0’s inherited guardrails. Identify gaps in event identity, parsing, grouping, deduplication, persistence and failure recovery. Use these findings to develop alternative implementation candidates and reproducible correctness tests.

**Inputs:** Accepted Task 1 record and pinned revision; Task 0 guardrails; current ingestion code, infrastructure and downstream data contract; representative real and synthetic test fixtures.  
**Outputs:** Baseline investigation report; identified gaps; reproducible test scenarios; versioned candidate designs/implementations; automated correctness tests.

### Phase 2 – Controlled Testing and Comparative Evaluation
Evaluate each candidate using equivalent workloads covering concurrent writes, duplicate deliveries, out-of-order events, partial failures, retries, replay and capacity overflow. Measure data integrity, reliability, performance and cost. Investigate unexpected results and determine which candidates satisfy mandatory acceptance criteria.

**Inputs:** Phase 1 baseline, candidates, test fixtures, test methodology and mandatory acceptance criteria.  
**Outputs:** Comparative test dataset; per-scenario results; failure analysis; measured cost and latency; candidate eligibility assessment; documented evidence gaps.

### Phase 3 – Final Selection and Verification
Select the strongest eligible candidate based on measured evidence. Verify the exact selected revision through combined failure scenarios and inherited acceptance guardrails. Confirm event preservation, deduplication, incident grouping, overflow accounting and persistence consistency before producing the verified implementation, acceptance evidence and handover package for Task 3.

**Inputs:** Phase 2 comparative evidence; eligible candidates; acceptance criteria; exact candidate revisions; unresolved risks requiring verification.  
**Outputs:** Verified implementation and exact revision; final persistence strategy; combined-scenario verification report; acceptance evidence; limitations and Task 3 handover package.

## 6. How Complexity Increases Across the Phases

The work becomes progressively more complex as each phase builds on the findings and unresolved challenges of the previous one. Phase 1 investigates individual ingestion and persistence behaviours, identifies weaknesses and develops alternative solutions. Phase 2 exposes those candidates to interacting conditions such as concurrency, duplicate deliveries, out-of-order events, partial failures and capacity overflow, where solving one problem may introduce another. Phase 3 brings these findings together through an evidence-based implementation decision and verification of the selected revision against combined failure scenarios and inherited acceptance criteria. The progression moves from understanding the problem, to challenging competing solutions, to demonstrating that the final system is reliable.

## 7. Real Constraints and Acceptance Boundaries

- **Budget:** Total project AWS spend must remain below $5 per day; this is a project-wide cap, not a separate allowance per phase. It constrains workload volume, test duration and infrastructure usage.
- **Environment:** Work and testing remain sandbox-only. Task 2 must not affect production systems or recreate Task 1 infrastructure.
- **Reliability:** Zero unexpected errors; no unexplained missing events, duplicate records or corrupted incident state. Deliberately injected and expected failures must be distinguished from unexpected failures.
- **Performance:** Non-diagnosis latency remains below 2,000 ms. Diagnosis latency below 5,000 ms is an inherited project-level threshold, but diagnosis is not implemented or benchmarked as a Task 2 feature.
- **Capacity:** No incident may retain more than 50 events. Additional unique events must be explicitly accounted for, with retained and overflow identities distinguishable and non-overlapping.
- **Ownership:** Consume Task 1’s accepted contract without rebuilding its source/delivery components; provide verified incident records to Task 3 without implementing diagnosis.
- **Evidence:** Missing or inconclusive evidence is marked **not verified**. Deployment success or a synthetic direct invocation alone is not sufficient proof of end-to-end CloudWatch delivery or acceptance.

## 8. Open Decisions – Do Not Pre-Decide

The plan defines what must be answered, not the answers themselves. Event identity and grouping semantics, timestamp precedence, late-arrival behaviour, DynamoDB write strategy, retry limits, recovery semantics and overflow representation remain open until tested. Candidate performance, reliability and cost must be compared using equivalent workloads. No implementation strategy is presumed to be the winner. If no candidate satisfies every mandatory criterion, the work returns to candidate development or targeted investigation rather than forcing acceptance.

## 9. Final Acceptance and Handover

Task 2 is complete only when the exact selected revision has passed final verification against the accepted Task 1 input contract and inherited Task 0 guardrails. Evidence must demonstrate correct decoding and parsing, event identity, deduplication, grouping, timestamp handling, idempotent persistence, bounded retries, the 50-event retention limit, identity-level overflow accounting and recovery from tested failures. The handover must include the verified revision, test results, final data contract, persistence strategy, known limitations and unresolved risks so Task 3 can consume trusted incident records.
