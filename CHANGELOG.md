# Changelog

## 1.0.0

### Ajouté

- Plugin OpenFox `openfox-voice` : barre vocale dans la zone de saisie, raccourci clavier,
  réglages, onglet de configuration et actions RPC.
- Service Python local `openfox-voice-service` : `/health`, `/voices`, `/stt`, `/tts`, `/render`,
  démarrage automatique par `systemd --user`.
- Dictée : faster-whisper `large-v3-turbo` fp16 CUDA, VAD Silero, arrêt automatique sur silence,
  encodage WAV 16 kHz côté navigateur, insertion dans le champ de saisie ou envoi direct.
- Lecture : Kokoro-82M (voix française `ff_siwis`) sur GPU, lecture phrase par phrase,
  interruption immédiate.
- Mode « résumé parlé » : le modèle termine sa réponse par un commentaire HTML invisible
  `<!-- say: ... -->`, lu à voix haute ; le Markdown affiché reste intact.
- Annonces de progression pendant les tours d'outils (`tool.completed`, `turn.completed`).
- Rendu Markdown → parole : titres, listes avec connecteurs, citations, tableaux, liens,
  blocs de code annoncés (lecture optionnelle), emoji filtrés.
- Tests : 23 tests pytest (rendu, API) et 25 tests vitest (résumé parlé, progression,
  réglages, URLs), plus un harnais de vérification du registre de plugin.
