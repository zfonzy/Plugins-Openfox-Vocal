from __future__ import annotations

import re
import unicodedata

import numpy as np

STOP_PHRASE = re.compile(
    r"^(arrete|arrete toi|arrete de parler|arretez|stop|stoppe|tais toi|silence|"
    r"coupe|coupe la parole|assez|ca suffit|chut|n en dis pas plus|shut up|be quiet)$"
)
RESUME_PHRASE = re.compile(
    r"^(oui|ouais|ok|okay|d accord|mm|mmm|mmh|hmm|hum|ah|euh|continue|vas y|"
    r"je t ecoute|go on|uh huh|hein|ouais ouais)$"
)

MAX_ECHO_LAG_S = 0.22
RESIDUAL_RATIO = 0.38


def normalize_barge_text(text: str) -> str:
    folded = unicodedata.normalize("NFD", str(text or "").lower())
    folded = "".join(char for char in folded if unicodedata.category(char) != "Mn")
    folded = re.sub(r"[^a-z0-9\s]", " ", folded)
    return re.sub(r"\s+", " ", folded).strip()


def _rms(samples: np.ndarray) -> float:
    if samples.size == 0:
        return 0.0
    return float(np.sqrt(np.mean(np.square(samples))))


def cancel_tts_echo(
    mic: np.ndarray,
    tts: np.ndarray,
    sample_rate: int,
) -> tuple[np.ndarray, int, float]:
    """Align the known TTS waveform to the microphone and subtract it.

    The microphone hears the speakers after an unknown delay. The lag that
    leaves the smallest residual is kept, then a least-squares gain scales
    the TTS reference before subtraction.
    """
    mic = np.asarray(mic, dtype=np.float64).reshape(-1)
    tts = np.asarray(tts, dtype=np.float64).reshape(-1)
    count = mic.size
    if count == 0:
        return mic, 0, 0.0
    max_lag = max(0, int(MAX_ECHO_LAG_S * max(1, int(sample_rate))))
    best_error = None
    best_lag = 0
    best_gain = 0.0
    best_residual = mic.copy()

    def consider(lag: int) -> None:
        nonlocal best_error, best_lag, best_gain, best_residual
        if tts.size < count + lag:
            return
        ref = tts[tts.size - count - lag : tts.size - lag] if lag else tts[-count:]
        denom = float(np.dot(ref, ref)) + 1e-12
        gain = min(2.0, max(0.0, float(np.dot(mic, ref)) / denom))
        residual = mic - gain * ref
        error = _rms(residual)
        if best_error is None or error < best_error:
            best_error = error
            best_lag = lag
            best_gain = gain
            best_residual = residual

    step = 4 if max_lag > 32 else 1
    for lag in range(0, max_lag + 1, step):
        consider(lag)
    if best_error is not None and step > 1:
        for lag in range(max(0, best_lag - step), min(max_lag, best_lag + step) + 1):
            consider(lag)
    return best_residual, best_lag, best_gain


def residual_hears_user(
    mic: np.ndarray,
    tts: np.ndarray,
    sample_rate: int = 16000,
    noise_floor: float = 0.012,
) -> bool:
    """True when the microphone still contains speech after the TTS is removed."""
    mic = np.asarray(mic, dtype=np.float64).reshape(-1)
    tts = np.asarray(tts, dtype=np.float64).reshape(-1)
    mic_level = _rms(mic)
    floor = max(0.0, float(noise_floor))
    if mic_level < max(floor * 1.4, 0.008):
        return False
    if tts.size == 0 or _rms(tts) < 0.008:
        return mic_level > max(floor * 1.6, 0.01)
    residual, _lag, _gain = cancel_tts_echo(mic, tts, sample_rate)
    residual_level = _rms(residual)
    threshold = max(floor * 2.2, 0.012)
    return residual_level > threshold and residual_level > mic_level * RESIDUAL_RATIO


def mic_hears_user(mic_rms: float, tts_rms: float, noise_floor: float, echo_gain: float) -> bool:
    """Level fallback used only when no TTS waveform is available."""
    mic = max(0.0, float(mic_rms))
    tts = max(0.0, float(tts_rms))
    floor = max(0.0, float(noise_floor))
    gain = min(1.5, max(0.05, float(echo_gain)))
    if tts < 0.008:
        return mic > max(floor * 1.6, 0.01)
    echo = tts * gain
    return mic > max(floor * 1.8, 0.012, echo * 1.55 + 0.008)


def classify_barge_in(text: str) -> str:
    """Decide what to do with speech heard while synthesis is playing.

    stop: the user asked to stop the current message.
    resume: a short acknowledgement, synthesis continues where it paused.
    reply: a new request or topic change, the current message stays stopped.
    """
    phrase = normalize_barge_text(text)
    if not phrase or len(phrase) < 2:
        return "resume"
    if STOP_PHRASE.match(phrase):
        return "stop"
    if RESUME_PHRASE.match(phrase):
        return "resume"
    return "reply"
