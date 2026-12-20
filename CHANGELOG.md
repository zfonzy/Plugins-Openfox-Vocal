# Changelog

## 2.0.0

### Refonte de la conversation

- Micro prioritaire avec capture `AudioWorklet` et annulation d'écho hors du thread principal.
- « Stop » coupe uniquement la synthèse, sans annuler la tâche OpenFox.
- File de lecture avec trois phrases préchargées et rejection des événements obsolètes.
- Réponses intégrales via `/render`, dédupliquées par `messageId`.
- Envois dédupliqués par `utteranceId` et suppression des anciens filtres `fox` et anti-écho textuels.
- Moteurs documentés : Parakeet pour la reconnaissance, Piper/Pocket TTS/Canora pour la synthèse.
- Diagnostic de l’ancien chemin consigné dans `docs/diagnostic-ancien-chemin.md` : mesure CPU de
  `cancelTtsEcho`/`refineEcho`, TTS séquentiel, risques de reprise et remplacements validés.

## 1.11.0

### Corrigé (critique)

- **Aucune réponse n'était lue** : l'API de session renvoie `messages: []`, donc la détection des
  réponses échouait toujours. La barre lit maintenant le dernier message assistant **directement
  dans le DOM** de la page (texte rendu, blocs de code retirés), ce qui est indépendant de l'API.
- **Fin de phrase trop stricte** : seuils assouplis (voix `×1,25`, silence `×1,05`, plancher 0,005),
  apprentissage du bruit ambiant limité à 0,02, énoncés courts acceptés dès 3 trames.
- La lecture ne bloque plus quand le micro entend du bruit : l'énoncé en cours est clôturé puis la
  réponse est lue.

## 1.10.0

### Ajouté

- **Fin d'énoncé automatique plus fiable** : seuil de voix et seuil de silence distincts
  (hystérésis), adaptation du bruit de fond à la hausse, arrêt garanti après deux fois le silence
  configuré, et rejet des énoncés trop courts.
- **Sensibilité du micro** (réglage + panneau) : à augmenter si le bruit ambiant ou une télé
  déclenche l'écoute.

## 1.9.0

### Modifié

- **Un seul mode : la conversation.** Les notions « dictée », « lecture » et « veille » disparaissent
  de l'interface : deux boutons seulement — **micro** (écoute continue) et **voix** (lecture).
- La conversation continue est toujours active (plus d'interrupteur dédié).
- Textes de statut neutres : « Parlez quand vous voulez », « Je vous écoute… », « Envoyé · réponse
  en cours », « Voix… ».

## 1.8.0

### Ajouté

- **Aperçu de la lecture** : le texte exact prononcé est enregistré (`voice.recordSpoken` /
  `voice.lastSpoken`) et affiché dans le panneau de pilotage, avec bouton de relecture.
- Infobulle du statut contenant le texte lu.

## 1.7.0

### Corrigé (critique)

- **Lecture coupée après la première phrase** : l'en-tête `X-Spoken-Text` contenait l'apostrophe
  typographique française `’`, non encodable en latin-1, ce qui faisait échouer chaque réponse
  `/tts` en `UnicodeEncodeError` (HTTP 500). L'en-tête est désormais encodé en pourcent.
- Le lecteur ne s'arrête plus sur une phrase en échec : elle est sautée, la suite continue.
- Lecture des réponses en cours de streaming : attente de stabilité avant de lire, puis relecture
  du complément si le texte continue d'arriver.

## 1.6.0

### Ajouté

- Pastille `Complet` / `Court` dans la barre : bascule entre lecture intégrale (défaut) et réponse
  courte, réglage conservé côté plugin.
- Le commentaire invisible `<!-- say: … -->` n'est plus jamais prononcé en lecture intégrale.

### Modifié

- Libellés du réglage de lecture : « Réponse complète (par défaut) » / « Réponse courte (résumé) ».

## 1.5.0

### Modifié

- Fin de tour annoncée avec le **détail des actions réalisées** (« Terminé : j'ai modifié
  index.ts, lancé une commande ») au lieu d'un simple « terminé ».
- Lecture de la réponse entière confirmée dans la barre (« Lecture… 4 phrases »).

## 1.4.0

### Ajouté

- Interrupteurs explicites **Veille** et **Synthèse** (plus `Dictée`), chacun activable/désactivable
  dans la barre et dans le panneau de pilotage.
- **Exclusion mutuelle stricte** : pendant la synthèse, la source audio est déconnectée du
  processeur (micro réellement muet), puis reconnectée à la fin ; la synthèse ne démarre jamais
  pendant une prise de parole. Vérifié : 0 conflit sur 40 échantillons.
- Sélecteur de **microphone** dans le panneau de pilotage (identifiant d'appareil conservé).
- Indicateur `niveau/seuil` dans la barre pour diagnostiquer un micro faible ou muet.
- Seuil de détection adaptatif (baisse automatique si le niveau reste proche du seuil).

### Corrigé

- La veille restait suspendue après une erreur micro (état `paused` collant).

## 1.3.0

### Modifié

- La **parole est le mode principal** ; la synthèse lit désormais **la réponse écrite intégrale**
  (`readMode` = `full` par défaut), le Markdown restant intact à l'écran.
- Lecture progressive : `/render` découpe la réponse en phrases, puis synthèse phrase par phrase
  pour que la voix démarre en moins d'une seconde.
- Normalisation du niveau côté navigateur (+ repli serveur sans VAD) pour les micros faibles.
- Lecture audio via Web Audio déverrouillée au premier clic, avec message explicite si le
  navigateur bloque encore le son.

### Corrigé

- Ordre des phrases lu à l'envers sur les réponses longues.

## 1.2.0

### Ajouté

- **Veille vocale** : flux micro persistant, calibration du bruit de fond, pré-roll de 340 ms,
  capture automatique de l'énoncé puis retour en veille après la réponse lue (semi-duplex).
- Interrupteur **Conversation** (actif par défaut) dans la barre et dans le panneau de pilotage.
- **Validation automatique** par défaut : la dictée est envoyée dès la fin de la parole.
- Réglages appliqués à chaud dans la barre (plus de rechargement de l'iframe toutes les 20 s).
- Diagnostic micro : niveau max affiché quand aucun son n'est détecté.

### Corrigé

- La barre ne se remonte plus périodiquement (une prise de parole n'est plus interrompue).

## 1.1.0

### Ajouté

- Module de pilotage : interrupteurs persistants **Dictée** / **Lecture** dans la barre vocale
  et dans un panneau dédié (icône curseurs dans l'en-tête de session).
- Panneau de contrôle : état du moteur (GPU, modèle, voix), démarrage / redémarrage / arrêt du
  service `systemd --user`, réglages rapides (voix, vitesse, mode de lecture, envoi direct) et
  tests « Tester la voix » / « Tester la dictée ».
- Affichage de l'enregistrement : forme d'onde en direct (24 barres), chronomètre et voyant rouge.
- RPC `voice.state`, `voice.setToggle` (bascule atomique côté serveur), `voice.service`.
- La synthèse coupée désactive aussi les annonces de progression et l'instruction de résumé parlé.

### Corrigé

- Le premier message assistant d'une session n'est plus ignoré lors de la lecture.
- Basculements rapides des interrupteurs sans état obsolète.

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
