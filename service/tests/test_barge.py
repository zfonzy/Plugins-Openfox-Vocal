import numpy as np

from voice_service.barge import cancel_tts_echo, classify_barge_in, mic_hears_user, residual_hears_user

RATE = 16000
FRAME = 2048


def speech(count: int, f0: float, amp: float, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    time = np.arange(count) / RATE
    drift = np.cumsum(rng.normal(0, 0.004, count))
    pitch = f0 * (1 + 0.04 * np.sin(2 * np.pi * 3.2 * time) + drift)
    phase = 2 * np.pi * np.cumsum(pitch) / RATE
    envelope = 0.55 + 0.45 * np.sin(2 * np.pi * 2.4 * time + seed) ** 2
    signal = np.zeros(count)
    for harmonic, weight in enumerate((1.0, 0.55, 0.3, 0.18, 0.1), start=1):
        signal += weight * np.sin(phase * harmonic)
    signal += 0.04 * rng.normal(size=count)
    return (signal * amp * envelope).astype(np.float64)


def delayed_echo(history: np.ndarray, delay: int, gain: float) -> np.ndarray:
    return gain * history[-(FRAME + delay) : -delay]


def test_stop_phrases_end_the_current_message():
    assert classify_barge_in("Arrête.") == "stop"
    assert classify_barge_in("tais-toi") == "stop"
    assert classify_barge_in("ça suffit") == "stop"


def test_acknowledgements_resume_synthesis():
    assert classify_barge_in("oui") == "resume"
    assert classify_barge_in("d'accord") == "resume"
    assert classify_barge_in("continue") == "resume"
    assert classify_barge_in("") == "resume"


def test_new_request_or_topic_change_asks_for_a_reply():
    assert classify_barge_in("Quelle heure est-il ?") == "reply"
    assert classify_barge_in("Change de sujet, parle-moi de FreeCAD") == "reply"
    assert classify_barge_in("Attends, ouvre le dossier") == "reply"


def test_passive_listen_ignores_tts_echo():
    assert mic_hears_user(0.03, 0.08, 0.012, 0.4) is False


def test_passive_listen_detects_user_over_tts():
    assert mic_hears_user(0.09, 0.08, 0.012, 0.4) is True
    assert mic_hears_user(0.03, 0.002, 0.012, 0.4) is True
    assert mic_hears_user(0.004, 0.002, 0.012, 0.4) is False


def test_delayed_tts_captured_by_the_mic_is_not_the_user():
    delay = int(0.07 * RATE)
    history = speech(FRAME + int(0.22 * RATE) + 400, 145, 0.22, 3)
    echo = delayed_echo(history, delay, 0.55)
    residual, lag, gain = cancel_tts_echo(echo, history, RATE)
    assert abs(lag - delay) <= 1
    assert gain > 0.4
    assert float(np.sqrt(np.mean(np.square(residual)))) < 0.004
    assert residual_hears_user(echo, history, RATE, 0.012) is False
    # A level comparison would treat this loud echo as a human voice.
    assert mic_hears_user(float(np.sqrt(np.mean(np.square(echo)))), 0.08, 0.012, 0.2) is True


def test_real_voice_remains_after_tts_subtraction():
    delay = int(0.07 * RATE)
    history = speech(FRAME + int(0.22 * RATE) + 400, 145, 0.22, 3)
    voice = speech(FRAME, 190, 0.12, 9)
    assert residual_hears_user(voice, history, RATE, 0.012) is True
    mixed = delayed_echo(history, delay, 0.42) + voice
    assert residual_hears_user(mixed, history, RATE, 0.012) is True


def test_quiet_microphone_is_ignored():
    history = speech(FRAME + int(0.22 * RATE) + 400, 145, 0.22, 3)
    quiet = 0.002 * np.random.default_rng(0).normal(size=FRAME)
    assert residual_hears_user(quiet, history, RATE, 0.012) is False
