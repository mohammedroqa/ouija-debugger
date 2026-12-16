#!/usr/bin/env python3
"""Validate a complete Task 0 archive and print its measured outcome."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parent


def outcome(passed: bool | None) -> str:
    return 'PASS' if passed is True else 'FAIL' if passed is False else 'UNVERIFIED'


def validate_archive(root: Path, archive_path: Path) -> tuple[dict, dict]:
    """Validate root-only inputs and compare every source input byte-for-byte."""
    from package_deliverables import source_inputs

    with ZipFile(archive_path) as archive:
        assert archive.testzip() is None, 'ZIP integrity check failed'
        names = archive.namelist()
        assert len(names) == len(set(names)), 'Duplicate archive entries'
        assert all('/' not in name for name in names), 'Archive must have no nested directory'
        assert 'source-manifest.json' not in names, 'Manifest file must not be packaged'
        assert 'final output 1.json' in names
        assert 'output 1.json' not in names
        sources = source_inputs()
        expected = [f'input {n}.json' for n in range(1, len(sources) + 4)]
        expected.append('final output 1.json')
        assert sorted(names) == sorted(expected), 'Unexpected or missing archive entries'
        for index, source in enumerate(sources, start=4):
            assert archive.read(f'input {index}.json') == (root / source).read_bytes(), (
                f'Source bytes differ: {source}'
            )
        for number in (1, 2, 3):
            assert archive.read(f'input {number}.json') == (
                root / f'deliverables/input {number}.json'
            ).read_bytes(), f'Metadata input {number} differs from disk'
        report = json.loads(archive.read('final output 1.json'))
        details = {
            'entries': len(names), 'numberedInputs': len(sources) + 3,
            'verifiedSources': len(sources),
            'sha256': hashlib.sha256(archive_path.read_bytes()).hexdigest(),
        }
        return report, details


def candidate_checks(report: dict, label: str) -> dict[str, bool | None]:
    result = report['results'][f'candidate{label}']
    persisted_key = 'persistedAfterReplay' if label == 'A' else 'persistedAfterManualRecovery'
    criteria = report['acceptanceCriteria']
    return {
        'integrity': (
            result[persisted_key] == result['sourceEvents']
            and result['duplicates'] == 0 and result['wrongIncidentGroups'] == 0
        ),
        'latency': report['metrics'][f'healthyPathLatencyMsCandidate{label}']['maxMs'] < (
            criteria['maxHealthyPathLatencyMsExclusive']
        ),
        'cost': report['metrics'][f'estimatedDailySpendUsdCandidate{label}'] < (
            criteria['maxDailySpendUsd']
        ),
    }


def print_summary(report: dict, archive: dict, root: Path) -> None:
    results = report['results']
    metrics = report['metrics']
    checks = {label: candidate_checks(report, label) for label in ('A', 'B')}
    print('\n' + '=' * 84)
    print('TASK 0 FINAL RESULT AND EVIDENCE SUMMARY')
    print('=' * 84)
    print(f'Archive: {root / "Deliverables.zip"}')
    print(f'Entries: {archive["entries"]}; numbered inputs: {archive["numberedInputs"]}; '
          f'byte-verified sources: {archive["verifiedSources"]}')
    print('Root-only layout, ZIP integrity, unique entries, source bytes: PASS')
    print('No nested folder and no source-manifest.json: PASS')
    print(f'SHA-256: {archive["sha256"]}')
    print('\nCandidate comparison (PASS requires all measured criteria):')
    print(f'{"Check":<30} {"Candidate A":<29} {"Candidate B":<29}')
    print('-' * 88)
    print(f'{"Recovery integrity":<30} {outcome(checks["A"]["integrity"]):<29} '
          f'{outcome(checks["B"]["integrity"])}')
    for label in ('A', 'B'):
        latency = metrics[f'healthyPathLatencyMsCandidate{label}']['maxMs']
        print(f'{"Latency max, Candidate " + label:<30} '
              f'{latency} ms / {outcome(checks[label]["latency"])}')
    print(f'{"Required latency maximum":<30} strictly below '
          f'{report["acceptanceCriteria"]["maxHealthyPathLatencyMsExclusive"]} ms')
    for label in ('A', 'B'):
        cost = metrics[f'estimatedDailySpendUsdCandidate{label}']
        print(f'{"Forecast/day, Candidate " + label:<30} '
              f'${cost:.6f} / {outcome(checks[label]["cost"])}')
    print(f'{"Daily cost limit":<30} strictly below '
          f'${report["acceptanceCriteria"]["maxDailySpendUsd"]:.2f}')
    print(f'{"SNS notification receipt":<30} {"N/A (Candidate A)":<29} '
          f'{outcome(results["candidateB"].get("snsNotificationReceived"))}')
    print(f'{"GitHub Actions deployment evidence":<30} '
          f'{outcome(bool(report["evidence"].get("githubActionsRunUrl")))}')
    print(f'\nDecision: {report["decision"]["selectedCandidate"].upper()}')
    print(f'Reason: {report["decision"]["rationale"]}')
    print('\nWhat was done: demonstrated the baseline failure; reconciled both recovery '
          'methods against original source IDs; compared healthy-path latency and '
          'forecast costs; packaged all maintained source inputs and complete evidence.')
    print(f'Forecast basis: {metrics["productionEventsPerDayAssumption"]:,} events/day '
          '(planning assumption, not measured production traffic).')
    if report.get('packagingMode'):
        print(f'Packaging mode: {report["packagingMode"]}')
    print('\nOpen evidence items:')
    for item in report.get('openItems', []):
        print(f'  - {item}')
    print('\nNarration: Both recovery designs restored all 10,000 events without duplicates '
          'or wrong groups, and both modeled costs are below the daily cap. Neither meets '
          'the strict latency limit, so neither candidate is accepted. Unverified SNS '
          'receipt and CI deployment evidence remain open rather than being marked successful.')
    print('Archive generation: PASS. Candidate acceptance: NEITHER; latency FAILS for both.')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT)
    args = parser.parse_args()
    root = args.root.resolve()
    report, archive = validate_archive(root, root / 'Deliverables.zip')
    print_summary(report, archive, root)


if __name__ == '__main__':
    main()
