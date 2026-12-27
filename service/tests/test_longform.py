import numpy as np

from voice_service.longform import merge_transcripts, split_audio


def test_short_audio_stays_single_chunk():
    audio = np.ones(1000, dtype=np.float32)
    chunks = split_audio(audio, 100, max_seconds=30, overlap_seconds=0.5)
    assert len(chunks) == 1
    assert chunks[0].size == 1000


def test_long_audio_splits_with_bounded_chunks_and_overlap():
    audio = np.arange(7500, dtype=np.float32)
    chunks = split_audio(audio, 100, max_seconds=30, overlap_seconds=0.5)
    assert len(chunks) >= 3
    assert all(chunk.size <= 3000 for chunk in chunks)
    assert sum(chunk.size for chunk in chunks) > audio.size


def test_transcripts_merge_without_duplicating_overlap():
    assert merge_transcripts(['Bonjour le monde', 'monde voici la suite']) == 'Bonjour le monde voici la suite'
    assert merge_transcripts(['Première partie.', 'Deuxième partie.']) == 'Première partie. Deuxième partie.'
    assert merge_transcripts(['', 'Texte utile']) == 'Texte utile'
