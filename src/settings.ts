import type { PluginSettingsSchema } from 'openfox/plugin'

export interface VoiceSettings {
  serviceUrl: string
  assetBase: string
  language: string
  voice: string
  speed: number
  readReplies: boolean
  readCode: boolean
  hotkey: string
  inputDevice: string
  sensitivity: number
  silenceMs: number
  maxSeconds: number
}

export const DEFAULT_SETTINGS: VoiceSettings = {
  serviceUrl: 'http://127.0.0.1:8791',
  assetBase: '/api/plugins/openfox-voice/assets',
  language: 'fr',
  voice: 'piper-siwis',
  speed: 1.1,
  readReplies: true,
  readCode: false,
  hotkey: 'ctrl+shift+space',
  inputDevice: '',
  sensitivity: 1,
  silenceMs: 450,
  maxSeconds: 300,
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

function normalizeAssetBase(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return DEFAULT_SETTINGS.assetBase
  const base = raw.trim().replace(/\/+$/, '')
  return base.endsWith('/assets') ? base : `${base}/assets`
}

export function normalizeSettings(raw: Record<string, unknown> | undefined): VoiceSettings {
  const values = raw ?? {}
  const requestedMaxSeconds = Number(values.maxSeconds ?? DEFAULT_SETTINGS.maxSeconds)
  return {
    serviceUrl: normalizeBaseUrl(values.serviceUrl),
    assetBase: normalizeAssetBase(values.assetBase),
    language: typeof values.language === 'string' && values.language.trim() ? values.language.trim() : 'fr',
    voice: typeof values.voice === 'string' && values.voice.trim() ? values.voice.trim() : DEFAULT_SETTINGS.voice,
    speed: clamp(Number(values.speed ?? DEFAULT_SETTINGS.speed), 0.5, 2),
    readReplies: values.readReplies === undefined ? true : values.readReplies === true || values.readReplies === 'true',
    readCode: values.readCode === true || values.readCode === 'true',
    hotkey: typeof values.hotkey === 'string' && values.hotkey.trim() ? values.hotkey.trim() : DEFAULT_SETTINGS.hotkey,
    inputDevice: typeof values.inputDevice === 'string' ? values.inputDevice.trim() : '',
    sensitivity: clamp(Number(values.sensitivity ?? DEFAULT_SETTINGS.sensitivity), 0.5, 3),
    silenceMs: clamp(Number(values.silenceMs ?? DEFAULT_SETTINGS.silenceMs), 300, 450),
    maxSeconds: clamp([30, 90, 120, 200].includes(requestedMaxSeconds) ? DEFAULT_SETTINGS.maxSeconds : requestedMaxSeconds, 5, 300),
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
      key: 'readReplies',
      type: 'boolean',
      label: { en: 'Voice replies', fr: 'Réponses à voix haute' },
      default: true,
    },
    {
      key: 'readCode',
      type: 'boolean',
      label: { en: 'Read code blocks', fr: 'Lire les blocs de code' },
      default: false,
    },
    {
      key: 'hotkey',
      type: 'text',
      label: { en: 'Microphone shortcut', fr: 'Raccourci du micro' },
      default: DEFAULT_SETTINGS.hotkey,
    },
    {
      key: 'inputDevice',
      type: 'text',
      label: { en: 'Microphone device id', fr: 'Identifiant du microphone' },
      default: '',
    },
    {
      key: 'sensitivity',
      type: 'number',
      label: { en: 'Microphone sensitivity', fr: 'Sensibilité du micro' },
      description: {
        en: 'Higher values require a stronger voice signal.',
        fr: 'Une valeur plus élevée demande un signal vocal plus fort.',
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
  ],
}
