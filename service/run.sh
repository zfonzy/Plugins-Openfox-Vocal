#!/usr/bin/env bash
set -euo pipefail
umask 077
unset HF_TOKEN HUGGING_FACE_HUB_TOKEN
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PYTHONPATH="$ROOT/service"
export PYTHONDONTWRITEBYTECODE=1
export HF_HOME="$ROOT/.cache/huggingface"
export HUGGINGFACE_HUB_CACHE="$ROOT/.cache/huggingface/hub"
export XDG_CACHE_HOME="$ROOT/.cache"
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1
export HF_DATASETS_OFFLINE=1
export OPENFOX_VOICE_ALLOWED_ORIGINS="${OPENFOX_VOICE_ALLOWED_ORIGINS:-http://localhost:10369,http://127.0.0.1:10369}"
"$ROOT/service/.venv-voxtral/bin/python" "$ROOT/service/scripts/cache_policy.py" --root "$ROOT" --dry-run
exec "$ROOT/service/.venv-voxtral/bin/python" -m uvicorn voice_service.app:app --host 127.0.0.1 --port "${OPENFOX_VOICE_PORT:-8791}"
