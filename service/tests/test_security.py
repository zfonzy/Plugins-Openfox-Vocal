import logging
import os

os.environ["OPENFOX_VOICE_NO_WARMUP"] = "1"

import numpy as np
from fastapi.testclient import TestClient

from voice_service import app as app_module
from voice_service import engines as engines_module
from voice_service.engines import EngineConfig, VoiceEngines, encode_wav


def client():
    return TestClient(app_module.app)


def test_disallowed_origin_is_rejected():
    response = client().get("/health", headers={"Origin": "https://malicious.example"})
    assert response.status_code == 403


def test_openfox_origin_is_allowed():
    origin = "http://localhost:10369"
    response = client().get("/health", headers={"Origin": origin})
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin


def test_sensitive_responses_are_not_cached():
    response = client().post("/render", json={"text": "Bonjour", "format": "plain"})
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-content-type-options"] == "nosniff"


def test_logs_do_not_contain_transcript_or_spoken_text(monkeypatch, caplog):
    monkeypatch.setattr(app_module.engines, "transcribe", lambda data, language=None, vad=True: {"text": "transcription secrète"})
    monkeypatch.setattr(app_module.engines, "synthesize", lambda text, voice=None, speed=1.0: np.zeros(2400, dtype=np.float32))
    with caplog.at_level(logging.INFO):
        stt = client().post("/stt", files={"audio": ("sample.wav", b"RIFF", "audio/wav")})
        tts = client().post("/tts", json={"text": "synthèse secrète", "format": "plain"})
        render = client().post("/render", json={"text": "synthèse secrète", "format": "plain"})
    assert stt.status_code == 200
    assert tts.status_code == 200
    assert render.status_code == 200
    assert "transcription secrète" not in caplog.text
    assert "synthèse secrète" not in caplog.text


def test_tts_rejects_oversized_text(monkeypatch):
    monkeypatch.setattr(app_module.engines, "synthesize", lambda text, voice=None, speed=1.0: np.zeros(2400, dtype=np.float32))
    response = client().post("/tts", json={"text": "a" * 20001, "format": "plain"})
    assert response.status_code == 422


def test_stt_rejects_audio_longer_than_300_seconds(monkeypatch):
    monkeypatch.setattr(app_module.engines, "load_stt", lambda: None)
    payload = encode_wav(np.zeros(16000 * 301, dtype=np.float32), 16000)
    response = client().post("/stt", files={"audio": ("long.wav", payload, "audio/wav")})
    assert response.status_code == 413


def test_offline_model_loading_is_default():
    assert engines_module.OFFLINE_MODELS is True
    assert os.environ.get("HF_HUB_OFFLINE") == "1"
    assert os.environ.get("TRANSFORMERS_OFFLINE") == "1"


def test_hf_download_uses_local_files_only(monkeypatch):
    calls = []

    def fake_download(repo_id, filename, **kwargs):
        calls.append((repo_id, filename, kwargs))
        return "/tmp/model"

    monkeypatch.setattr("huggingface_hub.hf_hub_download", fake_download)
    assert engines_module._local_hf_download("org/model", "file.bin") == "/tmp/model"
    assert calls[0][2]["local_files_only"] is True
