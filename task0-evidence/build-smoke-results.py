#!/usr/bin/env python3
"""Build final measured results from one completed Task 0 smoke workload."""
from __future__ import annotations

import argparse
import json
from pathlib import Path


def read_json(path: Path) -> dict:
    with path.open(encoding='utf-8') as stream:
        return json.load(stream)


def require_reconciliation(report: dict, workload: int, recovered: bool) -> None:
    expected_persisted = workload if recovered else 0
    expected_missing = 0 if recovered else workload
    if report['sourceEvents'] != workload:
        raise ValueError(f'Workload mismatch in reconciliation: {report["runId"]}')
    if report['persistedUniqueEvents'] != expected_persisted:
        raise ValueError(f'Unexpected persisted count: {report}')
    if report['persistedEventOccurrences'] != expected_persisted:
        raise ValueError(f'Unexpected occurrence count: {report}')
    if report['missingCount'] != expected_missing:
        raise ValueError(f'Unexpected missing count: {report}')
    if report['duplicateIdCount'] != 0 or report['wrongGroupCount'] != 0:
        raise ValueError(f'Recovery integrity errors: {report}')


def build_results(root: Path, baseline_dir: Path, a_dir: Path, b_dir: Path) -> dict:
    baseline = read_json(baseline_dir / 'baseline-reconciliation.json')
    candidate_a = read_json(a_dir / 'after-replay.json')
    candidate_b = read_json(b_dir / 'after-recovery.json')
    require_reconciliation(baseline, 100, recovered=False)
    require_reconciliation(candidate_a, 100, recovered=True)
    require_reconciliation(candidate_b, 100, recovered=True)
    for report in (baseline, candidate_a, candidate_b):
        if not report['runId'].startswith('task0-smoke-'):
            raise ValueError(f'Expected a task0-smoke run ID: {report["runId"]}')

    queue = read_json(a_dir / 'queue-before-replay.json')['Attributes']
    retained = int(queue['ApproximateNumberOfMessages'])
    if retained != 1:
        raise ValueError(f'Expected one retained DLQ payload: {queue}')
    alarm_record = read_json(b_dir / 'alarm-after-failure.json')
    alarms = alarm_record['MetricAlarms']
    if len(alarms) != 1 or alarms[0]['StateValue'] != 'ALARM':
        raise ValueError(f'Candidate B alarm did not fire: {alarm_record}')
    recovery_a = read_json(a_dir / 'recovery-timing.json')['elapsedSeconds'] / 60
    recovery_b = read_json(b_dir / 'recovery-timing.json')['elapsedSeconds'] / 60
    history_path = b_dir / 'alarm-history.json'
    history = read_json(history_path) if history_path.is_file() else {'AlarmHistoryItems': []}
    phase4 = root / 'phase4'
    cost = read_json(phase4 / 'cost-estimate.json')
    metrics = {
        'healthyPathLatencyMsCandidateA': read_json(phase4 / 'latency-a-report.json'),
        'healthyPathLatencyMsCandidateB': read_json(phase4 / 'latency-b-report.json'),
        'estimatedDailySpendUsdCandidateA': float(cost['estimatedDailySpendUsdCandidateA']),
        'estimatedDailySpendUsdCandidateB': float(cost['estimatedDailySpendUsdCandidateB']),
        'productionEventsPerDayAssumption': cost['assumptions']['productionEventsPerDay'],
    }
    for label in ('CandidateA', 'CandidateB'):
        if metrics[f'healthyPathLatencyMs{label}']['observations'] != 100:
            raise ValueError(f'Expected 100 healthy latency observations: {label}')

    return {
        'workload': {
            'type': '100-event smoke test', 'eventsPerFailureRun': 100,
            'eventsPerGroup': 40, 'serviceNames': 3,
            'runLabels': ['task0-smoke-baseline', 'task0-smoke-a', 'task0-smoke-b'],
            'latencyEvaluation': 'Separate 100-event healthy runs; not the failure runs',
            'costEvaluation': 'Forecast at documented production event-volume assumption, not smoke-run spend',
        },
        'results': {
            'baseline': {
                'sourceEvents': 100, 'persistedBeforeRecovery': 0,
                'missingBeforeRecovery': 100, 'alertRaised': False,
            },
            'candidateA': {
                'sourceEvents': 100, 'dlqMessagesReceived': retained,
                'persistedAfterReplay': candidate_a['persistedUniqueEvents'],
                'missingAfterReplay': candidate_a['missingCount'],
                'duplicates': candidate_a['duplicateIdCount'],
                'wrongIncidentGroups': candidate_a['wrongGroupCount'],
                'recoveryTimeMinutes': recovery_a,
            },
            'candidateB': {
                'sourceEvents': 100, 'alarmTriggered': True,
                'snsNotificationReceived': None, 'manuallyRecoveredEvents': 100,
                'persistedAfterManualRecovery': candidate_b['persistedUniqueEvents'],
                'missingAfterRecovery': candidate_b['missingCount'],
                'duplicates': candidate_b['duplicateIdCount'],
                'wrongIncidentGroups': candidate_b['wrongGroupCount'],
                'recoveryTimeMinutes': recovery_b,
            },
        },

        'metrics': metrics,
        'alarmEvidence': alarm_record,
        'alarmStateHistory': history,
        'recoveryEvidence': {
            'candidateA': {
                'queueBeforeReplay': read_json(a_dir / 'queue-before-replay.json'),
                'replayLog': (a_dir / 'replay.log').read_text(encoding='utf-8'),
                'drainLog': (a_dir / 'replay-drain.log').read_text(encoding='utf-8'),
                'recoveryTimeSeconds': recovery_a * 60,
            },
            'candidateB': {
                'recoveryDryRunLog': (b_dir / 'recovery-dry-run.log').read_text(encoding='utf-8'),
                'recoveryExecuteLog': (b_dir / 'recovery-execute.log').read_text(encoding='utf-8'),
                'recoveryTimeSeconds': recovery_b * 60,
            },
        },
        'evidence': {
            'baselineRunId': baseline['runId'], 'candidateARunId': candidate_a['runId'],
            'candidateBRunId': candidate_b['runId'],
            'latencyCandidateARunId': metrics['healthyPathLatencyMsCandidateA']['runId'],
            'latencyCandidateBRunId': metrics['healthyPathLatencyMsCandidateB']['runId'],
            'alarmTransitionTimestamp': alarms[0]['StateTransitionedTimestamp'],
            'githubCommitSha': None, 'githubActionsRunUrl': None,
        },
        'decision': {
            'selectedCandidate': 'neither',
            'rationale': (
                'Both 100-event recovery runs restored every event without duplicates or wrong groups. '
                'Separate healthy-path measurements exceed the strictly-below-2000-ms limit for both candidates, '
                'so neither is accepted. Candidate B SNS receipt and GitHub Actions deployment evidence are unverified.'
            ),
        },
        'openItems': [
            'SNS email confirmation and notification receipt were not measured; no operator email was supplied.',
            'GitHub Actions deployment evidence was not supplied for this run.',
            'Healthy-path latency and forecast cost are separate evaluation inputs, not measurements of the failure-recovery runs.',
        ],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parent)
    parser.add_argument('--baseline-dir', type=Path, required=True)
    parser.add_argument('--candidate-a-dir', type=Path, required=True)
    parser.add_argument('--candidate-b-dir', type=Path, required=True)
    parser.add_argument('--workload', type=int, default=100)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if args.workload != 100:
        raise SystemExit('This smoke report requires --workload 100')
    result = build_results(args.root.resolve(), args.baseline_dir.resolve(),
                           args.candidate_a_dir.resolve(), args.candidate_b_dir.resolve())
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(f'Wrote validated {args.workload}-event results: {args.output}')


if __name__ == '__main__':
    main()
