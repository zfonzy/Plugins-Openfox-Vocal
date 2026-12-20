# Diagnostic de l’ancien chemin audio

## Périmètre

Ce document consigne le diagnostic de l’implémentation qui précède la refonte 2.0.0.
Il s’appuie sur la sauvegarde de l’ancien `assets/voice.js`, sur la mesure locale de son
algorithme d’annulation d’écho et sur les scénarios Chromium du nouveau chemin.

Il ne prétend pas identifier avec certitude la cause de chaque coupure entendue sur le
matériel réel : aucune capture audio ni trace temporelle de la session utilisateur n’était
disponible. Les causes ci-dessous sont donc classées en mesures reproductibles et en
mécanismes de risque présents dans le code.

## 1. Mesure reproductible : annulation d’écho synchrone coûteuse

L’ancien `assets/voice.js` contenait :

- `createScriptProcessor(2048, 1, 1)` pour la capture ;
- `cancelTtsEcho(mic, tts, sampleRate)` appelé pendant le traitement des trames ;
- `refineEcho(...)` avec une seconde boucle adaptative ;
- une recherche de retard maximal de `0,45 s` ;
- une allocation de `Float32Array` pour chaque retard candidat.

Une mesure Node de la boucle de recherche, avec une trame de 2 048 échantillons, a donné :

| Fréquence | Retards examinés | Temps mesuré | Période de la trame | Charge indicative |
| --- | ---: | ---: | ---: | ---: |
| 48 000 Hz | 5 401 | 38,5 ms | 42,7 ms | environ 90 % d’un cœur |
| 16 000 Hz | 1 801 | 9,9 ms | 128,0 ms | environ 8 % d’un cœur |

Ces chiffres mesurent uniquement la recherche de retard, avant `refineEcho`, le reste de
l’interface et le travail du navigateur. À 48 kHz, le calcul pouvait donc approcher le budget
temps réel d’une trame et concurrencer le thread principal utilisé aussi pour la lecture,
le décodage et l’interface.

Conséquence retenue : cette charge est un mécanisme plausible de saccades ou de coupures,
et non une preuve que toutes les coupures observées avaient cette unique cause.

## 2. Mécanisme de risque : synthèse séquentielle entre les phrases

L’ancienne fonction `drainQueue()` effectuait, pour chaque phrase, dans l’ordre :

1. requête `POST /tts` ;
2. réception du blob ;
3. `decodeAudioData` ;
4. création et démarrage du `AudioBufferSourceNode` ;
5. attente de la fin, puis passage à la phrase suivante.

La phrase suivante n’était donc pas préparée pendant la lecture de la phrase courante.
Tout latency TTS, réseau local, décodage ou ordonnancement pouvait produire un silence entre
deux phrases. Les erreurs HTTP ou de décodage pouvaient en outre faire passer directement à
la phrase suivante et donner l’impression d’un texte incomplet.

## 3. Mécanismes de risque : interruptions et reprise

L’ancien chemin combinait :

- `playbackPaused`, `playbackCut`, `playbackOffset` et `playbackToken` ;
- `pauseSpeechForBarge()` et `resumeAfterBarge()` ;
- une reprise de la phrase à partir d’un offset ;
- `stopWaveform()` qui ouvrait une fenêtre `echoTailUntil` de 450 ms ;
- plusieurs filtres textuels anti-écho et anti-doublon.

Ces mécanismes pouvaient transformer un faux positif audio en pause, puis en reprise ou en
saut de phrase. La comparaison de texte ne garantissait pas, à elle seule, que le signal
capté était la voix de l’utilisateur plutôt que la synthèse.

## 4. Mécanisme de risque : sources multiples de lecture

L’ancien code comportait plusieurs chemins de détection des réponses : polling de session,
file `voice.replies`, lecture du DOM et préparation côté plugin. La sélection `speechForReply`
pouvait aussi limiter le texte aux dernières lignes selon `replyTailLines`.

Sans identifiant de message et génération de lecture communs à tous ces chemins, une réponse
pouvait être déclenchée plusieurs fois ou être lue sous une forme différente de celle affichée.

## 5. Remplacement implémenté

| Ancien mécanisme | Nouveau mécanisme | Preuve dans le projet |
| --- | --- | --- |
| `ScriptProcessorNode` et calculs sur le thread principal | `AudioWorkletNode` et `EchoCanceller` dans `src/browser/voice-worklet.ts` | `tests/echo.test.ts`, chargement Chromium |
| Recherche de retard jusqu’à 450 ms à chaque trame | analyse à 8 kHz et résidu mesuré dans le worklet | 5 tests echo, dont 16/48 kHz |
| TTS séquentiel phrase par phrase | `SpeechQueue` avec `lookahead = 3` et générations | `tests/playback.test.ts` |
| Pause/reprise par offsets et filtres texte | annulation par génération, événements `stale` et `cancel` | tests playback et traces Chromium |
| Plusieurs déclencheurs de réponse | `ReplyBus` dédupliqué par `messageId` | `tests/replies.test.ts`, `scripts/verify-plugin.mjs` |
| Doublons possibles à l’envoi | `SubmissionGuard` par `utteranceId` | tests replies et vérificateur serveur |
| `stop` ambigu | `voice.stop` avec `taskCancelled: false`, sans appel `/stop` | `src/index.ts`, vérificateur plugin |

## 6. Traces du nouveau chemin

`window.__openfoxVoice()` expose l’état courant et les derniers événements. Les traces
`playback:*` permettent de distinguer :

- `prepare-start` / `prepare-ready` : synthèse anticipée ;
- `play-start` / `play-ended` : lecture effective ;
- `cancel` : interruption demandée ;
- `stale` : résultat obsolète rejeté ;
- `gap` : délai mesuré entre deux phrases ;
- `idle` : file terminée.

Le scénario Chromium de validation a observé trois `prepare-start`, trois `prepare-ready`
avant la première lecture, trois transitions `play-ended → play-start`, un seul `speak`,
un seul `speak-end`, puis `idle` et le statut `Prêt`, sans erreur JavaScript.

## 7. Limite de validation

Les tests automatisés et le micro factice Chromium valident la logique et le chargement du
`AudioWorklet`. Ils ne mesurent pas l’écho acoustique réel des haut-parleurs. La validation
finale doit donc être faite avec le microphone et la sortie audio réels, notamment pour :

- 60 secondes de synthèse sans parole utilisateur ;
- interruption par « stop » ;
- interruption par une nouvelle question ;
- absence de double envoi et de double lecture.
