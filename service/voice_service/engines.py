from __future__ import annotations

import io
import logging
import os

import threading
import time
from dataclasses import dataclass, field
from typing import Any

import numpy as np

logger = logging.getLogger("openfox_voice.engines")

SAMPLE_RATE = 24000

FRENCH_VOICES = [
    {"id": "ff_siwis", "label": "Siwis (français, féminin)", "lang": "fr"},
]


def _resample(samples: np.ndarray, source_rate: int, target_rate: int) -> np.ndarray:
    if source_rate == target_rate or samples.size == 0:
        return samples
    if source_rate % target_rate == 0:
        factor = source_rate // target_rate
        usable = samples.size - (samples.size % factor)
        return samples[:usable].reshape(-1, factor).mean(axis=1)
    target_length = int(round(samples.size * target_rate / source_rate))
    positions = np.linspace(0, samples.size - 1, target_length)
    return np.interp(positions, np.arange(samples.size), samples).astype(np.float32)

STT_MODEL_CANDIDATES = ("large-v3-turbo", "turbo", "small")


@dataclass
class EngineConfig:
    stt_model: str = os.environ.get("OPENFOX_VOICE_STT_MODEL", "large-v3-turbo")
    stt_device: str = os.environ.get("OPENFOX_VOICE_STT_DEVICE", "cuda")
    stt_compute_type: str = os.environ.get("OPENFOX_VOICE_STT_COMPUTE", "float16")
    tts_voice: str = os.environ.get("OPENFOX_VOICE_TTS_VOICE", "ff_siwis")
    tts_lang: str = os.environ.get("OPENFOX_VOICE_TTS_LANG", "f")
    tts_device: str = os.environ.get("OPENFOX_VOICE_TTS_DEVICE", "cuda")
    default_language: str = os.environ.get("OPENFOX_VOICE_LANGUAGE", "fr")


@dataclass
class EngineState:
    stt_ready: bool = False
    tts_ready: bool = False
    stt_model: str | None = None
    stt_device: str | None = None
    tts_device: str | None = None
    cuda_available: bool = False
    gpu_name: str | None = None
    last_error: str | None = None
    timings: dict[str, float] = field(default_factory=dict)


