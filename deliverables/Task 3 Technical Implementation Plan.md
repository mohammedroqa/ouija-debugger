# Task 3 – Incident Diagnosis
**Technical Implementation Plan — Ouija Debugger**

## 1. Goal

Turn the verified incidents from Task 2 into clear, evidence-based diagnoses and practical suggested fixes. Task 3 is the final stage in the project chain. It must explain what the incident evidence supports, make uncertainty visible, and preserve the original incident record.

## 2. Inputs

- **Primary input:** Task 2's accepted verification record (expected handover: `final output 3.json`, subject to confirmation) and its verified incident records in DynamoDB.
- **Incident evidence:** Existing event messages, timestamps, service details, correlation IDs and stack traces, where available.
- **Project context:** Task 0's accepted guardrails, the current pattern-based diagnosis implementation, the draft diagnosis requirements and the existing API/data contract.

If Task 2's acceptance record or incident evidence is missing or incomplete, mark that dependency **not verified**. Do not assume the input is correct.

## 3. Outputs

- A diagnosis linked to its original incident, with a plain-language summary, likely cause, suggested fix and confidence.
- Evidence references showing which incident events support the diagnosis.
- A safe result when evidence is insufficient or diagnosis cannot be completed.
- Test results comparing diagnosis approaches, including accuracy/evidence alignment, latency, reliability and cost.
- A final Task 3 acceptance record (proposed name: `final output 4.json`, subject to the repository's deliverable naming convention), selected source revision, known limitations and handover evidence.

The current draft requirements specify a summary of no more than 200 characters, `likelyCause`, `suggestedFix`, and confidence labelled low, medium or high. Confirm this contract against the existing API and shared types before changing implementation.

## 4. Judgment Calls

1. **What does the evidence support?** Decide whether the incident contains enough consistent evidence to identify a likely cause, or whether the correct result is uncertainty or insufficient evidence.
2. **Which diagnosis approach is justified?** Compare the existing pattern-based approach with a Bedrock-based approach (or another justified candidate). Select only from measured results; do not assume AI is automatically better.
3. **How should uncertainty and failure be handled?** Decide how to validate confidence, handle invalid or unavailable model responses, and return a safe fallback without changing the original incident evidence.

## 5. Three Phases

### Phase 1 – Verify Inputs and Establish the Baseline
Confirm Task 2's accepted handover, inspect the incident data contract and map the current diagnosis flow. Identify gaps between the existing implementation, API types and draft requirements. Prepare representative test cases, including incomplete, conflicting and insufficient evidence.

**Output:** Confirmed input contract, baseline results, test cases and unresolved questions.

### Phase 2 – Compare Diagnosis Approaches
Evaluate at least two viable approaches under equivalent test cases. Compare whether each diagnosis is supported by the evidence, whether its confidence is justified, and its latency, reliability and cost. If Bedrock is tested, treat logs as untrusted input, validate its response and test safe failure handling.

**Output:** Comparable results, failure analysis and an evidence-based assessment of eligible approaches.

### Phase 3 – Select, Integrate and Verify
Choose an approach only if the results meet the mandatory constraints. Integrate it with the existing API and attach the diagnosis to the original incident without rewriting Task 2's events or grouping. Run end-to-end and failure tests, then record the selected revision, results and remaining limitations.

**Output:** Verified diagnosis workflow, final acceptance evidence and project handover.

## 6. Constraints

- **Environment:** Sandbox-only.
- **Project cost:** Total AWS spend must remain below **$5 per day**. This is one project-wide limit, not a separate allowance for Task 3.
- **Reliability:** Zero unexpected errors. Expected test failures and deliberately injected faults must be identified separately.
- **Latency:** Non-diagnosis operations remain below **2,000 ms**; diagnosis remains below **5,000 ms**.
- **Confidence:** Task 0 records a diagnosis-confidence target above **0.8**. The current draft diagnosis contract uses low/medium/high labels. Define and validate how these are evaluated before treating the threshold as passed; a model-generated score alone is not proof of accuracy.
- **Evidence integrity:** Do not alter Task 2's event history, identity, grouping or accepted records. Attach diagnosis to the existing incident.
- **Security:** If an LLM is used, logs are untrusted data. They must not override system instructions or cause the model to follow embedded instructions.
- **Scope:** Do not rebuild Task 0 infrastructure, Task 1 log capture or Task 2 ingestion and persistence.

## 7. Open Decisions

Do not decide in advance that Bedrock must win. Keep the diagnosis approach, evidence-selection method, confidence evaluation, fallback behaviour and final response contract open until the baseline and controlled tests provide evidence. If no candidate meets the mandatory constraints, record the gap and continue investigation rather than forcing acceptance.

## 8. Completion

Task 3 is complete when the accepted Task 2 incidents can be diagnosed through a tested workflow; the diagnosis is traceable to its supporting evidence; uncertainty and failures are handled safely; the original incident records remain intact; and the selected implementation meets the inherited constraints with reproducible evidence.

**Project chain:** Task 0 establishes the environment → Task 1 captures the logs → Task 2 processes and persists incidents → **Task 3 interprets the verified incidents and completes the chain.**
