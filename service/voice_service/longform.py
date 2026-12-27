from __future__ import annotations

import re
import unicodedata

import numpy as np


def split_audio(
    audio: np.ndarray,
    sample_rate: int,
    max_seconds: float = 30.0,
    overlap_seconds: float = 0.5,
) -> list[np.ndarray]:
    max_samples = max(1, int(max_seconds * sample_rate))
    overlap = max(0, min(max_samples // 2, int(overlap_seconds * sample_rate)))
    if audio.size <= max_samples:
        return [audio]
    step = max(1, max_samples - overlap)
    chunks: list[np.ndarray] = []
    start = 0
    while start < audio.size:
        end = min(audio.size, start + max_samples)
        chunks.append(audio[start:end])
        if end == audio.size:
            break
        start += step
    return chunks


def _normalize_word(word: str) -> str:
    folded = unicodedata.normalize('NFD', word.casefold())
    folded = ''.join(character for character in folded if unicodedata.category(character) != 'Mn')
    return re.sub(r'[\W_]+', '', folded, flags=re.UNICODE)


def merge_transcripts(parts: list[str]) -> str:
    merged: list[str] = []
    for part in parts:
        words = part.split()
        if not words:
            continue
        if not merged:
            merged.extend(words)
            continue
        max_overlap = min(len(merged), len(words), 20)
        overlap = 0
        for size in range(max_overlap, 0, -1):
            left = [_normalize_word(word) for word in merged[-size:]]
            right = [_normalize_word(word) for word in words[:size]]
            if left == right:
                overlap = size
                break
        merged.extend(words[overlap:])
    return ' '.join(merged).strip()
