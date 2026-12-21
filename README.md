# OpenFox Voice

Dictée vocale et lecture à voix haute **100 % locales** pour [OpenFox](https://github.com/co-l/openfox).

La reconnaissance utilise **NVIDIA Parakeet TDT 0.6B v3** et la synthèse propose **Piper Siwis**,
**Pocket TTS Estelle** ou **Canora Louis**. Le service écoute uniquement sur `127.0.0.1:8791`.

## Conversation

- **Micro prioritaire** : pendant la lecture, une parole confirmée interrompt immédiatement la synthèse.
- **Stop vocal** : « stop », « arrête » ou « tais-toi » coupe uniquement la voix. La tâche OpenFox continue.
- **Nouvelle question** : l'ancienne lecture et ses buffers sont annulés, puis la question est envoyée une seule fois.
- **Réponse intégrale** : chaque message assistant terminé est préparé avec `/render` et lu une seule fois.
- **Lecture continue** : jusqu'à trois phrases sont synthétisées à l'avance pour éviter les trous entre phrases.
- **Pilotage** : micro, voix, arrêt/relaunch du plugin, choix du microphone et de la voix dans le panneau de contrôle.

## Architecture

```
Navigateur OpenFox (127.0.0.1:10369)
  └── iframe assets/voice.html
        ├── AudioWorklet : capture, mesure RMS et annulation d'écho TTS
        ├── détecteur de parole avec pré-roll et fin sur silence
        ├── file SpeechQueue : préparation anticipée et annulation par génération
        └── RPC plugin : envoi unique, réponses uniques, réglages et état

Service Python local (127.0.0.1:8791, systemd --user)
  ├── Parakeet TDT 0.6B v3 pour /stt
  ├── Piper / Pocket TTS / Canora pour /tts
  └── rendu Markdown → parole pour /render
```

L'annulation d'écho s'exécute dans le thread audio du `AudioWorklet`, pas dans le thread principal.
L'annulation d'écho native du navigateur reste activée. Sur haut-parleurs, la qualité dépend du
micro, du navigateur et de l'acoustique de la pièce ; un casque reste le mode le plus fiable.

Le diagnostic mesuré de l’ancien chemin — calcul synchrone `cancelTtsEcho`/`refineEcho`,
TTS séquentiel, reprises par offset et sources multiples de lecture — est consigné dans
[`docs/diagnostic-ancien-chemin.md`](docs/diagnostic-ancien-chemin.md). Les réductions de CPU,
d’allocations et de polls sont documentées dans
[`docs/optimisation-charge.md`](docs/optimisation-charge.md) et mesurables avec
`npm run benchmark:audio`.

## Prérequis

- GPU NVIDIA compatible CUDA pour Parakeet (testé sur RTX 4060 Ti 16 Go)
- `uv` (https://docs.astral.sh/uv/) et Python compatible avec `service/pyproject.toml`
- `ffmpeg` facultatif pour les formats audio non WAV
- Navigateur avec `AudioWorklet` et accès au microphone

## Installation

### 1. Service vocal

```bash
cd service
./install.sh
systemctl --user status openfox-voice
curl -s http://127.0.0.1:8791/health | jq
```

Le premier démarrage télécharge et charge les modèles. Les voix et périphériques réellement
utilisés sont indiqués par `/health` et `/voices`.

### 2. Plugin OpenFox

Depuis **Plugins → Installer depuis GitHub** avec
`https://github.com/zfonzy/Plugins-Openfox-Vocal`, ou :

```bash
curl -X POST http://127.0.0.1:10369/api/plugins/install \
  -H 'content-type: application/json' \
  -d '{"githubUrl":"https://github.com/zfonzy/Plugins-Openfox-Vocal"}'
```

Après une mise à jour des sources, recharge le plugin OpenFox pour enregistrer les nouveaux assets
`runtime.js` et `voice-worklet.js` et charger le nouveau point d'entrée.

## Utilisation

- **Parler** : la phrase est capturée avec un pré-roll de 300 ms, transcrite puis envoyée.
- **Interrompre** : parle pendant la réponse ; la voix s'arrête dès la confirmation de ta parole.
- **Stop** : dis « stop » pour couper seulement la lecture et réécouter immédiatement.
- **Micro** : active ou coupe la reconnaissance et le raccourci `Ctrl+Shift+Espace`.
- **Voix** : active ou coupe la synthèse sans annuler la tâche OpenFox.
- **Arrêt/Relancer** : arrête ou redémarre le plugin et le service local.
- **Dernière lecture** : le panneau affiche le texte préparé et permet de le relire.

## Réglages

| Réglage | Défaut | Rôle |
| --- | --- | --- |
| `serviceUrl` | `http://127.0.0.1:8791` | adresse du service Python |
| `assetBase` | `/api/plugins/openfox-voice/assets` | préfixe HTTP des assets du plugin |
| `language` | `fr` | langue de dictée (`fr`, `en`, `auto`) |
| `voice` | `piper-siwis` | voix de synthèse |
| `speed` | `1` | vitesse de lecture |
| `readReplies` | `true` | lire les réponses assistant terminées |
| `readCode` | `false` | lire le contenu des blocs de code au lieu de les annoncer |
| `hotkey` | `ctrl+shift+space` | raccourci du micro |
| `inputDevice` | vide | microphone par défaut ou identifiant choisi |
| `sensitivity` | `1` | seuil de détection vocale |
| `silenceMs` | `700` | silence avant fin de l'utterance |
| `maxSeconds` | `30` | durée maximale d'une utterance |

Les interrupteurs micro/voix/plugin sont persistants via `voice.setToggle` et exposés par `voice.state`.

## API du service

| Route | Description |
| --- | --- |
| `GET /health` | état CUDA, GPU, modèles STT/TTS et `ready` |
| `GET /voices` | voix disponibles et voix par défaut |
| `POST /stt` | audio multipart + `?language=fr`, `en` ou vide (`auto`) → texte et latences |
| `POST /tts` | `{text, voice, speed, format, options}` → WAV 24 kHz |
| `POST /render` | texte Markdown converti en texte parlé, sans synthèse |

RPC principaux : `voice.state`, `voice.setToggle`, `voice.settingsChanged`, `voice.submit`, `voice.replies`,
`voice.stageReply`, `voice.prepareSpeech`, `voice.stop`, `voice.resumeReplies`, `voice.recordSpoken`,
`voice.lastSpoken`, `voice.service`, `voice.status`, `voice.frame`.

`voice.submit` exige un `utteranceId` unique et valide la déduplication côté plugin ; l’envoi HTTP est
effectué par le navigateur avec son jeton de session. `voice.stageReply` n’accepte que les messages
assistant terminés récupérés par le navigateur. `voice.stop` n’appelle jamais `/api/sessions/:id/stop` :
il supprime seulement les réponses vocales en attente. `voice.resumeReplies` réautorise les réponses
après une nouvelle question.

## Vie privée

Audio, texte et modèles restent locaux. Le service n'écoute que sur `127.0.0.1`.

## Tests

```bash
npm run typecheck
npm test
npm run build
node scripts/verify-plugin.mjs
npm run test:browser

cd service
.venv/bin/python -m pytest -q
```

`test:browser` exécute les assets réellement servis sous Firefox : lecture audio, références de
réponses, panneau en origine opaque, rafale et synchronisation des réglages. Installer le build de
test avec `npx playwright install firefox` ; `PLAYWRIGHT_FIREFOX_EXECUTABLE` permet de le remplacer.
Votre profil Firefox personnel n’est ni utilisé ni modifié.

Les tests couvrent le détecteur de parole, l'annulation d'écho à plusieurs fréquences, le préchargement,
les événements obsolètes, les rafales de réponses, la déduplication des envois, le Markdown transmis à
`/render`, le panneau en sandbox opaque et la synchronisation des réglages. Une validation acoustique
réelle avec ton micro et tes haut-parleurs reste nécessaire.

## Dépannage

| Symptôme | Cause probable |
| --- | --- |
| Barre absente | session non ouverte ou plugin à recharger après mise à jour |
| `runtime.js` ou `voice-worklet.js` en 404 | ancien plugin encore chargé en mémoire ; le recharger |
| Service hors ligne | `systemctl --user start openfox-voice`, puis vérifier `/health` |
| Micro refusé | autorisation du navigateur pour OpenFox |
| `AudioWorklet` indisponible | navigateur non compatible ou contexte non sécurisé |
| Écho encore capté | essayer un casque, un autre micro ou réduire le volume des haut-parleurs |
| Actions service sans effet | service non local ou unité `openfox-voice.service` absente |

## Structure

```
├── src/                    # plugin TypeScript et logique métier
│   └── browser/            # détecteur, file de lecture, écho et AudioWorklet
├── assets/                 # barre vocale et assets navigateur compilés
├── config/                 # configuration d'exemple
├── tests/                  # tests Vitest
├── scripts/verify-plugin.mjs
└── service/                # moteur Python FastAPI
```

## Licence

MIT.
