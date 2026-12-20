#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${OPENFOX_VOICE_PORT:-8791}"
HOST="${OPENFOX_VOICE_HOST:-127.0.0.1}"
case "$HOST" in
  127.0.0.1|localhost|::1) ;;
  *)
    echo "OPENFOX_VOICE_HOST doit rester en boucle locale (127.0.0.1, localhost ou ::1)." >&2
    exit 1
    ;;
esac
case "$PORT" in
  ''|*[!0-9]*)
    echo "OPENFOX_VOICE_PORT doit être un nombre entre 1 et 65535." >&2
    exit 1
    ;;
esac
if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
  echo "OPENFOX_VOICE_PORT doit être un nombre entre 1 et 65535." >&2
  exit 1
fi
VENV="$HERE/.venv"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT_FILE="$UNIT_DIR/openfox-voice.service"

if ! command -v uv >/dev/null 2>&1; then
  echo "uv est requis (https://docs.astral.sh/uv/). Installez-le puis relancez." >&2
  exit 1
fi

if ! command -v espeak-ng >/dev/null 2>&1; then
  echo "espeak-ng est requis pour le G2P français de Canora." >&2
  echo "  sudo apt-get install -y espeak-ng" >&2
  exit 1
fi

echo "==> Création de l'environnement Python 3.12"
if [ ! -x "$VENV/bin/python" ]; then
  uv venv --python 3.12 "$VENV"
fi
"$VENV/bin/python" -m ensurepip >/dev/null 2>&1 || true

echo "==> Installation des dépendances (GPU CUDA)"
VIRTUAL_ENV="$VENV" uv pip install -e "$HERE"

echo "==> Unité systemd utilisateur"
mkdir -p "$UNIT_DIR"
cat > "$UNIT_FILE" <<EOF
[Unit]
Description=OpenFox Voice Service (STT/TTS local GPU)
After=graphical-session.target
Wants=graphical-session.target

[Service]
Type=simple
WorkingDirectory=$HERE
Environment=OPENFOX_VOICE_HOST=$HOST
Environment=OPENFOX_VOICE_PORT=$PORT
Environment=PYTHONUNBUFFERED=1
ExecStart=$VENV/bin/python -m uvicorn voice_service.app:app --host $HOST --port $PORT
Restart=on-failure
RestartSec=3
TimeoutStopSec=15

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now openfox-voice.service

echo "==> Vérification"
for _ in $(seq 1 60); do
  if curl -sf "http://$HOST:$PORT/health" >/dev/null 2>&1; then
    curl -s "http://$HOST:$PORT/health"
    echo
    echo "Service prêt sur http://$HOST:$PORT"
    exit 0
  fi
  sleep 2
done

echo "Le service n'a pas répondu. Consultez : journalctl --user -u openfox-voice -n 80" >&2
exit 1
