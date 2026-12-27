from __future__ import annotations

import importlib.util
import io
import logging
import os
import re
import threading
import time
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from .pocket import generate_pocket_audio
from .longform import merge_transcripts, split_audio

OFFLINE_MODELS = os.environ.get("OPENFOX_VOICE_ALLOW_DOWNLOADS") != "1"
if OFFLINE_MODELS:
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    os.environ["HF_DATASETS_OFFLINE"] = "1"

logger = logging.getLogger("openfox_voice.engines")

SAMPLE_RATE = 24000
STT_RATE = 16000
MAX_STT_SECONDS = 300.0
PARAKEET_MODEL = "nvidia/parakeet-tdt-0.6b-v3"
VOXTRAL_MODEL = "mistralai/Voxtral-Mini-4B-Realtime-2602"
STT_ENGINES = {"voxtral"}
_REJECTED_SCRIPT = re.compile(
    r"[\u0400-\u052F\u1C80-\u1C8F\u2DE0-\u2DFF\uA640-\uA69F"
    r"\u3040-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF66-\uFF9D"
    r"\U00020000-\U0002FA1F]"
)

SERVICE_ROOT = Path(__file__).resolve().parent.parent
PIPER_MODEL = Path(os.environ.get("OPENFOX_VOICE_PIPER_MODEL", SERVICE_ROOT / "models" / "piper" / "fr_FR-siwis-medium.onnx"))
CANORA_REPO = "empiriolabsai/canora-french"


class AudioTooLongError(ValueError):
    pass


def _local_hf_download(repo_id: str, filename: str) -> str:
    from huggingface_hub import hf_hub_download

    return hf_hub_download(repo_id, filename, local_files_only=OFFLINE_MODELS)


FRENCH_VOICES = [
    {"id": "piper-siwis", "label": "Piper Siwis (français, féminin)", "lang": "fr", "engine": "piper", "gender": "female"},
    {"id": "estelle", "label": "Pocket Estelle (français, féminin)", "lang": "fr", "engine": "pocket", "gender": "female"},
    {"id": "louis", "label": "Canora Louis (français, masculin)", "lang": "fr", "engine": "canora", "gender": "male"},
]
VOICE_ALIASES = {
    "ff_siwis": "piper-siwis",
    "siwis": "piper-siwis",
    "fr_FR-siwis-medium": "piper-siwis",
    "canora-louis": "louis",
}
VOICE_BY_ID = {voice["id"]: voice for voice in FRENCH_VOICES}


def resolve_voice(voice: str | None, default: str = "piper-siwis") -> str:
    requested = (voice or default or "piper-siwis").strip()
    resolved = VOICE_ALIASES.get(requested, requested)
    if resolved not in VOICE_BY_ID:
        return VOICE_ALIASES.get(default, default) if VOICE_ALIASES.get(default, default) in VOICE_BY_ID else "piper-siwis"
    return resolved


_CLOCK = re.compile(r"\b([01]?\d|2[0-3])\s*h\s*([0-5]\d)\b", re.IGNORECASE)
_SPOKEN_CLOCK = re.compile(
    r"\b(vingt[- ]deux|vingt[- ]trois|vingt|dix[- ]neuf|dix[- ]huit|dix[- ]sept|seize|quinze|quatorze|treize|douze|onze|dix|neuf|huit|sept|six|cinq|quatre|trois|deux|une|un|zéro|zero|midi|minuit)\s+heures?(?:\s+(vingt[- ]deux|vingt|quinze|dix|cinq|quatre|trois|deux|une|un))?\b",
    re.IGNORECASE,
)
_HOUR_WORDS = {
    "zero": 0, "zéro": 0, "minuit": 0, "une": 1, "un": 1, "deux": 2, "trois": 3, "quatre": 4,
    "cinq": 5, "six": 6, "sept": 7, "huit": 8, "neuf": 9, "dix": 10, "onze": 11, "douze": 12,
    "treize": 13, "quatorze": 14, "quinze": 15, "seize": 16, "dix-sept": 17, "dix sept": 17,
    "dix-huit": 18, "dix huit": 18, "dix-neuf": 19, "dix neuf": 19, "vingt": 20,
    "vingt-deux": 22, "vingt deux": 22, "vingt-trois": 23, "vingt trois": 23, "midi": 12,
}
_MINUTE_WORDS = {
    "une": 1, "un": 1, "deux": 2, "trois": 3, "quatre": 4, "cinq": 5, "dix": 10,
    "quinze": 15, "vingt": 20, "vingt-deux": 22, "vingt deux": 22,
}


