# Optimisation de la charge audio et réseau

## Problème

La première refonte conservait une recherche exhaustive du retard d’écho à chaque trame,
plusieurs polls rapprochés et des états de lecture redondants. Cela augmentait le CPU et le
risque de transitions incohérentes lors d’interruptions rapides.

## Simplifications appliquées

- Recherche d’écho à 8 kHz avec pas grossier, affinage local et dernier retard valide conservé.
- Une seule allocation de résidu par trame au lieu d’une allocation par candidat.
- Benchmark reproductible avec `npm run benchmark:audio` et test anti-dérive sur 50 trames.
- Visualiseur TTS limité à 10 images/s au lieu de 60.
- Fin de lecture signalée par `AudioBufferSourceNode.onended`, sans polling d’abort toutes les 50 ms.
- Attente de fin de file pilotée par l’événement `idle`, sans minuteur de 50 ms.
- Polls réduits : réponses 1,5 s, état 8 s, heartbeat 15 s ; panneau 10/15 s.
- Test de dictée basé sur `MediaRecorder`, sans `ScriptProcessorNode` ni copie JavaScript par buffer.
- Ré-échantillonnage et encodage WAV mutualisés dans `src/browser/audio.ts`.
- Reset d’interaction mutualisé dans `assets/voice.js` ; `captureRequested` recalculé avant chaque décision de capture.
- Champs de lecture inutilisés et ancienne implémentation barge/progress supprimés.

## Mesures

Benchmark local sur le signal de test, 50 trames :

- avant optimisation de la recherche : environ **5,39 ms/trame** ;
- après pas grossier + affinage : environ **0,38 ms/trame** ;
- après conservation du retard estimé : environ **0,10 ms/trame**, résidu nul sur le signal de test.

Ces mesures sont indicatives et dépendent du CPU. Le benchmark échoue si le coût dépasse 20 ms/trame
ou si le résidu dépasse 8 % du signal d’entrée.

## Validation

- 57 tests Vitest ;
- 34 tests Python ;
- typage et builds ;
- `node scripts/verify-plugin.mjs` ;
- 7 scénarios Chromium avec `npm run test:browser` ;
- `npm run benchmark:audio`.

La validation acoustique avec le micro et les haut-parleurs réels reste nécessaire : les tests
automatisés ne mesurent pas la réverbération de la pièce.
