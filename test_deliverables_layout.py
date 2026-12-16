"""Validate that all Task 0 inputs sit beside the final report in the ZIP."""
import json
from pathlib import Path
from zipfile import ZipFile

from show_deliverables_summary import candidate_checks, outcome, validate_archive


ROOT = Path(__file__).resolve().parent


def test_archive_uses_flat_deliverables_layout_and_preserves_sources():
    archive_path = ROOT / 'Deliverables.zip'
    assert archive_path.is_file(), 'Run generate-deliverables.sh before this test'
    with ZipFile(archive_path) as archive:
        assert archive.testzip() is None
        names = archive.namelist()
        assert len(names) == len(set(names))
        assert 'deliverables/final output 1.json' in names
        assert 'deliverables/output 1.json' not in names
        assert not any(name.startswith('deliverables/input/') for name in names)
        manifest = json.loads(archive.read('deliverables/source-manifest.json'))
        expected = [f'deliverables/input {number}.json' for number in range(1, len(manifest) + 4)]
        expected += ['deliverables/source-manifest.json', 'deliverables/final output 1.json']
        assert sorted(names) == sorted(expected)
        for item in manifest:
            archived = archive.read(f'deliverables/{item["input"]}')
            assert archived == (ROOT / item['source']).read_bytes(), item['source']
        for number in (1, 2, 3):
            assert archive.read(f'deliverables/input {number}.json') == (
                ROOT / f'deliverables/input {number}.json'
            ).read_bytes()
        report = json.loads(archive.read('deliverables/final output 1.json'))
        assert report['decision']['selectedCandidate'] in {'candidateA', 'candidateB', 'neither'}
        assert report['phase4']


def test_generator_moves_legacy_inputs_beside_output_without_overwriting():
    script = (ROOT / 'generate-deliverables.sh').read_text()
    assert 'INPUT_DIR="$OUTPUT_DIR"' in script
    assert '[[ ! -e "$destination" ]] || fail' in script
    assert 'rmdir "$OUTPUT_DIR/input"' in script
    assert "'deliverables/input/input" not in script


def test_summary_validator_and_candidate_outcomes_match_measured_evidence(capsys):
    report, archive = validate_archive(ROOT, ROOT / 'Deliverables.zip')
    checks_a = candidate_checks(report, 'A')
    checks_b = candidate_checks(report, 'B')
    assert checks_a == {'integrity': True, 'latency': False, 'cost': True}
    assert checks_b == {'integrity': True, 'latency': False, 'cost': True}
    assert archive['numberedInputs'] >= 4
    assert outcome(report['results']['candidateB']['snsNotificationReceived']) == 'UNVERIFIED'
    from show_deliverables_summary import print_summary
    print_summary(report, archive, ROOT)
    output = capsys.readouterr().out
    assert 'TASK 0 FINAL RESULT AND EVIDENCE SUMMARY' in output
    assert 'Candidate comparison' in output
    assert 'Decision: NEITHER' in output
    assert 'Archive generation: PASS' in output
    assert 'Open evidence items:' in output


def test_summary_validator_rejects_nested_input_layout(tmp_path):
    source = tmp_path / 'example.py'
    source.write_text('print("test")\n')
    for number in (1, 2, 3):
        (tmp_path / f'deliverables/input {number}.json').parent.mkdir(exist_ok=True)
        (tmp_path / f'deliverables/input {number}.json').write_text('{}')
    manifest = [{'input': 'input 4.json', 'source': 'example.py'}]
    with ZipFile(tmp_path / 'Deliverables.zip', 'w') as archive:
        for number in (1, 2, 3):
            archive.write(tmp_path / f'deliverables/input {number}.json')
        archive.writestr('deliverables/input/input 4.json', source.read_bytes())
        archive.writestr('deliverables/input/source-manifest.json', json.dumps(manifest))
        archive.writestr('deliverables/final output 1.json', '{}')
    try:
        validate_archive(tmp_path, tmp_path / 'Deliverables.zip')
    except AssertionError as error:
        assert 'deliverables/input/' in str(error)
    else:
        raise AssertionError('Nested input directory was not rejected')
