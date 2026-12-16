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
import zipfile

ROOT = Path(__file__).resolve().parent
OUTPUT_DIR = ROOT / 'deliverables'
INPUT_DIR = OUTPUT_DIR
OUTPUT_FILE = OUTPUT_DIR / 'final output 1.json'
ZIP_FILE = ROOT / 'Deliverables.zip'
MEASURED_FILE = ROOT / 'task0-evidence/phase4/measured-results.json'
PHASE4_DIR = ROOT / 'task0-evidence/phase4'
EXCLUDED_PARTS = {'.git', 'node_modules', 'dist', 'cdk.out', '__pycache__', 'deliverables'}


def read_json(path: Path):
    with path.open(encoding='utf-8') as stream:
        return json.load(stream)


def build_input_manifest(source_files: list[Path]) -> None:
    manifest = INPUT_DIR / 'source-manifest.json'
    manifest.write_text(json.dumps([
        {'input': f'input {index}.json', 'source': source.as_posix()}
        for index, source in enumerate(source_files, start=4)
    ], indent=2) + '\n', encoding='utf-8')
    print(f'Source manifest: {manifest.relative_to(ROOT)}')


def main() -> None:
    for required in (MEASURED_FILE, OUTPUT_FILE):
        if not required.is_file():
            raise SystemExit(f'Missing required evidence: {required.relative_to(ROOT)}')

    measured = read_json(MEASURED_FILE)
    report = read_json(OUTPUT_FILE)
    report['results'] = measured['results']
    report['metrics'] = measured['metrics']
    report['decision'] = measured['decision']
    report['evidence'] = measured.get('evidence', {})
    report['phase4'] = {
        'baselineReconciliation': read_json(PHASE4_DIR / 'baseline-final-reconciliation.json'),
        'candidateAReconciliation': read_json(PHASE4_DIR / 'a-final-reconciliation.json'),
        'candidateBReconciliation': read_json(PHASE4_DIR / 'b-final-reconciliation.json'),
        'latencyCandidateA': read_json(PHASE4_DIR / 'latency-a-report.json'),
        'latencyCandidateB': read_json(PHASE4_DIR / 'latency-b-report.json'),
        'costEstimate': read_json(PHASE4_DIR / 'cost-estimate.json'),
        'alarmEvidence': read_json(ROOT / 'task0-evidence/phase3/alarm-after-failure.json'),
        'alarmStateHistory': read_json(ROOT / 'task0-evidence/phase3/alarm-history.json'),
        'healthyPathCheck': read_json(PHASE4_DIR / 'healthy-reconciliation.json'),
        'openItems': measured.get('openItems', []),
    }
    report['status'] = 'comparison-complete-with-open-evidence'
    report['openItems'] = measured.get('openItems', [])
    if measured['decision']['selectedCandidate'] == 'neither':
        report['acceptanceOutcome'] = 'neither-candidate-meets-all-criteria'

    OUTPUT_FILE.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    json.loads(OUTPUT_FILE.read_text(encoding='utf-8'))

    if os.environ.get('ALLOW_INCOMPLETE_EVIDENCE') != 'true':
        missing = []
        for field in ('githubCommitSha', 'githubActionsRunUrl'):
            if not report['evidence'].get(field):
                missing.append(f'evidence.{field}')
        if report['results']['candidateB'].get('snsNotificationReceived') is None:
            missing.append('results.candidateB.snsNotificationReceived')
        if missing:
            raise SystemExit(
                'Evidence is incomplete; no ZIP was created. Supply actual values or '
                'set ALLOW_INCOMPLETE_EVIDENCE=true to explicitly package open items: '
                + ', '.join(missing)
            )

    INPUT_DIR.mkdir(parents=True, exist_ok=True)
    source_files = []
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
            source_files.append(relative)
    source_files.sort(key=str)
    if not source_files:
        raise SystemExit('No source input files found')

    required_inputs = [INPUT_DIR / f'input {i}.json' for i in (1, 2, 3)]
    if not all(path.is_file() for path in required_inputs):
        raise SystemExit('Run generate-deliverables.sh first to create AWS metadata inputs')

    # Materialize every source as a sibling of the final output, not under input/.
    # This makes the on-disk deliverables directory match the ZIP exactly.
    for index, source in enumerate(source_files, start=4):
        (INPUT_DIR / f'input {index}.json').write_bytes((ROOT / source).read_bytes())
    build_input_manifest(source_files)

    with zipfile.ZipFile(ZIP_FILE, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for path in required_inputs:
            archive.write(path, path.relative_to(ROOT).as_posix())
        for index, source in enumerate(source_files, start=4):
            archive.write(ROOT / source, f'deliverables/input {index}.json')
        archive.write(OUTPUT_FILE, OUTPUT_FILE.relative_to(ROOT).as_posix())
        archive.write(INPUT_DIR / 'source-manifest.json', 'deliverables/source-manifest.json')

    with zipfile.ZipFile(ZIP_FILE) as archive:
        assert archive.testzip() is None
        entries = archive.namelist()
        assert 'deliverables/final output 1.json' in entries
        assert 'deliverables/output 1.json' not in entries
        assert not any(name.startswith('deliverables/input/') for name in entries)
        for index, source in enumerate(source_files, start=4):
            assert f'deliverables/input {index}.json' in entries, source

    print(f'Created {ZIP_FILE}')
    print(f'Packaged {len(source_files)} source files as input 4 through input {len(source_files) + 3}')
    print(f'Final report: deliverables/final output 1.json')
    print(f'Decision: {report["decision"]["selectedCandidate"]}')


if __name__ == '__main__':
    main()
