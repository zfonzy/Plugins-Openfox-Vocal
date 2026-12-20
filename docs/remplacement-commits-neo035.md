# Remplacement des changements des 6 commits Neo035

## Périmètre

Les six commits signés `Neo035` dans l’historique Git ont été analysés. Leur code n’a pas été
supprimé par un revert global : plusieurs fichiers avaient ensuite été modifiés par d’autres
travaux. La refonte 2.0.0 remplace leurs mécanismes fonctionnels tout en conservant les moteurs
STT/TTS et le pilotage OpenFox.

L’historique Git n’est pas réécrit : les métadonnées d’auteur des commits historiques restent
inchangées. Aucune référence visible à `Neo035` ne subsiste dans les fichiers du projet.

## Correspondance fonctionnelle

| Commit historique | Ancienne approche | Remplacement actuel |
| --- | --- | --- |
| `d1877ad` — mode conversation | Boutons Micro/Voix et bascules écrites manuellement dans `assets/voice.js` | Même principe simplifié, avec états persistants, publication `voice.state` et synchronisation des deux interfaces |
| `2d9ee16` — fin d’énoncé | Seuils adaptatifs et sensibilité calculés dans le thread principal | `SpeechDetector` dans `src/browser/conversation.ts`, avec pré-roll, hystérésis, durée minimale et tests dédiés |
| `4ad2524` — responsive | Correctifs CSS dispersés | Barre conservée dans `assets/voice.css`, avec contrôles Micro/Voix/Arrêt et sélecteur de voix |
| `be1390f` — silence et micro coupé | Micro coupé pendant l’attente, watchdog de 120 s | Priorité au micro, générations d’interaction et reprise immédiate ; le watchdog ne doit plus masquer un état `busy` bloqué |
| `19164f1` — lecture DOM | Polling DOM/API multiples et risque de doubles lectures | Récupération authentifiée par `messageId`, `ReplyBus` dédupliqué et file navigateur ordonnée |
| `9c4d41c` — mot `fox` | Filtre textuel `wakeWord`/`containsFox` | Supprimé ; commandes locales `stop`/nouvelle question et annulation d’écho audio dans le worklet |

## Améliorations apportées

- Capture et annulation d’écho déplacées dans `AudioWorklet`, hors du thread principal.
- Préchargement de trois phrases avec `SpeechQueue`, annulation par génération et rejection des événements obsolètes.
- Envoi dédupliqué par `utteranceId` et réponses dédupliquées par `messageId`.
- « Stop » coupe uniquement la voix, sans appeler `/api/sessions/:id/stop`.
- Authentification des appels de session effectuée par le navigateur avec son jeton.
- Markdown conservé jusqu’à `/render`, y compris les blocs de code lorsque `readCode` est actif.
- Langue `auto` transmise sans être remplacée par `fr`.
- Panneau compatible avec le resolver hôte et le sandbox à origine opaque.
- Synchronisation des toggles et recréation du micro/détecteur après changement de réglage.

## Preuves

- `tests/conversation.test.ts` : détection de parole et silence.
- `tests/playback.test.ts` : préchargement, annulation et remplacement.
- `tests/echo.test.ts` : écho retardé, parole superposée et fréquences différentes.
- `tests/replies.test.ts` : rafales et déduplication.
- `tests/stt.test.ts` : langues `fr`, `en` et `auto`.
- `scripts/verify-browser.mjs` : assets réellement servis, panneau opaque, soumission, rafales et synchronisation.
- `scripts/verify-plugin.mjs` : contrat RPC, Markdown, déduplication et absence d’appel de session côté serveur.

Résultat de la dernière validation : **54 tests Vitest**, **34 tests Python**, typage, builds,
vérificateur plugin et **7 scénarios Chromium** réussis.
