import io
import time

import numpy as np
import soundfile as sf

from voice_service.engines import PARAKEET_MODEL, EngineConfig, VoiceEngines, encode_wav


def test_default_engine_is_parakeet_only():
    config = EngineConfig()
    assert config.stt_model == PARAKEET_MODEL
    engines = VoiceEngines(config)
    described = engines.describe()
    assert described["stt"]["engine"] == "parakeet"
    assert "whisper" not in described["stt"]
    assert "cross-validate" not in str(described["stt"])


def test_transcribe_calls_parakeet_once():
    engines = VoiceEngines(EngineConfig())
    engines._stt = object()
    engines.state.stt_ready = True
    calls = {"count": 0}

    def fake(audio):
        calls["count"] += 1
        assert audio.dtype == np.float32
        return "Allume la lumière du salon."

    engines._run_stt = fake
    engines.load_stt = lambda: None
    tone = (0.3 * np.sin(np.linspace(0, 40, 16000))).astype(np.float32)
    payload = encode_wav(tone, 16000)
    started = time.perf_counter()
    result = engines.transcribe(payload, language="fr", vad=True)
    elapsed = time.perf_counter() - started
    assert calls["count"] == 1
    assert result["text"] == "Allume la lumière du salon."
    assert result["language"] == "fr"
    assert "whisper_text" not in result
    assert elapsed < 0.2


def _engine_with_fake(text: str) -> VoiceEngines:
    engines = VoiceEngines(EngineConfig())
    engines._stt = object()
    engines.state.stt_ready = True
    engines._run_stt = lambda audio: text
    engines.load_stt = lambda: None
    return engines


def test_silence_clip_drops_parasite_transcript():
    engines = _engine_with_fake("Merci.")
    payload = encode_wav(np.zeros(16000, dtype=np.float32), 16000)
    result = engines.transcribe(payload, language="fr")
    assert result["text"] == ""
    assert result["peak"] == 0.0


def test_noise_clip_drops_parasite_transcript():
    engines = _engine_with_fake("Sous-titres.")
    rng = np.random.default_rng(3)
    noise = rng.normal(0, 0.002, 16000).astype(np.float32)
    result = engines.transcribe(encode_wav(noise, 16000), language="fr")
    assert result["text"] == ""
    assert result["peak"] < 0.02


def test_short_real_speech_is_kept():
    engines = _engine_with_fake("Stop.")
    speech = (0.25 * np.sin(np.linspace(0, 80, 8000))).astype(np.float32)
    result = engines.transcribe(encode_wav(speech, 16000), language="fr")
    assert result["text"] == "Stop."
    assert result["duration"] == 0.5


def test_auto_language_is_not_rewritten_to_french():
    engines = _engine_with_fake("Hello.")
    speech = (0.25 * np.sin(np.linspace(0, 80, 8000))).astype(np.float32)
    result = engines.transcribe(encode_wav(speech, 16000), language="")
    assert result["text"] == "Hello."
    assert result["language"] == "auto"


def test_encode_roundtrip_stays_mono_16k():
    samples = np.linspace(-0.2, 0.2, 1600, dtype=np.float32)
    raw = encode_wav(samples, 16000)
    audio, rate = sf.read(io.BytesIO(raw), dtype="float32")
    assert rate == 16000
    assert audio.ndim == 1
