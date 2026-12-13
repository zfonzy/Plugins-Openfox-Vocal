from __future__ import annotations

import logging
import os
import threading
from typing import Any
from urllib.parse import quote

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from .engines import FRENCH_VOICES, SAMPLE_RATE, EngineConfig, VoiceEngines, encode_wav
from .textprep import SpeechOptions, markdown_to_speech, plain_to_speech

logging.basicConfig(
    level=os.environ.get("OPENFOX_VOICE_LOG_LEVEL", "INFO"),
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger("openfox_voice.app")

app = FastAPI(title="OpenFox Voice Service", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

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
    text: str = Field(min_length=1)
    voice: str | None = None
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


@app.on_event("startup")
def on_startup() -> None:
    if os.environ.get("OPENFOX_VOICE_NO_WARMUP") != "1":
        _start_warmup()


@app.get("/health")
def health() -> JSONResponse:
    payload: dict[str, Any] = {"ok": True, "service": "openfox-voice", "version": "1.0.0"}
    payload.update(engines.describe())
    payload["ready"] = bool(payload["stt"]["ready"] and payload["tts"]["ready"])
    return JSONResponse(payload)


@app.get("/voices")
def voices() -> dict[str, Any]:
    return {"voices": FRENCH_VOICES, "default": engines.config.tts_voice, "sample_rate": SAMPLE_RATE}


@app.post("/stt")
async def speech_to_text(
    audio: UploadFile = File(...),
    language: str = Query(default="fr"),
    vad: bool = Query(default=True),
) -> dict[str, Any]:
    data = await audio.read()
    if not data:
        raise HTTPException(status_code=400, detail="empty audio payload")
    try:
        result = engines.transcribe(data, language=language, vad=vad)
    except Exception as error:
        logger.exception("Transcription failed")
        raise HTTPException(status_code=503, detail=f"transcription failed: {error}") from error
    return result


@app.post("/tts")
def text_to_speech(request: TTSRequest) -> Response:
    options = request.options.to_options()
    if request.format == "markdown":
        spoken = markdown_to_speech(request.text, options)
    else:
        spoken = plain_to_speech(request.text, options)
    if not spoken:
        raise HTTPException(status_code=400, detail="nothing to speak after rendering")
    logger.info("tts: %d chars | %s", len(spoken), spoken[:100].replace("\n", " "))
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
    options = request.options.to_options()
    spoken = (
        markdown_to_speech(request.text, options)
        if request.format == "markdown"
        else plain_to_speech(request.text, options)
    )
    logger.info("render: %d chars | %s", len(spoken), spoken[:120].replace("\n", " "))
    return {"spoken": spoken, "chars": len(spoken)}