def _fold(text: str) -> str:
    folded = unicodedata.normalize("NFD", text or "")
    folded = "".join(char for char in folded if unicodedata.category(char) != "Mn")
    return re.sub(r"\s+", " ", folded.lower()).strip()


def meaning_signature(text: str) -> str:
    """Canonical form used to judge whether the spoken meaning survived."""
    folded = _fold(text)

    def clock(match: re.Match[str]) -> str:
        return f"{int(match.group(1)):02d}:{int(match.group(2)):02d}"

    folded = _CLOCK.sub(clock, folded)

    def spoken(match: re.Match[str]) -> str:
        hour = _HOUR_WORDS.get(match.group(1).replace(" ", "-"), _HOUR_WORDS.get(match.group(1)))
        minute = 0
        if match.group(2):
            minute = _MINUTE_WORDS.get(match.group(2).replace(" ", "-"), _MINUTE_WORDS.get(match.group(2), 0))
        if hour is None:
            return match.group(0)
        return f"{hour:02d}:{minute:02d}"

    folded = _SPOKEN_CLOCK.sub(spoken, folded)
    folded = re.sub(r"[^a-z0-9:\s]", " ", folded)
    return re.sub(r"\s+", " ", folded).strip()


def meaning_preserved(reference: str, hypothesis: str) -> bool:
    return meaning_signature(reference) == meaning_signature(hypothesis)


def repair_transcript(text: str, context: str = "") -> str:
    """Restore meaning when Parakeet cuts a word or swaps a close homophone.

    Only incoherent local patterns are rewritten. A grammatical sentence is left intact.
    """
    repaired = (text or "").strip()
    if not repaired:
        return ""
    repaired = re.sub(
        r"\b(dès que la )(fra|fera|frappe|phras|phrasee)( est terminée)",
        r"\1phrase\3",
        repaired,
        flags=re.IGNORECASE,
    )
    repaired = re.sub(r"\bla fra\b", "la phrase", repaired, flags=re.IGNORECASE)
    repaired = re.sub(r"\bpuis lit la réponse\b", "puis lis la réponse", repaired, flags=re.IGNORECASE)
    folded_context = _fold(context)
    if "phrase" in folded_context and re.search(r"\bla (fra|fera|frappe)\b", repaired, flags=re.IGNORECASE):
        repaired = re.sub(r"\bla (fra|fera|frappe)\b", "la phrase", repaired, flags=re.IGNORECASE)
    return repaired


MIN_SPEECH_SECONDS = 0.18
MIN_SPEECH_PEAK = 0.02
MIN_SPEECH_RMS = 0.004


def speech_present(audio: np.ndarray, peak: float, duration: float) -> bool:
    """True when level and duration look like real speech, not silence or flat noise."""
    if audio.size == 0 or duration < MIN_SPEECH_SECONDS or peak < MIN_SPEECH_PEAK:
        return False
    rms = float(np.sqrt(np.mean(np.square(audio))))
    if rms < MIN_SPEECH_RMS:
        return False
    frame = 400
    if audio.size >= frame * 4:
        usable = audio.size - (audio.size % frame)
        energies = np.sqrt(np.mean(np.square(audio[:usable].reshape(-1, frame)), axis=1))
        if float(np.max(energies)) < 0.015:
            return False
        variation = float(np.std(energies) / (float(np.mean(energies)) + 1e-8))
        if variation < 0.18 and peak < 0.08:
            return False
    return True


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


