from __future__ import annotations

import re
from typing import Any

import numpy as np

MAX_POCKET_TOKENS = 500


def token_count(model: Any, text: str) -> int:
    tokens = model.flow_lm.conditioner.tokenizer(text)
    return len(tokens[0].tolist())


def chunk_text(model: Any, text: str, max_tokens: int = MAX_POCKET_TOKENS) -> list[str]:
    stripped = text.strip()
    if not stripped:
        return []
    if token_count(model, stripped) <= max_tokens:
        return [stripped]

    sentences = [sentence.strip() for sentence in re.split(r'(?<=[.!?…])\s+', stripped) if sentence.strip()]
    chunks: list[str] = []
    current = ''
    for sentence in sentences:
        candidate = f'{current} {sentence}'.strip()
        if token_count(model, candidate) <= max_tokens:
            current = candidate
            continue
        if current:
            chunks.append(current)
            current = ''
        if token_count(model, sentence) <= max_tokens:
            current = sentence
            continue
        words: list[str] = []
        for word in sentence.split():
            candidate = ' '.join([*words, word])
            if words and token_count(model, candidate) > max_tokens:
                chunks.append(' '.join(words))
                words = [word]
            else:
                words.append(word)
        if words:
            current = ' '.join(words)
    if current:
        chunks.append(current)
    return chunks


def generate_pocket_audio(model: Any, state: Any, text: str, max_tokens: int = MAX_POCKET_TOKENS) -> np.ndarray:
    arrays: list[np.ndarray] = []
    for chunk in chunk_text(model, text, max_tokens):
        count = token_count(model, chunk)
        audio = model.generate_audio(
            state,
            chunk,
            max_tokens=max(50, min(max_tokens, count)),
            copy_state=True,
        )
        arrays.append(audio.detach().float().cpu().numpy().reshape(-1))
    if not arrays:
        return np.zeros(0, dtype=np.float32)
    if len(arrays) == 1:
        return arrays[0]
    return np.concatenate(arrays)
