#!/usr/bin/env python3
"""Package measured Task 0 evidence and all application source inputs.

Run from the repository root after generate-deliverables.sh has prepared the
AWS metadata and final output report. No results are invented. An explicit
status of 'not-verified' is used when evidence was not collected.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import zipfile

ROOT = Path(__file__).resolve().parent
OUTPUT_DIR = ROOT / 'deliverables'
INPUT_DIR = OUTPUT_DIR / 'input 1'
ARCHIVE_PREFIX = 'input 1/'
OUTPUT_FILE = INPUT_DIR / 'final output 1.json'
ZIP_FILE = ROOT / 'Deliverables.zip'
MEASURED_FILE = ROOT / 'task0-evidence/phase4/measured-results.json'
PHASE4_DIR = ROOT / 'task0-evidence/phase4'
EXCLUDED_PARTS = {'.git', 'node_modules', 'dist', 'cdk.out', '__pycache__', 'deliverables'}


def read_json(path: Path):
    with path.open(encoding='utf-8') as stream:
        return json.load(stream)


def source_inputs() -> list[Path]:
    """Return maintained source paths in deterministic numbered-input order."""
    selected = []
    for path in ROOT.rglob('*'):
        if not path.is_file():
            continue
        relative = path.relative_to(ROOT)
        if any(part in EXCLUDED_PARTS for part in relative.parts):
            continue
        if (relative.parts[0] == 'task0-evidence' and len(relative.parts) > 1
                and relative.parts[1].startswith('phase')
                and (relative.parts[1] != 'phase_common.py' or len(relative.parts) != 2)):
            continue
        if relative.name in {'candidate-source-base-commit.txt', 'test-retry-monitor.sh'}:
            continue
        if path.suffix in {'.py', '.sh', '.ts'} or path.name == 'Task-run-final-cloudshell.md':
            selected.append(relative)
    selected.sort(key=str)
    return selected


ALLOW_INCOMPLETE_FIELDS = {
    'results.candidateA.recoveryTimeMinutes',
    'results.candidateB.recoveryTimeMinutes',
    'results.candidateB.snsNotificationReceived',
    'evidence.githubCommitSha',
    'evidence.githubActionsRunUrl',
}


def require_measured_evidence(measured: dict) -> None:
    """Reject incomplete measurements and require documentation for open items."""
    workload = measured.get('workload', {})
    expected_events = workload.get('eventsPerFailureRun', 10000)
    if expected_events != 100:
        raise SystemExit(
            'This package is for the completed 100-event smoke run. '
            'Build task0-evidence/phase4/measured-results.json from matching '
            '100-event evidence; do not reuse 10,000-event results.'
        )
    if workload.get('type') != '100-event smoke test':
        raise SystemExit('measured-results.json must declare workload.type="100-event smoke test"')
    for section in ('baseline', 'candidateA', 'candidateB'):
        if measured['results'][section].get('sourceEvents') != expected_events:
            raise SystemExit(f'results.{section}.sourceEvents must equal {expected_events}')
    for key in ('baselineRunId', 'candidateARunId', 'candidateBRunId'):
        if not measured['evidence'].get(key, '').startswith('task0-smoke-'):
            raise SystemExit(f'evidence.{key} must reference the completed smoke run')
    missing = []
    for section in ('baseline', 'candidateA', 'candidateB'):
        for field, value in measured['results'][section].items():
            if value is None or value == '':
                missing.append(f'results.{section}.{field}')
    for section in ('metrics', 'evidence', 'decision'):
        for field, value in measured[section].items():
            if value is None or value == '':
                missing.append(f'{section}.{field}')
    required_missing = [field for field in missing if field not in ALLOW_INCOMPLETE_FIELDS]
    if required_missing:
        raise SystemExit(
            'Required measured evidence is missing; no ZIP was created: '
            + ', '.join(required_missing)
        )
    if measured['decision'].get('selectedCandidate') not in {'candidateA', 'candidateB', 'neither'}:
        raise SystemExit('decision.selectedCandidate must be candidateA, candidateB, or neither')
    open_missing = [field for field in missing if field in ALLOW_INCOMPLETE_FIELDS]
    allow_incomplete = os.environ.get('ALLOW_INCOMPLETE_EVIDENCE') == 'true'
    if allow_incomplete and not measured.get('openItems'):
        raise SystemExit(
            'ALLOW_INCOMPLETE_EVIDENCE=true requires a nonempty openItems array '
            'documenting the intentionally incomplete evidence'
        )
    if open_missing and not allow_incomplete:
        raise SystemExit(
            'Evidence is incomplete; no ZIP was created. Supply actual values or '
            'set ALLOW_INCOMPLETE_EVIDENCE=true to explicitly package open items: '
            + ', '.join(open_missing)
        )


def main() -> None:
    for required in (MEASURED_FILE, OUTPUT_FILE):
        if not required.is_file():
            raise SystemExit(f'Missing required evidence: {required.relative_to(ROOT)}')

    measured = read_json(MEASURED_FILE)
    require_measured_evidence(measured)
    report = read_json(OUTPUT_FILE)
    report['workload'] = measured['workload']
    report['testConfiguration'] = {
        'totalEventsPerFailureRun': measured['workload']['eventsPerFailureRun'],
        'eventsPerGroup': measured['workload']['eventsPerGroup'],
        'serviceNames': measured['workload']['serviceNames'],
        'runLabels': measured['workload']['runLabels'],
    }
    report['results'] = measured['results']
    report['metrics'] = measured['metrics']
    report['decision'] = measured['decision']
    report['evidence'] = measured.get('evidence', {})
    smoke_dir = ROOT / 'task0-evidence/phase4-smoke'
    report['phase4'] = {
        'workload': measured['workload'],
        'baselineReconciliation': read_json(smoke_dir / 'baseline-reconciliation.json'),
        'candidateAReconciliation': read_json(smoke_dir / 'a-reconciliation.json'),
        'candidateBReconciliation': read_json(smoke_dir / 'b-reconciliation.json'),
        'latencyCandidateA': read_json(PHASE4_DIR / 'latency-a-report.json'),
        'latencyCandidateB': read_json(PHASE4_DIR / 'latency-b-report.json'),
        'costEstimate': read_json(PHASE4_DIR / 'cost-estimate.json'),
        'alarmEvidence': measured['alarmEvidence'],
        'alarmStateHistory': measured['alarmStateHistory'],
        'recoveryEvidence': measured['recoveryEvidence'],
        'healthyPathCheck': read_json(PHASE4_DIR / 'healthy-reconciliation.json'),
        'openItems': measured.get('openItems', []),
    }
    report['status'] = 'comparison-complete-with-open-evidence'
    report['openItems'] = measured.get('openItems', [])
    if measured['decision']['selectedCandidate'] == 'neither':
        report['acceptanceOutcome'] = 'neither-candidate-meets-all-criteria'

    OUTPUT_FILE.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    json.loads(OUTPUT_FILE.read_text(encoding='utf-8'))

    if os.environ.get('ALLOW_INCOMPLETE_EVIDENCE') == 'true':
        print('Packaging explicitly documented open evidence items; required measurements are complete.')

    INPUT_DIR.mkdir(parents=True, exist_ok=True)
    source_files = source_inputs()
    if not source_files:
        raise SystemExit('No source input files found')

    required_inputs = [INPUT_DIR / f'input {i}.json' for i in (1, 2, 3)]
    if not all(path.is_file() for path in required_inputs):
        raise SystemExit('Run generate-deliverables.sh first to create AWS metadata inputs')

    # Materialize every source beside the final report in the input 1 directory.
    # The on-disk deliverables directory mirrors the archive layout.
    for index, source in enumerate(source_files, start=4):
        (INPUT_DIR / f'input {index}.json').write_bytes((ROOT / source).read_bytes())

    temporary_zip = Path(sys.argv[1]) if len(sys.argv) > 1 else ZIP_FILE
    if temporary_zip == ZIP_FILE:
        raise SystemExit('Refusing to write Deliverables.zip directly; provide a temporary archive path')
    temporary_zip.parent.mkdir(parents=True, exist_ok=True)
    temporary_zip.unlink(missing_ok=True)
    with zipfile.ZipFile(temporary_zip, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for path in required_inputs:
            archive.write(path, ARCHIVE_PREFIX + path.name)
        for index, source in enumerate(source_files, start=4):
            archive.write(ROOT / source, f'{ARCHIVE_PREFIX}input {index}.json')
        archive.write(OUTPUT_FILE, ARCHIVE_PREFIX + OUTPUT_FILE.name)

    with zipfile.ZipFile(temporary_zip) as archive:
        assert archive.testzip() is None
        entries = archive.namelist()
        assert f'{ARCHIVE_PREFIX}final output 1.json' in entries
        assert 'final output 1.json' not in entries
        assert all(name.startswith(ARCHIVE_PREFIX) and '/' not in name[len(ARCHIVE_PREFIX):] for name in entries)
        assert not any(name.endswith('source-manifest.json') for name in entries)
        for index, source in enumerate(source_files, start=4):
            assert f'{ARCHIVE_PREFIX}input {index}.json' in entries, source

    print(f'Validated temporary archive: {temporary_zip}')
    print(f'Packaged {len(source_files)} source files as input 4 through input {len(source_files) + 3}')
    print(f'Final report: deliverables/input 1/final output 1.json')
    print(f'Decision: {report["decision"]["selectedCandidate"]}')


if __name__ == '__main__':
    main()
