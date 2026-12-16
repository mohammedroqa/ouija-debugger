"""Validate that all Task 0 inputs sit beside the final report in the ZIP."""
import json
from pathlib import Path
from zipfile import ZipFile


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
