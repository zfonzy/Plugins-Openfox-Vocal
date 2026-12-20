# OpenFox Voice

Dictée vocale et lecture à voix haute **100 % locales** pour [OpenFox](https://github.com/co-l/openfox),
sur GPU (faster-whisper `large-v3-turbo` + Kokoro-82M).

Le principe reprend celui de Cursor : deux usages distincts, un bouton dans la zone de saisie.

| Usage | Ce que ça fait |
| --- | --- |
| **Dictée** | bouton micro (ou `Ctrl+Shift+Espace`) : la parole devient du texte, inséré dans le champ de saisie ou envoyé directement |
| **Lecture** | la réponse complète est **écrite dans le chat** (Markdown intact) **et lue à voix haute en entier** par la voix française ; un mode « résumé parlé » reste disponible |
| **Veille vocale** (priorité) | le micro reste ouvert : dès que vous parlez, la phrase est capturée, transcrite, envoyée, la réponse est lue, puis la veille reprend — sans clic |
| **Pilotage** | trois interrupteurs persistants (dictée / veille / synthèse), mutuellement exclusifs à l'usage, panneau de contrôle avec état du moteur, démarrage/arrêt du service et tests |

## Architecture

```
Navigateur (UI OpenFox, 127.0.0.1:10369)
  └── iframe « voice bar » (assets/voice.html)
        ├── micro → WAV 16 kHz → POST /stt
        ├── réponse assistant → POST /tts → lecture audio
        └── RPC plugin (statut, réglages, progression)

Service Python local (127.0.0.1:8791, systemd --user)
  ├── faster-whisper large-v3-turbo, fp16 CUDA + VAD Silero
  └── Kokoro-82M (voix fr `ff_siwis`), 24 kHz
```

Le plugin (`src/`) ne fait que de l'orchestration : réglages, statut du moteur, annonces de
progression (hooks OpenFox) et injection de l'instruction « résumé parlé » dans le prompt système.

## Prérequis

- GPU NVIDIA compatible CUDA 12/13 (testé sur RTX 4060 Ti 16 Go), pilote ≥ 525
- `uv` (https://docs.astral.sh/uv/), Python 3.12 récupéré automatiquement
- `espeak-ng` (G2P français de Kokoro) : `sudo apt-get install -y espeak-ng`
- `ffmpeg` (facultatif, pour transcrire des formats non WAV)

## Installation

### 1. Service vocal (une fois)

```bash
git clone https://github.com/zfonzy/Plugins-Openfox-Vocal.git
cd Plugins-Openfox-Vocal/service
./install.sh
```

Le script crée le venv Python 3.12, installe les dépendances CUDA, écrit l'unité
`systemd --user` `openfox-voice.service`, la démarre et vérifie `/health`.

```bash
systemctl --user status openfox-voice
curl -s http://127.0.0.1:8791/health | jq
```

Premier démarrage : ~30 s (téléchargement et chargement des modèles), puis ~3 Go de VRAM.

### 2. Plugin OpenFox

Depuis l'interface OpenFox : **Plugins → Installer depuis GitHub** avec
`https://github.com/zfonzy/Plugins-Openfox-Vocal`, ou en ligne de commande :

```bash
curl -X POST http://127.0.0.1:10369/api/plugins/install \
  -H 'content-type: application/json' \
  -d '{"githubUrl":"https://github.com/zfonzy/Plugins-Openfox-Vocal"}'
```

La barre vocale apparaît au-dessus du champ de saisie, dans une session ouverte.

## Utilisation

- **Dicter** : clic sur le micro ou `Ctrl+Shift+Espace`. La VAD coupe automatiquement après
  ~0,9 s de silence (réglable), ou un second appui arrête la capture. Pendant la prise de
  parole, la barre affiche une **forme d'onde en direct**, un **chronomètre** et le voyant
  rouge d'enregistrement (`docs/enregistrement-vocal.png`).
- **Micro** : bouton micro → écoute continue (mode conversation unique). La barre
  affiche « Veille · parlez quand vous voulez » ; dès qu'une parole est détectée (seuil calibré
  sur le bruit de fond, pré-roll de 340 ms pour ne pas couper la première syllabe), elle passe à
  « Je vous écoute… », puis envoie la transcription et lit la réponse. **La capture et la lecture ne
  se superposent jamais** : le processeur audio est déconnecté de la source pendant la synthèse
  (micro réellement muet, pas seulement ignoré), puis reconnecté à la fin de la lecture. Le bouton
  micro suspend/reprend la veille, la pastille `Veille` l'active ou la coupe.
- **Piloter** : le bouton micro coupe/active l'écoute, le bouton haut-parleur coupe/active la voix
  (état partagé, conservé entre sessions et redémarrages). Le panneau
  **Pilotage vocal** (icône curseurs dans l'en-tête de session) reprend les interrupteurs,
  l'état du moteur (GPU, modèle, voix), les boutons **Démarrer / Redémarrer / Arrêter** du
  service `systemd`, les réglages rapides et deux tests (voix, dictée).
- **Relire** : bouton haut-parleur → lit la dernière réponse de la session.
- **Aperçu** : le texte exact qui sera lu est mémorisé et affiché dans **Pilotage vocal →
  Dernière lecture** (avec bouton « Relire ce texte »), et le texte complet est aussi disponible
  en infobulle sur le statut de la barre.
- **Arrêter** : bouton carré → coupe la dictée et la lecture en cours.
- **Progression** : pendant un tour avec outils, de courtes phrases sont annoncées
  (« je modifie index.ts »), et à la fin du tour la voix indique **ce qui a été fait**
  (« Terminé : j'ai modifié index.ts, lancé une commande ») avant de lire la réponse entière.

### Réglages (Plugins → OpenFox Voice)

| Réglage | Défaut | Rôle |
| --- | --- | --- |
| `serviceUrl` | `http://127.0.0.1:8791` | adresse du service Python |
| `language` | `fr` | langue de dictée (`fr`, `en`, `auto`) |
| `voice` | `ff_siwis` | voix Kokoro |
| `speed` | `1` | vitesse de lecture |
| `autoSend` | `true` | validation automatique : la dictée est envoyée dès la fin de la parole (`false` = insérée dans le champ pour relecture) |
| `readReplies` | `true` | lire les réponses |
| `readMode` | `full` | `full` = la réponse écrite est lue **en entier** (code annoncé) ; `summary` = réponse courte. Basculable d'un clic avec la pastille `Complet` / `Court` de la barre |
| `readCode` | `false` | lire les blocs de code (mode intégral) |
| `progressNotes` | `true` | annonces de progression |
| `hotkey` | `ctrl+shift+space` | raccourci de dictée |
| `silenceMs` | `900` | silence avant arrêt automatique |
| `maxSeconds` | `60` | durée maximale d'un enregistrement |

Les interrupteurs **Dictée** / **Lecture** ne sont pas des réglages du schéma : ils sont stockés
côté plugin (`voice.setToggle`) et exposés par `voice.state`, afin d'être partagés par tous les
onglets et persistants. La synthèse coupée supprime aussi les annonces de progression et
l'instruction de résumé parlé ; la dictée coupée désactive le micro et le raccourci.

## API du service

| Route | Description |
| --- | --- |
| `GET /health` | état : `cuda`, GPU, modèle STT, voix TTS, `ready` |
| `GET /voices` | voix disponibles |
| `POST /stt` | multipart `audio` + `?language=fr` → `{text, latency_ms, rtf}` |
| `POST /tts` | `{text, voice, speed, format: "markdown"\|"plain", options}` → WAV 24 kHz |
| `POST /render` | aperçu du texte parlé (sans synthèse) |

RPC du plugin : `voice.state`, `voice.setToggle`, `voice.service`, `voice.status`,
`voice.settings`, `voice.progress`, `voice.preview`, `voice.frame`.

Le rendu Markdown → parole conserve tout le contenu : titres, listes (connecteurs
« premièrement… »), citations, tableaux (annonce des colonnes), liens (annoncés sans URL),
code (annoncé, lu ou non), emoji filtrés. Kokoro n'acceptant pas de SSML, la prosodie est
pilotée par la ponctuation, les pauses et la vitesse.

## Vie privée

Aucune requête sortante : audio, texte et modèles restent en local (`127.0.0.1`).
Le service n'écoute que sur l'interface locale.

## Performances mesurées (RTX 4060 Ti 16 Go)

| Étape | Mesure |
| --- | --- |
| Synthèse (5 s d'audio) | 0,07 s — RTF ≈ 0,015 |
| Transcription (4,3 s d'audio) | 250–430 ms — RTF ≈ 0,07 |
| VRAM du service | ≈ 2,3 Go |
| Chargement des modèles | ~1 s après le premier téléchargement |

## Tests

```bash
# service
cd service && .venv/bin/python -m pytest -q

# plugin
npm run typecheck && npm test && npm run build && node scripts/verify-plugin.mjs

# chaîne complète sur GPU (synthèse → transcription)
cd service && PYTHONPATH=. .venv/bin/python scripts/smoke_test.py
```

## Dépannage

| Symptôme | Cause probable |
| --- | --- |
| Barre vocale absente | aucune session ouverte, ou plugin non chargé (`/api/plugins/diagnostics`) |
| « Service vocal hors ligne » | `systemctl --user start openfox-voice`, vérifier `curl 127.0.0.1:8791/health` |
| Micro refusé | autorisation micro du navigateur pour `127.0.0.1:10369` |
| Erreur cuDNN/cuBLAS au démarrage | `VIRTUAL_ENV=service/.venv uv pip install -r` relancé, ou `LD_LIBRARY_PATH` vers les wheels `nvidia-*` |
| Voix française absente | `espeak-ng` manquant |
| UI servie sous un sous-chemin | ajuster `assetBase` dans les réglages du plugin |
| Boutons Démarrer/Arrêter sans effet | le service doit être local (`127.0.0.1`) et l'unité `openfox-voice.service` installée |

## Déploiement sur cette machine

Le plugin chargé par OpenFox est `~/.config/openfox/plugins/openfox-voice`. Ce dépôt, au commit `9c4d41c`, est identique à ce dossier (hors `node_modules`). Le service systemd `openfox-voice.service` est actif : faster-whisper `large-v3-turbo` et Kokoro `ff_siwis` sur la RTX 4060 Ti, `http://127.0.0.1:8791`. Son code tourne depuis `/home/user-nitro/Projet_FreeCad_FLSUN_/service` ; les sources sont les mêmes que `service/` ici. Le dossier de modèles et le `.venv` (plusieurs Go) ne sont pas dans ce projet.

`config/voice.example.json` reprend les réglages par défaut du plugin. `config/voice.json` reprend ces réglages plus l’état lu sur `/health` au moment de la copie.

## Structure

```
├── src/                    # plugin TypeScript (registre OpenFox)
├── assets/                 # iframe de la barre vocale (HTML/CSS/JS autonome)
├── config/                 # réglages d’exemple et état déployé
├── tests/                  # vitest
├── scripts/verify-plugin.mjs
└── service/                # moteur Python
    ├── voice_service/      # FastAPI : app, engines, rendu Markdown → parole
    ├── tests/              # pytest
    ├── scripts/smoke_test.py
    ├── systemd/
    └── install.sh
```

## Auteur

Réalisé par **Neo035**.

## Licence

MIT.
