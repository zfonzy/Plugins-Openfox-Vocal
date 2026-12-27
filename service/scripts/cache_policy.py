from __future__ import annotations

import argparse
import os
import shutil
import stat
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ALLOWED_MODELS = frozenset({
    'models--kyutai--pocket-tts-without-voice-cloning',
    'models--empiriolabsai--canora-french',
    'models--hexgrad--Kokoro-82M',
    'models--mistralai--Voxtral-Mini-4B-Realtime-2602',
})
CACHE_DIR_NAMES = frozenset({'__pycache__', '.pytest_cache'})
SKIP_DIR_NAMES = frozenset({'.git', '.venv', 'node_modules', '.cache'})


@dataclass(frozen=True)
class CacheCandidate:
    path: Path
    kind: str
    size: int


def path_size(path: Path) -> int:
    if path.is_symlink():
        return path.lstat().st_size
    if path.is_file():
        return path.stat().st_size
    total = 0
    seen: set[tuple[int, int]] = set()
    for current, _, files in os.walk(path, followlinks=False):
        for name in files:
            candidate = Path(current) / name
            try:
                info = candidate.stat()
            except OSError:
                continue
            key = (info.st_dev, info.st_ino)
            if key in seen:
                continue
            seen.add(key)
            total += info.st_size
    return total


def find_candidates(root: Path) -> list[CacheCandidate]:
    root = root.resolve()
    huggingface = root / '.cache/huggingface'
    hub = huggingface / 'hub'
    candidates: list[CacheCandidate] = []
    if hub.is_dir():
        for path in hub.iterdir():
            if path.name.startswith('models--') and path.name not in ALLOWED_MODELS:
                candidates.append(CacheCandidate(path, 'unused-model', path_size(path)))
    if huggingface.is_dir():
        for path in huggingface.iterdir():
            if path.name != 'hub':
                candidates.append(CacheCandidate(path, 'metadata', path_size(path)))
    service = root / 'service'
    if service.is_dir():
        for path in service.rglob('*'):
            relative = path.relative_to(root)
            if any(part in SKIP_DIR_NAMES for part in relative.parts):
                continue
            if path.is_dir() and path.name in CACHE_DIR_NAMES:
                candidates.append(CacheCandidate(path, 'python-cache', path_size(path)))
    return sorted(candidates, key=lambda candidate: str(candidate.path))


def restrict_tree(path: Path) -> None:
    if not path.exists() or path.is_symlink():
        return
    for current, directories, files in os.walk(path, followlinks=False):
        for name in directories + files:
            candidate = Path(current) / name
            if candidate.is_symlink():
                continue
            candidate.chmod(stat.S_IMODE(candidate.stat().st_mode) & ~0o077)
    path.chmod(stat.S_IMODE(path.stat().st_mode) & ~0o077)


def clean_cache(root: Path, apply: bool = False) -> list[CacheCandidate]:
    root = root.resolve()
    candidates = find_candidates(root)
    for candidate in candidates:
        print(f'{candidate.kind}\t{format_size(candidate.size)}\t{candidate.path}')
    if not apply:
        return candidates
    for candidate in candidates:
        path = candidate.path.absolute()
        if not path.is_relative_to(root):
            raise RuntimeError(f'cache path outside root: {path}')
        if candidate.path.is_symlink() or candidate.path.is_file():
            candidate.path.unlink()
        elif candidate.path.is_dir():
            shutil.rmtree(candidate.path)
    restrict_tree(root / '.cache')
    restrict_tree(root / 'service/models')
    restrict_tree(root / 'service/.venv')
    return candidates


def format_size(size: int) -> str:
    value = float(size)
    for unit in ['B', 'KiB', 'MiB', 'GiB', 'TiB']:
        if value < 1024 or unit == 'TiB':
            return f'{value:.1f} {unit}'
        value /= 1024
    return f'{value:.1f} TiB'


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, default=ROOT)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--apply', action='store_true')
    mode.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    candidates = clean_cache(args.root, apply=args.apply)
    if not args.apply:
        print(f'dry-run: {len(candidates)} candidates, no deletion')
    else:
        print(f'applied: {len(candidates)} candidates removed')


if __name__ == '__main__':
    main()
