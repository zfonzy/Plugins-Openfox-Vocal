import type { PluginSettingsSchema } from 'openfox/plugin'

export interface VoiceSettings {
  serviceUrl: string
  assetBase: string
  language: string
  voice: string
  speed: number
  autoSend: boolean
  readReplies: boolean
  readMode: 'summary' | 'full'
  readCode: boolean
  progressNotes: boolean
  hotkey: string
  inputDevice: string
  sensitivity: number
  silenceMs: number
  maxSeconds: number
  echoTranscript: boolean
  replyTailLines: number
  wakeWord: string
  wakeWordEnabled: boolean
}

export const DEFAULT_SETTINGS: VoiceSettings = {
  serviceUrl: 'http://127.0.0.1:8791',
  assetBase: '/api/plugins/openfox-voice/assets',
  language: 'fr',
  voice: 'piper-siwis',
  speed: 1,
  autoSend: true,
  readReplies: true,
  readMode: 'full',
  readCode: false,
  progressNotes: true,
  hotkey: 'ctrl+shift+space',
  inputDevice: '',
  sensitivity: 1,
  silenceMs: 700,
  maxSeconds: 30,
  echoTranscript: true,
  replyTailLines: 4,
  wakeWord: 'fox',
  wakeWordEnabled: false,
}

const clamp = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min

export function normalizeBaseUrl(raw: unknown): string {
  const fallback = DEFAULT_SETTINGS.serviceUrl
  if (typeof raw !== 'string' || !raw.trim()) return fallback
  const trimmed = raw.trim().replace(/\/+$/, '')
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return fallback
    return `${url.origin}${url.pathname === '/' ? '' : url.pathname}`
  } catch {
    return fallback
  }
}

export function normalizeSettings(raw: Record<string, unknown> | undefined): VoiceSettings {
  const values = raw ?? {}
  const readMode = values.readMode === undefined ? DEFAULT_SETTINGS.readMode : values.readMode === 'summary' ? 'summary' : 'full'
  return {
    serviceUrl: normalizeBaseUrl(values.serviceUrl),
    assetBase:
      typeof values.assetBase === 'string' && values.assetBase.trim()
        ? values.assetBase.trim().replace(/\/+$/, '')
        : DEFAULT_SETTINGS.assetBase,
    language:
      typeof values.language === 'string' && values.language.trim() ? values.language.trim() : 'fr',
    voice: typeof values.voice === 'string' && values.voice.trim() ? values.voice.trim() : 'piper-siwis',
    speed: clamp(Number(values.speed ?? DEFAULT_SETTINGS.speed), 0.5, 2),
    autoSend:
      values.autoSend === undefined ? DEFAULT_SETTINGS.autoSend : values.autoSend === true || values.autoSend === 'true',
    readReplies: values.readReplies === undefined ? true : values.readReplies === true || values.readReplies === 'true',
    readMode,
    readCode: values.readCode === true || values.readCode === 'true',
    progressNotes: values.progressNotes === undefined ? true : values.progressNotes === true || values.progressNotes === 'true',
    hotkey:
      typeof values.hotkey === 'string' && values.hotkey.trim() ? values.hotkey.trim() : DEFAULT_SETTINGS.hotkey,
    inputDevice: typeof values.inputDevice === 'string' ? values.inputDevice.trim() : '',
    sensitivity: clamp(Number(values.sensitivity ?? DEFAULT_SETTINGS.sensitivity), 0.5, 3),
    silenceMs: clamp(Number(values.silenceMs ?? DEFAULT_SETTINGS.silenceMs), 300, 3000),
    maxSeconds: clamp(Number(values.maxSeconds ?? DEFAULT_SETTINGS.maxSeconds), 5, 300),
    echoTranscript: values.echoTranscript === undefined ? true : values.echoTranscript === true || values.echoTranscript === 'true',
    replyTailLines: clamp(Number(values.replyTailLines ?? DEFAULT_SETTINGS.replyTailLines), 1, 12),
    wakeWord: typeof values.wakeWord === 'string' && values.wakeWord.trim() ? values.wakeWord.trim() : DEFAULT_SETTINGS.wakeWord,
    wakeWordEnabled: values.wakeWordEnabled === true || values.wakeWordEnabled === 'true',
  }
}