class VoiceEngines:
    def __init__(self, config: EngineConfig | None = None) -> None:
        self.config = config or EngineConfig()
        self.state = EngineState()
        self._stt: Any = None
        self._tts: Any = None
        self._lock = threading.RLock()

    def _cuda_info(self) -> None:
        try:
            import torch

            self.state.cuda_available = bool(torch.cuda.is_available())
            if self.state.cuda_available:
                self.state.gpu_name = torch.cuda.get_device_name(0)
        except Exception as error:
            self.state.last_error = f"torch unavailable: {error}"
            self.state.cuda_available = False

    def load_stt(self) -> None:
        with self._lock:
            if self._stt is not None:
                return
            from faster_whisper import WhisperModel

            errors: list[str] = []
            models = [self.config.stt_model, *STT_MODEL_CANDIDATES]
            seen: set[str] = set()
            for model_name in models:
                if model_name in seen:
                    continue
                seen.add(model_name)
                for device, compute in (
                    (self.config.stt_device, self.config.stt_compute_type),
                    ("cpu", "int8"),
                ):
                    try:
                        started = time.perf_counter()
                        self._stt = WhisperModel(model_name, device=device, compute_type=compute)
                        self.state.stt_model = model_name
                        self.state.stt_device = device
                        self.state.stt_ready = True
                        self.state.timings["stt_load_s"] = round(time.perf_counter() - started, 2)
                        logger.info("STT ready: %s on %s (%s)", model_name, device, compute)
                        return
                    except Exception as error:
                        errors.append(f"{model_name}/{device}: {error}")
                        logger.warning("STT load failed (%s/%s): %s", model_name, device, error)
            self.state.last_error = "; ".join(errors[-3:])
            raise RuntimeError(f"Unable to load a Whisper model: {self.state.last_error}")

    def load_tts(self) -> None:
        with self._lock:
            if self._tts is not None:
                return
            from kokoro import KPipeline

            errors: list[str] = []
            for device in (self.config.tts_device, "cpu"):
                try:
                    started = time.perf_counter()
                    pipeline = KPipeline(lang_code=self.config.tts_lang, device=device)
                    self._tts = pipeline
                    self.state.tts_device = device
                    self.state.tts_ready = True
                    self.state.timings["tts_load_s"] = round(time.perf_counter() - started, 2)
                    logger.info("TTS ready: kokoro %s on %s", self.config.tts_voice, device)
                    return
                except TypeError:
                    try:
                        pipeline = KPipeline(lang_code=self.config.tts_lang)
                        self._tts = pipeline
                        self.state.tts_device = "auto"
                        self.state.tts_ready = True
                        logger.info("TTS ready: kokoro %s (auto device)", self.config.tts_voice)
                        return
                    except Exception as error:
                        errors.append(str(error))
                        logger.warning("TTS load failed: %s", error)
                except Exception as error:
                    errors.append(str(error))
                    logger.warning("TTS load failed on %s: %s", device, error)
            self.state.last_error = "; ".join(errors[-3:])
            raise RuntimeError(f"Unable to load Kokoro: {self.state.last_error}")

    def warmup(self) -> None:
        self._cuda_info()
        try:
            self.load_stt()
        except Exception as error:
            logger.error("STT warmup failed: %s", error)
        try:
            self.load_tts()
            self.synthesize("Bonjour.")
        except Exception as error:
            logger.error("TTS warmup failed: %s", error)

    def _decode(self, data: bytes) -> np.ndarray:
        import soundfile as sf

        try:
            samples, rate = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
            mono = samples.mean(axis=1)
            if rate != 16000:
                mono = _resample(mono, rate, 16000)
            return mono.astype(np.float32)
        except Exception:
            pass
        import shutil
        import subprocess

        if shutil.which("ffmpeg"):
            process = subprocess.run(
                ["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "s16le", "-ac", "1", "-ar", "16000", "pipe:1"],
                input=data,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=False,
                timeout=120,
            )
            if process.returncode == 0 and process.stdout:
                return np.frombuffer(process.stdout, dtype=np.int16).astype(np.float32) / 32768.0
        raise RuntimeError("unsupported audio payload (install ffmpeg for non-WAV formats)")

    def _normalize(self, audio: np.ndarray) -> tuple[np.ndarray, float]:
        peak = float(np.max(np.abs(audio))) if audio.size else 0.0
        if peak <= 0.0001:
            return audio, 0.0
        if peak < 0.5:
            audio = audio * min(8.0, 0.9 / peak)
        return audio.astype(np.float32), peak

    def _run_stt(self, audio: np.ndarray, language: str | None, vad: bool) -> tuple[str, Any]:
        segments, info = self._stt.transcribe(
            audio,
            language=language or self.config.default_language,
            beam_size=1,
            vad_filter=vad,
            vad_parameters={"min_silence_duration_ms": 300},
            condition_on_previous_text=False,
            without_timestamps=True,
        )
        text = " ".join(segment.text.strip() for segment in segments).strip()
        return text, info

    def transcribe(self, data: bytes, language: str | None = None, vad: bool = True) -> dict[str, Any]:
        self.load_stt()
        started = time.perf_counter()
        audio = self._decode(data)
        if audio.size == 0:
            raise RuntimeError("empty audio")
        duration = float(audio.size) / 16000.0
        audio, peak = self._normalize(audio)
        text, info = self._run_stt(audio, language, vad)
        if not text and vad:
            logger.info("VAD removed the whole utterance (peak %.4f), retrying without VAD", peak)
            text, info = self._run_stt(audio, language, False)
        latency = time.perf_counter() - started
        return {
            "text": text,
            "language": getattr(info, "language", language or self.config.default_language),
            "language_probability": float(getattr(info, "language_probability", 1.0) or 0.0),
            "duration": round(duration, 2),
            "latency_ms": int(latency * 1000),
            "rtf": round(latency / duration, 3) if duration > 0 else None,
            "peak": round(peak, 4),
        }

    def synthesize(self, text: str, voice: str | None = None, speed: float = 1.0) -> np.ndarray:
        self.load_tts()
        voice_id = voice or self.config.tts_voice
        chunks: list[np.ndarray] = []
        generator = self._tts(text, voice=voice_id, speed=speed, split_pattern=r"\n+")
        for _, _, audio in generator:
            if audio is None:
                continue
            array = np.asarray(audio, dtype=np.float32)
            if array.size:
                chunks.append(array)
        if not chunks:
            return np.zeros(0, dtype=np.float32)
        silence = np.zeros(int(SAMPLE_RATE * 0.06), dtype=np.float32)
        merged: list[np.ndarray] = []
        for chunk in chunks:
            merged.append(chunk)
            merged.append(silence)
        return np.concatenate(merged[:-1]) if merged else np.zeros(0, dtype=np.float32)

    def describe(self) -> dict[str, Any]:
        return {
            "cuda": self.state.cuda_available,
            "gpu": self.state.gpu_name,
            "stt": {
                "model": self.state.stt_model or self.config.stt_model,
                "device": self.state.stt_device,
                "compute_type": self.config.stt_compute_type,
                "ready": self.state.stt_ready,
            },
            "tts": {
                "engine": "kokoro",
                "voice": self.config.tts_voice,
                "device": self.state.tts_device,
                "sample_rate": SAMPLE_RATE,
                "ready": self.state.tts_ready,
            },
            "language": self.config.default_language,
            "timings": self.state.timings,
            "last_error": self.state.last_error,
        }


def encode_wav(samples: np.ndarray, sample_rate: int = SAMPLE_RATE) -> bytes:
    import soundfile as sf

    buffer = io.BytesIO()
    sf.write(buffer, samples, sample_rate, format="WAV", subtype="PCM_16")
    return buffer.getvalue()