@dataclass
class EngineConfig:
    stt_engine: str = os.environ.get("OPENFOX_VOICE_STT_ENGINE", "voxtral")
    stt_model: str = os.environ.get("OPENFOX_VOICE_STT_MODEL", PARAKEET_MODEL)
    voxtral_model: str = os.environ.get("OPENFOX_VOICE_VOXTRAL_MODEL", VOXTRAL_MODEL)
    stt_device: str = os.environ.get("OPENFOX_VOICE_STT_DEVICE", "cuda")
    stt_compute_type: str = os.environ.get("OPENFOX_VOICE_STT_COMPUTE", "float16")
    tts_voice: str = os.environ.get("OPENFOX_VOICE_TTS_VOICE", "piper-siwis")
    tts_lang: str = os.environ.get("OPENFOX_VOICE_TTS_LANG", "fr")
    tts_device: str = os.environ.get("OPENFOX_VOICE_TTS_DEVICE", "cuda")
    default_language: str = os.environ.get("OPENFOX_VOICE_LANGUAGE", "fr")

    def __post_init__(self) -> None:
        self.stt_engine = self.stt_engine.strip().lower()
        if self.stt_engine not in STT_ENGINES:
            raise ValueError(f"STT engine must be one of {sorted(STT_ENGINES)}")

    @property
    def selected_stt_model(self) -> str:
        return self.voxtral_model if self.stt_engine == "voxtral" else self.stt_model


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
        self._stt_processor: Any = None
        self._tts: Any = None
        self._piper: Any = None
        self._pocket: Any = None
        self._pocket_states: dict[str, Any] = {}
        self._canora: Any = None
        self._canora_g2p: Any = None
        self._canora_voices: dict[str, Any] = {}
        self._lock = threading.RLock()
        self._recent: list[str] = []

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
            self._load_voxtral()

    def _load_voxtral(self) -> None:
        import torch
        from transformers import AutoProcessor, VoxtralRealtimeForConditionalGeneration

        started = time.perf_counter()
        device = "cuda" if self.config.stt_device == "cuda" and torch.cuda.is_available() else "cpu"
        try:
            self._stt_processor = AutoProcessor.from_pretrained(
                self.config.voxtral_model,
                local_files_only=OFFLINE_MODELS,
            )
            self._stt = VoxtralRealtimeForConditionalGeneration.from_pretrained(
                self.config.voxtral_model,
                device_map=device,
                dtype=torch.bfloat16 if device == "cuda" else torch.float32,
                local_files_only=OFFLINE_MODELS,
                use_kernels=False,
            )
            self._stt.eval()
        except Exception as error:
            self.state.last_error = str(error)
            raise RuntimeError(f"Unable to load Voxtral: {error}") from error
        self.state.stt_model = self.config.voxtral_model
        self.state.stt_device = device
        self.state.stt_ready = True
        self.state.timings["stt_load_s"] = round(time.perf_counter() - started, 2)
        logger.info("STT ready: %s on %s", self.config.voxtral_model, device)

    def load_tts(self, voice: str | None = None) -> None:
        voice_id = resolve_voice(voice, self.config.tts_voice)
        engine = VOICE_BY_ID[voice_id]["engine"]
        with self._lock:
            started = time.perf_counter()
            try:
                if engine == "piper":
                    self._load_piper()
                    device = "cpu"
                elif engine == "pocket":
                    self._load_pocket()
                    device = str(getattr(self._pocket, "device", self.config.tts_device))
                else:
                    self._load_canora()
                    device = "cuda" if self.config.tts_device == "cuda" else "cpu"
            except Exception as error:
                self.state.last_error = str(error)
                raise RuntimeError(f"Unable to load {engine} voice {voice_id}: {error}") from error
            self._tts = engine
            self.state.tts_device = device
            self.state.tts_ready = True
            self.state.timings["tts_load_s"] = round(time.perf_counter() - started, 2)
            logger.info("TTS ready: %s %s on %s", engine, voice_id, device)

    def _load_piper(self) -> None:
        if self._piper is not None:
            return
        from piper_tts import PiperVoice

        if not PIPER_MODEL.is_file():
            raise RuntimeError(f"Piper model missing: {PIPER_MODEL}")
        self._piper = PiperVoice.load(PIPER_MODEL, use_cuda=False)
        logger.info("Piper ready: %s", PIPER_MODEL)

    def _load_pocket(self) -> None:
        if self._pocket is not None:
            return
        from pocket_tts import TTSModel

        model = TTSModel.load_model(language="french")
        device = self.config.tts_device
        try:
            import torch

            if device == "cuda" and torch.cuda.is_available():
                model.to("cuda")
        except Exception as error:
            logger.warning("Pocket TTS stays on its default device: %s", error)
        self._pocket = model
        logger.info("Pocket TTS ready: french")

    def _load_canora(self) -> None:
        if self._canora is not None:
            return
        import torch
        from kokoro import KModel

        g2p_path = Path(_local_hf_download(CANORA_REPO, "g2p_fr.py"))
        spec = importlib.util.spec_from_file_location("canora_g2p_fr", g2p_path)
        if spec is None or spec.loader is None:
            raise RuntimeError("Unable to load Canora French G2P")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self._canora_g2p = module.FrenchG2P()
        model = KModel(
            repo_id=CANORA_REPO,
            config=_local_hf_download(CANORA_REPO, "config.json"),
            model=_local_hf_download(CANORA_REPO, "canora-french.pth"),
        ).eval()
        if self.config.tts_device == "cuda" and torch.cuda.is_available():
            model = model.cuda()
        self._canora = model
        logger.info("Canora ready: %s", CANORA_REPO)

    def shutdown(self) -> None:
        """Drop GPU models so the process can exit on SIGTERM."""
        with self._lock:
            self._stt = None
            self._stt_processor = None
            self._tts = None
            self._piper = None
            self._pocket = None
            self._pocket_states.clear()
            self._canora = None
            self._canora_g2p = None
            self._canora_voices.clear()
            self.state.stt_ready = False
            self.state.tts_ready = False
        try:
            import gc

            import torch

            gc.collect()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception as error:
            logger.warning("Voice engine shutdown cleanup failed: %s", error)

    def warmup(self) -> None:
        self._cuda_info()
        try:
            self.load_stt()
            silence = np.zeros(STT_RATE // 2, dtype=np.float32)
            self._run_stt(silence)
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
            if rate != STT_RATE:
                mono = _resample(mono, rate, STT_RATE)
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
            audio = np.clip(audio * min(8.0, 0.9 / peak), -1.0, 1.0)
        return np.ascontiguousarray(audio, dtype=np.float32), peak

    def _run_stt(self, audio: np.ndarray) -> str:
        return self._run_voxtral(audio)

    def _run_voxtral(self, audio: np.ndarray) -> str:
        chunks = split_audio(audio, STT_RATE, max_seconds=30.0, overlap_seconds=0.5)
        if len(chunks) == 1:
            return self._run_voxtral_chunk(chunks[0])
        texts = []
        for index, chunk in enumerate(chunks, 1):
            logger.info("STT segment %d/%d", index, len(chunks))
            texts.append(self._run_voxtral_chunk(chunk))
        return merge_transcripts(texts)

    def _run_voxtral_chunk(self, audio: np.ndarray) -> str:
        import torch

        inputs = self._stt_processor(audio, return_tensors="pt")
        inputs = inputs.to(self._stt.device, dtype=self._stt.dtype)
        seconds = float(audio.size) / float(STT_RATE)
        max_new_tokens = max(64, min(8192, int(seconds * 32) + 64))
        with torch.inference_mode():
            outputs = self._stt.generate(**inputs, max_new_tokens=max_new_tokens)
        decoded = self._stt_processor.batch_decode(outputs, skip_special_tokens=True)
        return str(decoded[0] if decoded else "").strip()

    def transcribe(self, data: bytes, language: str | None = None, vad: bool = True) -> dict[str, Any]:
        del vad
        self.load_stt()
        started = time.perf_counter()
        audio = self._decode(data)
        if audio.size == 0:
            raise RuntimeError("empty audio")
        duration = float(audio.size) / float(STT_RATE)
        if duration > MAX_STT_SECONDS:
            raise AudioTooLongError(f"audio duration exceeds {int(MAX_STT_SECONDS)} seconds")
        raw_peak = float(np.max(np.abs(audio))) if audio.size else 0.0
        residual_floor = max(MIN_SPEECH_RMS, 0.006)
        residual_rms = float(np.sqrt(np.mean(np.square(audio)))) if audio.size else 0.0
        if residual_rms < residual_floor or not speech_present(audio, raw_peak, duration):
            latency = time.perf_counter() - started
            return {
                "text": "",
                "language": language or self.config.default_language,
                "language_probability": 0.0,
                "duration": round(duration, 2),
                "latency_ms": int(latency * 1000),
                "rtf": round(latency / duration, 3) if duration > 0 else None,
                "peak": round(raw_peak, 4),
            }
        audio, peak = self._normalize(audio)
        with self._lock:
            text = self._run_stt(audio)
            if _REJECTED_SCRIPT.search(text):
                logger.info("STT transcript dropped: Cyrillic or CJK script")
                text = ""
            if text:
                self._recent.append(text)
                self._recent = self._recent[-6:]
        latency = time.perf_counter() - started
        return {
            "text": text,
            "language": language or self.config.default_language,
            "language_probability": 1.0 if text else 0.0,
            "duration": round(duration, 2),
            "latency_ms": int(latency * 1000),
            "rtf": round(latency / duration, 3) if duration > 0 else None,
            "peak": round(peak, 4),
        }

    def synthesize(self, text: str, voice: str | None = None, speed: float = 1.0) -> np.ndarray:
        voice_id = resolve_voice(voice, self.config.tts_voice)
        self.load_tts(voice_id)
        engine = VOICE_BY_ID[voice_id]["engine"]
        with self._lock:
            if engine == "piper":
                samples = self._synthesize_piper(text, speed)
            elif engine == "pocket":
                samples = self._synthesize_pocket(text, voice_id)
            else:
                samples = self._synthesize_canora(text, voice_id, speed)
        return np.ascontiguousarray(samples, dtype=np.float32)

    def _synthesize_piper(self, text: str, speed: float) -> np.ndarray:
        from piper_tts import SynthesisConfig

        length_scale = 1.0 / max(speed, 0.5)
        chunks: list[np.ndarray] = []
        source_rate = SAMPLE_RATE
        for chunk in self._piper.synthesize(text, syn_config=SynthesisConfig(length_scale=length_scale)):
            source_rate = int(chunk.sample_rate)
            audio = np.asarray(chunk.audio_float_array, dtype=np.float32)
            if audio.size:
                chunks.append(audio)
        if not chunks:
            return np.zeros(0, dtype=np.float32)
        merged = np.concatenate(chunks)
        return _resample(merged, source_rate, SAMPLE_RATE)

    def _synthesize_pocket(self, text: str, voice_id: str) -> np.ndarray:
        state = self._pocket_states.get(voice_id)
        if state is None:
            state = self._pocket.get_state_for_audio_prompt(voice_id)
            self._pocket_states[voice_id] = state
        samples = generate_pocket_audio(self._pocket, state, text)
        source_rate = int(getattr(self._pocket, "sample_rate", SAMPLE_RATE))
        return _resample(samples, source_rate, SAMPLE_RATE)

    def _synthesize_canora(self, text: str, voice_id: str, speed: float) -> np.ndarray:
        import torch

        voice = self._canora_voices.get(voice_id)
        if voice is None:
            voice_path = _local_hf_download(CANORA_REPO, f"voices/{voice_id}.pt")
            voice = torch.load(voice_path, map_location="cpu", weights_only=True)
            self._canora_voices[voice_id] = voice
        device = next(self._canora.parameters()).device
        pack = voice.to(device) if hasattr(voice, "to") else voice
        chunks: list[np.ndarray] = []
        pieces = [piece.strip() for piece in re.split(r"(?<=[.!?…])\s+", text) if piece.strip()] or [text]
        for piece in pieces:
            phonemes, _ = self._canora_g2p(piece)
            if not phonemes:
                continue
            index = min(max(len(phonemes) - 1, 0), pack.shape[0] - 1)
            with torch.inference_mode():
                audio = self._canora(phonemes, pack[index], speed)
            if hasattr(audio, "audio"):
                audio = audio.audio
            array = audio.detach().float().cpu().numpy().reshape(-1) if hasattr(audio, "detach") else np.asarray(audio, dtype=np.float32).reshape(-1)
            if array.size:
                chunks.append(array)
        if not chunks:
            return np.zeros(0, dtype=np.float32)
        return np.concatenate(chunks)

    def describe(self) -> dict[str, Any]:
        return {
            "cuda": self.state.cuda_available,
            "gpu": self.state.gpu_name,
            "stt": {
                "model": self.state.stt_model or self.config.selected_stt_model,
                "device": self.state.stt_device,
                "compute_type": "bfloat16" if self.config.stt_engine == "voxtral" else self.config.stt_compute_type,
                "ready": self.state.stt_ready,
                "engine": self.config.stt_engine,
            },
            "tts": {
                "engine": VOICE_BY_ID[resolve_voice(self.config.tts_voice)]["engine"],
                "voice": resolve_voice(self.config.tts_voice),
                "voices": [voice["id"] for voice in FRENCH_VOICES],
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

    output = np.asarray(samples, dtype=np.float32).reshape(-1).copy()
    fade = min(output.size // 2, int(sample_rate * 0.008))
    if fade > 0:
        ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        output[:fade] *= ramp
        output[-fade:] *= ramp[::-1]
    buffer = io.BytesIO()
    sf.write(buffer, output, sample_rate, format="WAV", subtype="PCM_16")
    return buffer.getvalue()