export const settingsSchema: PluginSettingsSchema = {
  fields: [
    {
      key: 'serviceUrl',
      type: 'text',
      label: { en: 'Voice service URL', fr: 'URL du service vocal' },
      description: {
        en: 'Local HTTP endpoint of the OpenFox Voice service (Python).',
        fr: 'Adresse HTTP locale du service OpenFox Voice (Python).',
      },
      default: DEFAULT_SETTINGS.serviceUrl,
      placeholder: 'http://127.0.0.1:8791',
      required: true,
    },
    {
      key: 'language',
      type: 'select',
      label: { en: 'Spoken language', fr: 'Langue parlée' },
      default: 'fr',
      options: [
        { value: 'fr', label: { en: 'French', fr: 'Français' } },
        { value: 'en', label: { en: 'English', fr: 'Anglais' } },
        { value: 'auto', label: { en: 'Automatic', fr: 'Automatique' } },
      ],
    },
    {
      key: 'voice',
      type: 'select',
      label: { en: 'Voice', fr: 'Voix' },
      description: {
        en: 'Piper Siwis, Pocket Estelle, or Canora Louis.',
        fr: 'Piper Siwis, Pocket Estelle ou Canora Louis.',
      },
      default: DEFAULT_SETTINGS.voice,
      options: [
        { value: 'piper-siwis', label: { en: 'Piper Siwis', fr: 'Piper Siwis' } },
        { value: 'estelle', label: { en: 'Pocket Estelle', fr: 'Pocket Estelle' } },
        { value: 'louis', label: { en: 'Canora Louis', fr: 'Canora Louis' } },
      ],
    },
    {
      key: 'speed',
      type: 'number',
      label: { en: 'Speech speed', fr: 'Vitesse de lecture' },
      default: 1,
    },
    {
      key: 'autoSend',
      type: 'boolean',
      label: { en: 'Automatic validation', fr: 'Validation automatique' },
      description: {
        en: 'On: the transcript is sent as soon as you stop speaking. Off: it is inserted in the composer for review.',
        fr: 'Activé : la dictée est envoyée dès la fin de la parole. Désactivé : elle est insérée dans le champ pour relecture.',
      },
      default: true,
    },
    {
      key: 'readReplies',
      type: 'boolean',
      label: { en: 'Voice replies', fr: 'Réponses à voix haute' },
      default: true,
    },
    {
      key: 'readMode',
      type: 'select',
      label: { en: 'Reply length', fr: 'Longueur de la réponse' },
      description: {
        en: 'Full: the written reply is read entirely (code announced). Summary: a short spoken summary is read instead.',
        fr: 'Intégral : la réponse écrite est lue en entier (code annoncé). Résumé : un court résumé parlé est lu à la place.',
      },
      default: 'full',
      options: [
        { value: 'full', label: { en: 'Full reply (default)', fr: 'Réponse complète (par défaut)' } },
        { value: 'summary', label: { en: 'Short reply', fr: 'Réponse courte (résumé)' } },
      ],
    },
    {
      key: 'readCode',
      type: 'boolean',
      label: { en: 'Read code blocks', fr: 'Lire les blocs de code' },
      default: false,
    },
    {
      key: 'progressNotes',
      type: 'boolean',
      label: { en: 'Speak progress notes', fr: 'Annoncer la progression' },
      description: {
        en: 'Short spoken updates while the agent runs tools.',
        fr: 'Courtes annonces pendant l’exécution des outils.',
      },
      default: true,
    },
    {
      key: 'hotkey',
      type: 'text',
      label: { en: 'Shortcut', fr: 'Raccourci' },
      default: DEFAULT_SETTINGS.hotkey,
    },
    {
      key: 'inputDevice',
      type: 'text',
      label: { en: 'Microphone device id', fr: 'Identifiant du microphone' },
      description: {
        en: 'Leave empty for the browser default. Pick a device in the Voice control panel.',
        fr: 'Laisser vide pour le micro par défaut du navigateur. Choisis un appareil dans le panneau de pilotage.',
      },
      default: '',
    },
    {
      key: 'sensitivity',
      type: 'number',
      label: { en: 'Microphone sensitivity', fr: 'Sensibilité du micro' },
      description: {
        en: '1 = normal. Raise it (1.5–2.5) if ambient noise or a TV keeps triggering the microphone.',
        fr: '1 = normal. Augmente (1,5–2,5) si le bruit ambiant ou une télé déclenche le micro.',
      },
      default: 1,
    },
    {
      key: 'silenceMs',
      type: 'number',
      label: { en: 'Silence before auto-stop (ms)', fr: 'Silence avant arrêt auto (ms)' },
      default: DEFAULT_SETTINGS.silenceMs,
    },
    {
      key: 'maxSeconds',
      type: 'number',
      label: { en: 'Maximum recording (s)', fr: 'Durée maximale d’enregistrement (s)' },
      default: DEFAULT_SETTINGS.maxSeconds,
    },
    {
      key: 'echoTranscript',
      type: 'boolean',
      label: { en: 'Speak the displayed phrase', fr: 'Dire la phrase affichée' },
      description: {
        en: 'The recognized sentence is shown and spoken, then sent to the model.',
        fr: 'La phrase reconnue est affichée et dite, puis envoyée au modèle.',
      },
      default: true,
    },
    {
      key: 'wakeWordEnabled',
      type: 'boolean',
      label: { en: 'Fox filter', fr: 'Filtre « fox »' },
      description: {
        en: 'Off: every finished phrase is sent. On: only a phrase containing « fox » is kept.',
        fr: 'Désactivé : toute phrase terminée est envoyée. Activé : seule une phrase contenant « fox » est retenue.',
      },
      default: false,
    },
    {
      key: 'wakeWord',
      type: 'text',
      label: { en: 'Wake word', fr: 'Mot d’activation' },
      description: {
        en: 'Used only when the fox filter is on.',
        fr: 'Utilisé seulement quand le filtre fox est activé.',
      },
      default: DEFAULT_SETTINGS.wakeWord,
    },
    {
      key: 'replyTailLines',
      type: 'number',
      label: { en: 'Last lines read aloud', fr: 'Dernières lignes lues' },
      description: {
        en: 'Only these last prose lines of the reply are spoken. Code blocks and the thought section are skipped.',
        fr: 'Seules ces dernières lignes de prose sont lues. Les blocs de code et la section pensée sont exclus.',
      },
      default: DEFAULT_SETTINGS.replyTailLines,
    },
  ],
}
