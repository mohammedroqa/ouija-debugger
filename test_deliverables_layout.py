"""Validate the input 1 layout, smoke evidence, and measured summary."""
import json
import os
from pathlib import Path
import subprocess
from zipfile import ZipFile

from package_deliverables import ARCHIVE_PREFIX, read_json, require_measured_evidence, source_inputs
from show_deliverables_summary import candidate_checks, outcome, print_summary, validate_archive


ROOT = Path(__file__).resolve().parent


def test_archive_has_only_input_1_files():
    archive_path = ROOT / 'Deliverables.zip'
    assert archive_path.is_file(), 'Run generate-deliverables.sh before this test'
    with ZipFile(archive_path) as archive:
        assert archive.testzip() is None
        names = archive.namelist()
        assert len(names) == len(set(names))
        assert all(name.startswith(ARCHIVE_PREFIX) and '/' not in name[len(ARCHIVE_PREFIX):]
                   for name in names)
        assert not any(name.endswith('source-manifest.json') for name in names)
        assert f'{ARCHIVE_PREFIX}final output 1.json' in names
        sources = source_inputs()
        expected = [f'{ARCHIVE_PREFIX}input {number}.json' for number in range(1, len(sources) + 4)]
        expected.append(f'{ARCHIVE_PREFIX}final output 1.json')
        assert sorted(names) == sorted(expected)
        for index, source in enumerate(sources, start=4):
            assert archive.read(f'{ARCHIVE_PREFIX}input {index}.json') == (ROOT / source).read_bytes(), source
        for number in (1, 2, 3):
            assert archive.read(f'{ARCHIVE_PREFIX}input {number}.json') == (
                ROOT / f'deliverables/input 1/input {number}.json'
            ).read_bytes()
        report = json.loads(archive.read(f'{ARCHIVE_PREFIX}final output 1.json'))
        assert report['decision']['selectedCandidate'] in {'candidateA', 'candidateB', 'neither'}
        assert report['phase4']
        assert report['workload']['eventsPerFailureRun'] == 100
        assert report['testConfiguration']['totalEventsPerFailureRun'] == 100
        assert all(report['results'][label]['sourceEvents'] == 100
                   for label in ('baseline', 'candidateA', 'candidateB'))


def test_summary_validator_and_candidate_outcomes_match_measured_evidence(capsys):
    report, archive = validate_archive(ROOT, ROOT / 'Deliverables.zip')
    assert candidate_checks(report, 'A') == {'integrity': True, 'latency': False, 'cost': True}
    assert candidate_checks(report, 'B') == {'integrity': True, 'latency': False, 'cost': True}
    assert archive['numberedInputs'] >= 4
    assert outcome(report['results']['candidateB']['snsNotificationReceived']) == 'UNVERIFIED'
    print_summary(report, archive, ROOT)
    output = capsys.readouterr().out
    assert 'TASK 0 FINAL RESULT AND EVIDENCE SUMMARY' in output
    assert 'Candidate comparison' in output
    assert 'Decision: NEITHER' in output
    assert 'Narration: Both recovery designs' in output
    assert 'Archive generation: PASS' in output
    assert 'Open evidence items:' in output


def test_summary_validator_rejects_root_layout_and_manifest(tmp_path):
    with ZipFile(tmp_path / 'Deliverables.zip', 'w') as archive:
        for number in (1, 2, 3):
            archive.writestr(f'input {number}.json', '{}')
        archive.writestr('input 4.json', 'print("test")\n')
        archive.writestr('source-manifest.json', json.dumps([{'input': 'input 4.json'}]))
        archive.writestr('final output 1.json', '{}')
    try:
        validate_archive(tmp_path, tmp_path / 'Deliverables.zip')
    except AssertionError as error:
        assert 'All files must be directly inside input 1/' in str(error)
    else:
        raise AssertionError('Root-level files and manifest were not rejected')


def test_open_evidence_requires_explicit_opt_in(monkeypatch):
    measured = read_json(ROOT / 'task0-evidence/phase4/measured-results.json')
    monkeypatch.delenv('ALLOW_INCOMPLETE_EVIDENCE', raising=False)
    try:
        require_measured_evidence(measured)
    except SystemExit as error:
        assert 'results.candidateB.snsNotificationReceived' in str(error)
    else:
        raise AssertionError('Open evidence was packaged without explicit opt-in')
    monkeypatch.setenv('ALLOW_INCOMPLETE_EVIDENCE', 'true')
    require_measured_evidence(measured)


def test_required_measurement_is_rejected_even_when_open_items_are_allowed(monkeypatch):
    measured = read_json(ROOT / 'task0-evidence/phase4/measured-results.json')
    measured['results']['baseline']['sourceEvents'] = None
    monkeypatch.setenv('ALLOW_INCOMPLETE_EVIDENCE', 'true')
    try:
        require_measured_evidence(measured)
    except SystemExit as error:
        assert 'results.baseline.sourceEvents' in str(error)
    else:
        raise AssertionError('Missing required measurement was accepted')


def test_old_10000_event_evidence_is_rejected(monkeypatch):
    measured = read_json(ROOT / 'task0-evidence/phase4/measured-results.json')
    measured['workload']['eventsPerFailureRun'] = 10000
    measured['results']['baseline']['sourceEvents'] = 10000
    monkeypatch.setenv('ALLOW_INCOMPLETE_EVIDENCE', 'true')
    try:
        require_measured_evidence(measured)
    except SystemExit as error:
        assert '100-event smoke run' in str(error)
    else:
        raise AssertionError('Old 10,000-event results were accepted for the smoke package')


def test_generator_explains_malformed_measured_json_before_jq(tmp_path):
    fixture = tmp_path / 'project'
    fixture.mkdir()
    (fixture / 'package.json').write_text('{"name":"fixture"}\n')
    measured = fixture / 'task0-evidence/phase4/measured-results.json'
    measured.parent.mkdir(parents=True)
    measured.write_text('not-json\n')
    env = os.environ.copy()
    env.update({'PROJECT_DIR': str(fixture), 'OFFLINE_PACKAGING': 'true'})
    result = subprocess.run(
        ['bash', str(ROOT / 'generate-deliverables.sh')],
        cwd=ROOT, env=env, text=True, capture_output=True, check=False,
    )
    assert result.returncode != 0
    assert 'Invalid JSON in' in result.stderr
    assert 'not-json' not in result.stdout
    assert not (fixture / 'Deliverables.zip').exists()


def test_generator_rejects_old_workload_before_jq(tmp_path):
    fixture = tmp_path / 'project'
    fixture.mkdir()
    (fixture / 'package.json').write_text('{"name":"fixture"}\n')
    measured = fixture / 'task0-evidence/phase4/measured-results.json'
    measured.parent.mkdir(parents=True)
    measured.write_text(json.dumps({
        'results': {'baseline': {'sourceEvents': 10000}},
        'workload': {'eventsPerFailureRun': 10000},
    }))
    env = os.environ.copy()
    env.update({'PROJECT_DIR': str(fixture), 'OFFLINE_PACKAGING': 'true'})
    result = subprocess.run(
        ['bash', str(ROOT / 'generate-deliverables.sh')],
        cwd=ROOT, env=env, text=True, capture_output=True, check=False,
    )
    assert result.returncode != 0
    assert 'Workload mismatch' in result.stderr
    assert 'build-smoke-results.py' in result.stderr
    assert not (fixture / 'Deliverables.zip').exists()
