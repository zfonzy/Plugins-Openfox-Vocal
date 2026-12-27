from __future__ import annotations

import logging
import os
import threading
import time

from typing import Any
from urllib.parse import quote

from fastapi import FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from .engines import (
    FRENCH_VOICES,
    SAMPLE_RATE,
    AudioTooLongError,
    EngineConfig,
    VoiceEngines,
    encode_wav,
    resolve_voice,
)
from .textprep import SpeechOptions, markdown_to_speech, plain_to_speech

logging.basicConfig(
    level=os.environ.get("OPENFOX_VOICE_LOG_LEVEL", "INFO"),
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger("openfox_voice.app")

app = FastAPI(title="OpenFox Voice Service", version="1.0.0")


def _allowed_origins() -> set[str]:
    configured = os.environ.get(
        "OPENFOX_VOICE_ALLOWED_ORIGINS",
        "http://localhost:10369,http://127.0.0.1:10369",
    )
    return {origin.strip().rstrip("/") for origin in configured.split(",") if origin.strip()}


app.add_middleware(
    CORSMiddleware,
    allow_origins=sorted(_allowed_origins()),
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["content-type"],
)


@app.middleware("http")
async def protect_voice_routes(request: Request, call_next):
    origin = request.headers.get("origin")
    if origin and origin.rstrip("/") not in _allowed_origins():
        return JSONResponse({"detail": "origin not allowed"}, status_code=403)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    if request.url.path in {"/stt", "/tts", "/render"}:
        response.headers["Cache-Control"] = "no-store"
    return response

engines = VoiceEngines(EngineConfig())
_warmup_lock = threading.Lock()
_warmup_started = False


class SpeechOptionsModel(BaseModel):
    read_code: bool = False
    announce_headings: bool = True
    announce_tables: bool = True
    announce_links: bool = True
    speak_symbols: bool = False

    def to_options(self) -> SpeechOptions:
        return SpeechOptions(
            read_code=self.read_code,
            announce_headings=self.announce_headings,
            announce_tables=self.announce_tables,
            announce_links=self.announce_links,
            speak_symbols=self.speak_symbols,
        )


class TTSRequest(BaseModel):
    text: str = Field(min_length=1, max_length=20000)
    voice: str | None = Field(default=None, max_length=64)
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    format: str = Field(default="markdown", pattern="^(markdown|plain)$")
    options: SpeechOptionsModel = Field(default_factory=SpeechOptionsModel)


def _start_warmup() -> None:
    global _warmup_started
    with _warmup_lock:
        if _warmup_started:
            return
        _warmup_started = True

    def run() -> None:
        logger.info("Warming up voice engines")
        engines.warmup()
        logger.info("Warmup finished: %s", engines.describe())

    threading.Thread(target=run, name="voice-warmup", daemon=True).start()


MAX_STT_BYTES = 16 * 1024 * 1024


def _log_text(kind: str, text: str) -> None:
    if os.environ.get("OPENFOX_VOICE_LOG_CONTENT") == "1":
        logger.info("%s: %d chars | %s", kind, len(text), text[:160].replace("\n", " "))
    else:
        logger.info("%s: %d chars", kind, len(text))


def _spoken_text(request: TTSRequest) -> str:
    options = request.options.to_options()
    if request.format == "markdown":
        return markdown_to_speech(request.text, options)
    return plain_to_speech(request.text, options)


def _force_exit_if_stuck() -> None:
    time.sleep(4)
    logger.warning("Shutdown still running after 4s; forcing process exit")
    os._exit(0)


@app.on_event("startup")
def on_startup() -> None:
    if os.environ.get("OPENFOX_VOICE_NO_WARMUP") != "1":
        _start_warmup()


@app.on_event("shutdown")
def on_shutdown() -> None:
    if os.environ.get("OPENFOX_VOICE_NO_WARMUP") != "1":
        threading.Thread(target=_force_exit_if_stuck, name="voice-exit-watchdog", daemon=True).start()
    engines.shutdown()


@app.get("/health")
def health() -> JSONResponse:
    payload: dict[str, Any] = {"ok": True, "service": "openfox-voice", "version": "1.0.0"}
    payload.update(engines.describe())
    payload["ready"] = bool(payload["stt"]["ready"] and payload["tts"]["ready"])
    return JSONResponse(payload)


@app.get("/voices")
def voices() -> dict[str, Any]:
    return {"voices": FRENCH_VOICES, "default": resolve_voice(engines.config.tts_voice), "sample_rate": SAMPLE_RATE}


@app.post("/stt")
async def speech_to_text(
    audio: UploadFile = File(...),
    language: str = Query(default="fr", max_length=16, pattern=r"^[A-Za-z-]*$"),
    vad: bool = Query(default=True),
) -> dict[str, Any]:
    data = await audio.read(MAX_STT_BYTES + 1)
    if len(data) > MAX_STT_BYTES:
        raise HTTPException(status_code=413, detail="audio payload too large")
    if not data:
        raise HTTPException(status_code=400, detail="empty audio payload")
    try:
        result = engines.transcribe(data, language=language, vad=vad)
        _log_text("stt", result.get("text", ""))
    except AudioTooLongError as error:
        raise HTTPException(status_code=413, detail=str(error)) from error
    except Exception as error:
        logger.exception("Transcription failed")
        raise HTTPException(status_code=503, detail=f"transcription failed: {error}") from error
    return result


@app.post("/tts")
def text_to_speech(request: TTSRequest) -> Response:
    spoken = _spoken_text(request)
    if not spoken:
        raise HTTPException(status_code=400, detail="nothing to speak after rendering")
    _log_text("tts", spoken)
    try:
        samples = engines.synthesize(spoken, voice=request.voice, speed=request.speed)
    except Exception as error:
        logger.exception("Synthesis failed")
        raise HTTPException(status_code=503, detail=f"synthesis failed: {error}") from error
    if samples.size == 0:
        raise HTTPException(status_code=503, detail="synthesis produced no audio")
    payload = encode_wav(samples, SAMPLE_RATE)
    return Response(
        content=payload,
        media_type="audio/wav",
        headers={
            "X-Spoken-Text": quote(spoken[:400].replace("\n", " "), safe=""),
            "X-Spoken-Chars": str(len(spoken)),
            "X-Audio-Seconds": f"{samples.size / SAMPLE_RATE:.2f}",
        },
    )


@app.post("/render")
def render(request: TTSRequest) -> dict[str, Any]:
    spoken = _spoken_text(request)
    _log_text("render", spoken)
    return {"spoken": spoken, "chars": len(spoken)}
