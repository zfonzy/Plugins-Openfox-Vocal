import os

os.environ["OPENFOX_VOICE_NO_WARMUP"] = "1"

import numpy as np
import pytest
from fastapi.testclient import TestClient

from voice_service import app as app_module
from voice_service.engines import SAMPLE_RATE, EngineState


@pytest.fixture()
def client(monkeypatch):
    engines = app_module.engines
    engines.state = EngineState(
        stt_ready=True,
        tts_ready=True,
        stt_model="nvidia/parakeet-tdt-0.6b-v3",
        stt_device="cuda",
        tts_device="cuda",
        cuda_available=True,
        gpu_name="Test GPU",
    )

    monkeypatch.setattr(
        engines,
        "transcribe",
        lambda data, language=None, vad=True: {
            "text": "bonjour le monde",
            "language": language or "fr",
            "language_probability": 0.99,
            "duration": 2.0,
            "latency_ms": 420,
            "rtf": 0.21,
        },
    )
    monkeypatch.setattr(
        engines,
        "synthesize",
        lambda text, voice=None, speed=1.0: np.zeros(int(SAMPLE_RATE * 0.2), dtype=np.float32),
    )
    return TestClient(app_module.app)


def test_health_reports_cuda_and_engines(client):
    response = client.get("/health")
    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["cuda"] is True
    assert payload["stt"]["model"] == "nvidia/parakeet-tdt-0.6b-v3"
    assert payload["tts"]["engine"] == "piper"
    assert payload["tts"]["voice"] == "piper-siwis"
    assert payload["stt"]["engine"] == "parakeet"


def test_voices_lists_french_voice(client):
    payload = client.get("/voices").json()
    ids = [voice["id"] for voice in payload["voices"]]
    assert ids == ["piper-siwis", "estelle", "louis"]
    assert payload["default"] == "piper-siwis"


def test_stt_returns_text_and_latency(client):
    response = client.post(
        "/stt",
        files={"audio": ("sample.wav", b"RIFFfake", "audio/wav")},
        params={"language": "fr"},
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["text"] == "bonjour le monde"
    assert payload["latency_ms"] == 420


def test_barge_listen_separates_echo_from_user(client):
    echo = client.post("/barge/listen", json={"mic_rms": 0.03, "tts_rms": 0.08, "noise_floor": 0.012, "echo_gain": 0.4})
    user = client.post("/barge/listen", json={"mic_rms": 0.09, "tts_rms": 0.08, "noise_floor": 0.012, "echo_gain": 0.4})
    assert echo.status_code == 200 and echo.json()["user"] is False
    assert user.status_code == 200 and user.json()["user"] is True


def test_barge_classifies_stop_resume_and_reply(client):
    assert client.post("/barge", json={"text": "arrête"}).json()["action"] == "stop"
    assert client.post("/barge", json={"text": "oui"}).json()["action"] == "resume"
    assert client.post("/barge", json={"text": "quelle heure est-il"}).json()["action"] == "reply"


def test_stt_rejects_empty_payload(client):
    response = client.post("/stt", files={"audio": ("sample.wav", b"", "audio/wav")})
    assert response.status_code == 400


def test_tts_returns_wav_audio(client):
    response = client.post("/tts", json={"text": "## Titre\n\nContenu.", "format": "markdown"})
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"
    assert response.content[:4] == b"RIFF"
    assert "Titre" in response.headers["x-spoken-text"]


def test_tts_handles_french_apostrophes(client):
    response = client.post("/tts", json={"text": "Ce n’était pas le plugin, c’était l’audio.", "format": "plain"})
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"


def test_tts_rejects_empty_text(client):
    response = client.post("/tts", json={"text": "", "format": "plain"})
    assert response.status_code == 422


def test_render_returns_spoken_text(client):
    payload = client.post("/render", json={"text": "- a\n- b", "format": "markdown"}).json()
    assert payload["spoken"].startswith("premièrement")
