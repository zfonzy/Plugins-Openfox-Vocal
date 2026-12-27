import stat
import sys

from scripts import cache_policy


def make_cache(root):
    hub = root / '.cache/huggingface/hub'
    allowed = hub / 'models--mistralai--Voxtral-Mini-4B-Realtime-2602'
    allowed.mkdir(parents=True)
    (allowed / 'model.nemo').write_bytes(b'model')
    unused = hub / 'models--unused--model'
    unused.mkdir(parents=True)
    (unused / 'model.bin').write_bytes(b'unused')
    (root / '.cache/huggingface/token').write_text('secret')
    xet = root / '.cache/huggingface/xet'
    xet.mkdir(parents=True)
    (xet / 'chunk').write_bytes(b'chunk')
    pycache = root / 'service/voice_service/__pycache__'
    pycache.mkdir(parents=True)
    (pycache / 'module.pyc').write_bytes(b'pyc')
    blobs = hub / 'blobs'
    blobs.mkdir()
    (blobs / 'shared.bin').write_bytes(b'shared')
    (hub / '.locks').mkdir()
    (hub / 'CACHEDIR.TAG').write_text('cache')
    (hub / 'version.txt').write_text('1')
    return allowed, unused


def test_dry_run_lists_without_deleting(tmp_path):
    allowed, unused = make_cache(tmp_path)
    candidates = cache_policy.find_candidates(tmp_path)
    paths = {candidate.path for candidate in candidates}
    assert unused in paths
    assert tmp_path / '.cache/huggingface/token' in paths
    assert tmp_path / '.cache/huggingface/xet' in paths
    assert tmp_path / 'service/voice_service/__pycache__' in paths
    assert allowed not in paths
    assert tmp_path / '.cache/huggingface/hub/blobs' not in paths
    assert tmp_path / '.cache/huggingface/hub/.locks' not in paths
    assert tmp_path / '.cache/huggingface/hub/CACHEDIR.TAG' not in paths
    assert tmp_path / '.cache/huggingface/hub/version.txt' not in paths
    cache_policy.clean_cache(tmp_path, apply=False)
    assert unused.exists()
    assert (tmp_path / '.cache/huggingface/token').exists()


def test_apply_removes_only_candidates_and_restricts_permissions(tmp_path):
    allowed, unused = make_cache(tmp_path)
    cache_policy.clean_cache(tmp_path, apply=True)
    assert allowed.is_dir()
    assert (allowed / 'model.nemo').read_bytes() == b'model'
    assert not unused.exists()
    assert not (tmp_path / '.cache/huggingface/token').exists()
    assert not (tmp_path / '.cache/huggingface/xet').exists()
    assert not (tmp_path / 'service/voice_service/__pycache__').exists()
    assert (tmp_path / '.cache/huggingface/hub/blobs/shared.bin').read_bytes() == b'shared'
    assert (tmp_path / '.cache/huggingface/hub/.locks').is_dir()
    assert (tmp_path / '.cache/huggingface/hub/CACHEDIR.TAG').is_file()
    assert (tmp_path / '.cache/huggingface/hub/version.txt').is_file()
    for path in [tmp_path / '.cache', allowed, allowed / 'model.nemo']:
        assert stat.S_IMODE(path.stat().st_mode) & 0o077 == 0


def test_cli_accepts_explicit_dry_run(tmp_path, monkeypatch, capsys):
    _, unused = make_cache(tmp_path)
    monkeypatch.setattr(sys, 'argv', ['cache_policy.py', '--root', str(tmp_path), '--dry-run'])
    cache_policy.main()
    assert unused.exists()
    assert 'dry-run' in capsys.readouterr().out
