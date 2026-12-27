from types import SimpleNamespace

import numpy as np
import torch

from voice_service.pocket import chunk_text, generate_pocket_audio, token_count


class FakePocket:
    sample_rate = 24000

    def __init__(self):
        self.calls = []
        self.flow_lm = SimpleNamespace(conditioner=SimpleNamespace(tokenizer=self.tokenize))

    def tokenize(self, text):
        return np.arange(len(text.split())), None

    def get_state_for_audio_prompt(self, voice_id):
        return {'voice': voice_id}

    def generate_audio(self, state, text, max_tokens, copy_state):
        self.calls.append({'text': text, 'max_tokens': max_tokens, 'copy_state': copy_state})
        return torch.ones(2400, dtype=torch.float32)


def test_paragraph_uses_one_generation_when_it_fits():
    model = FakePocket()
    text = 'Première ligne. Deuxième ligne. Troisième ligne. Quatrième ligne. Cinquième ligne. Sixième ligne.'
    audio = generate_pocket_audio(model, {'voice': 'estelle'}, text)
    assert audio.shape == (2400,)
    assert len(model.calls) == 1
    assert model.calls[0]['text'] == text
    assert model.calls[0]['max_tokens'] == max(50, token_count(model, text))
    assert model.calls[0]['copy_state'] is True


def test_short_text_keeps_minimum_token_budget():
    model = FakePocket()
    generate_pocket_audio(model, {}, 'Bonjour.')
    assert model.calls[0]['max_tokens'] == 50


def test_very_long_sentence_is_chunked_without_losing_words():
    model = FakePocket()
    words = [f'mot{index}' for index in range(600)] + ['ABRACADABRA']
    text = ' '.join(words)
    chunks = chunk_text(model, text, max_tokens=500)
    assert len(chunks) > 1
    assert all(token_count(model, chunk) <= 500 for chunk in chunks)
    assert ' '.join(chunks).split() == words
    generate_pocket_audio(model, {}, text)
    assert all(call['max_tokens'] <= 500 for call in model.calls)
    assert model.calls[-1]['text'].endswith('ABRACADABRA')
