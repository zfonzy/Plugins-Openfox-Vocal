from __future__ import annotations

import sys
import time

from voice_service.engines import VoiceEngines, encode_wav

TEXT = "Bonjour, ceci est un test de la synthèse vocale locale sur OpenFox."


def main() -> int:
    engines = VoiceEngines()
    engines.warmup()
    info = engines.describe()
    print(f"cuda={info['cuda']} gpu={info['gpu']}")
    print(f"stt={info['stt']} tts={info['tts']}")
    if not info["stt"]["ready"] or not info["tts"]["ready"]:
        print(f"engines not ready: {info['last_error']}")
        return 1

    started = time.perf_counter()
    audio = engines.synthesize(TEXT)
    synthesis = time.perf_counter() - started
    seconds = audio.size / 24000
    print(f"tts: {seconds:.2f}s audio en {synthesis:.2f}s (rtf {synthesis / seconds:.3f})")

    payload = encode_wav(audio)
    result = engines.transcribe(payload, language="fr")
    print(f"stt: '{result['text']}' en {result['latency_ms']} ms (rtf {result['rtf']})")

    normalized = result["text"].lower().replace(",", "").replace(".", "")
    expected = TEXT.lower().replace(",", "").replace(".", "")
    overlap = len(set(expected.split()) & set(normalized.split())) / max(1, len(set(expected.split())))
    print(f"recouvrement lexical: {overlap:.2f}")
    return 0 if overlap >= 0.7 else 2


if __name__ == "__main__":
    sys.exit(main())
