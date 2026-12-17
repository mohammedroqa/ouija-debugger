"""Validate root-only Task 0 inputs, output, and measured summary."""
import json
from pathlib import Path
from zipfile import ZipFile

from package_deliverables import read_json, require_measured_evidence, source_inputs
from show_deliverables_summary import candidate_checks, outcome, print_summary, validate_archive


ROOT = Path(__file__).resolve().parent


def test_archive_has_only_root_level_inputs_and_output():
    archive_path = ROOT / 'Deliverables.zip'
    assert archive_path.is_file(), 'Run generate-deliverables.sh before this test'
    with ZipFile(archive_path) as archive:
        assert archive.testzip() is None
        names = archive.namelist()
        assert len(names) == len(set(names))
        assert all('/' not in name for name in names)
        assert 'source-manifest.json' not in names
        assert 'final output 1.json' in names
        sources = source_inputs()
        expected = [f'input {number}.json' for number in range(1, len(sources) + 4)]
        expected.append('final output 1.json')
        assert sorted(names) == sorted(expected)
        for index, source in enumerate(sources, start=4):
            assert archive.read(f'input {index}.json') == (ROOT / source).read_bytes(), source
        for number in (1, 2, 3):
            assert archive.read(f'input {number}.json') == (
                ROOT / f'deliverables/input {number}.json'
            ).read_bytes()
        report = json.loads(archive.read('final output 1.json'))
        assert report['decision']['selectedCandidate'] in {'candidateA', 'candidateB', 'neither'}
        assert report['phase4']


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


def test_summary_validator_rejects_nested_layout_and_manifest(tmp_path):
    with ZipFile(tmp_path / 'Deliverables.zip', 'w') as archive:
        for number in (1, 2, 3):
            archive.writestr(f'input {number}.json', '{}')
        archive.writestr('input 4.json', 'print("test")\n')
        archive.writestr('source-manifest.json', json.dumps([{'input': 'input 4.json'}]))
        archive.writestr('final output 1.json', '{}')
    try:
        validate_archive(tmp_path, tmp_path / 'Deliverables.zip')
    except AssertionError as error:
        assert 'Manifest file must not be packaged' in str(error)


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
