import type {
  DeclarativeNode,
  PluginDefinition,
  PluginHookPayload,
  PluginRegistry,
} from 'openfox/plugin'

import {
  isLocalServiceUrl,
  readToggles,
  recognitionOpen,
  runServiceAction,
  setPluginRunning,
  toggleValue,
  writeToggle,
  type ServiceAction,
  type ToggleTarget,
} from './control.js'
import { advanceTurn, buildFrameUrl, fetchHealth, standbyTurn, type VoiceTurn, type VoiceTurnEvent } from './service.js'
import { DEFAULT_SETTINGS, normalizeSettings, settingsSchema, type VoiceSettings } from './settings.js'
import { prepareUserUtterance, speechForReply, summarizeForSpeech, textFromMessageSegments } from './spoken.js'
import { ReplyBus } from './replies.js'
import { SubmissionGuard } from './submissions.js'

interface SubmissionResult {
  ok: boolean
  status?: number
  error?: string
  text: string
}

const replyBus = new ReplyBus()
const submissions = new SubmissionGuard<SubmissionResult>()
let lastHealthError: string | null = null

type SettingsReader = () => Record<string, unknown>

function currentSettings(readSettings: SettingsReader): VoiceSettings {
  try {
    return normalizeSettings(readSettings())
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function sessionIdFrom(params: Record<string, unknown>, context?: { sessionId?: string }): string {
  if (typeof params.sessionId === 'string' && params.sessionId) return params.sessionId
  return typeof context?.sessionId === 'string' ? context.sessionId : ''
}

async function renderSpeech(serviceUrl: string, text: string, readCode: boolean): Promise<string> {
  const response = await fetch(`${serviceUrl.replace(/\/+$/, '')}/render`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      text,
      format: 'markdown',
      options: { read_code: readCode },
    }),
  })
  if (!response.ok) throw new Error(`render HTTP ${response.status}`)
  const payload = (await response.json()) as { spoken?: unknown }
  return typeof payload.spoken === 'string' ? payload.spoken.trim() : ''
}

export function register(registry: PluginRegistry): void {
  const logger = registry.context.logger
  const store = registry.context.storage
  const publish = registry.context.publish.bind(registry.context)
  const notify = registry.context.notify.bind(registry.context)
  const version = registry.context.version
  let turn: VoiceTurn = standbyTurn()
  const finalReplies = new Map<string, { messageId: string; text: string }>()

  registry.registerSettings(settingsSchema)
  const initialSettings = currentSettings(() => registry.context.settings('global') as Record<string, unknown>)
  let cachedSettings = initialSettings
  const getSettings = (): VoiceSettings => cachedSettings
  for (const asset of [
    'assets/voice.html',
    'assets/voice.js',
    'assets/voice.css',
    'assets/runtime.js',
    'assets/voice-worklet.js',
    'assets/rnnoise.js',
    'assets/rnnoise-worklet.js',
    'assets/rnnoise.wasm',
    'assets/rnnoise_simd.wasm',
    'assets/control.html',
    'assets/control.js',
    'assets/control.css',
  ]) {
    registry.registerAsset(asset)
  }

  registry.registerRpc('voice.settings', () => getSettings())

  registry.registerRpc('voice.state', async () => {
    const current = getSettings()
    return { ...readToggles(store), settings: current, health: await fetchHealth(current.serviceUrl) }
  })

  function publishState(): void {
    publish(undefined, 'voice.state', {
      toggles: readToggles(store),
      settings: getSettings(),
      at: Date.now(),
    })
  }

  registry.registerRpc('voice.setToggle', (params) => {
    const raw = String(params.target ?? 'stt')
    const target: ToggleTarget = raw === 'tts' || raw === 'plugin' ? raw : 'stt'
    const current = readToggles(store)
    const flip = params.value === 'toggle'
    const requested = params.value !== false && params.value !== 'false'
    const value = flip ? !toggleValue(current, target) : requested
    const toggles = writeToggle(store, target, value)
    publishState()
    logger.info('Voice toggle updated', { target, value })
    return toggles
  })

  registry.registerRpc('voice.settingsChanged', (params) => {
    if (params.settings && typeof params.settings === 'object') {
      cachedSettings = normalizeSettings(params.settings as Record<string, unknown>)
    }
    publishState()
    return { ok: true, settings: getSettings() }
  })

  registry.registerRpc('voice.turn', (params) => {
    const event = String(params.event ?? '') as VoiceTurnEvent
    if (['capture', 'reply', 'speak', 'speak-end', 'stop', 'error'].includes(event)) {
      turn = advanceTurn(turn, event)
    }
    return turn
  })

  registry.registerRpc('voice.submit', async (params, context) => {
    const phrase = prepareUserUtterance(typeof params.text === 'string' ? params.text : '')
    const sessionId = sessionIdFrom(params, context)
    const utteranceId = typeof params.utteranceId === 'string' && params.utteranceId
      ? params.utteranceId
      : ''
    if (!phrase) return { ok: false, error: 'vide', text: '' }
    if (!utteranceId) return { ok: false, error: 'utterance', text: phrase }
    const toggles = readToggles(store)
    if (!recognitionOpen(toggles)) return { ok: false, error: toggles.pluginEnabled ? 'micro' : 'arrêté', text: phrase }
    if (!sessionId) return { ok: false, error: 'session', text: phrase }
    finalReplies.delete(sessionId)
    return submissions.run(`${sessionId}:${utteranceId}`, async () => {
      turn = advanceTurn(turn, 'capture')
      logger.info('Voice transcript accepted for authenticated browser delivery', { sessionId, utteranceId, chars: phrase.length })
      return { ok: true, delivery: 'browser', text: phrase }
    })
  })

  registry.registerRpc('voice.stop', (params, context) => {
    const sessionId = sessionIdFrom(params, context)
    finalReplies.delete(sessionId)
    replyBus.clear(sessionId)
    replyBus.suppress(sessionId)
    turn = standbyTurn()
    store.set('lastSpoken.text', '')
    store.set('lastSpoken.at', 0)
    store.set('lastSpoken.messageId', '')
    return { ok: true, taskCancelled: false }
  })

  registry.registerRpc('voice.resumeReplies', (params, context) => {
    const sessionId = sessionIdFrom(params, context)
    const at = typeof params.at === 'number' ? params.at : Date.now()
    replyBus.resume(sessionId, at)
    return { ok: true }
  })

  registry.registerRpc('voice.replies', (params, context) => {
    const sessionId = sessionIdFrom(params, context)
    return replyBus.drain(
      sessionId,
      Number(params.since ?? 0),
      params.initialize === true || params.initialize === 'true',
    )
  })

  registry.registerRpc('voice.prepareSpeech', async (params) => {
    const settings = getSettings()
    const raw = typeof params.text === 'string' ? params.text : ''
    const cleaned = speechForReply(raw)
    if (!cleaned) return { text: '' }
    const text = await renderSpeech(
      settings.serviceUrl,
      cleaned,
      params.readCode === true || settings.readCode,
    )
    return { text }
  })

  registry.registerRpc('voice.plugin', async (params) => {
    const settings = getSettings()
    const action = String(params.action ?? 'status')
    let service = { ok: true, output: '' }
    if (action === 'stop' || action === 'start' || action === 'restart') {
      setPluginRunning(store, action !== 'stop')
      finalReplies.clear()
      replyBus.clear()
      submissions.clear()
      store.set('lastSpoken.text', '')
      store.set('lastSpoken.at', 0)
      if (isLocalServiceUrl(settings.serviceUrl)) service = await runServiceAction(action)
      publishState()
    }
    logger.info('Voice plugin power', { action, serviceOk: service.ok })
    return { action, ok: service.ok, output: service.output, ...readToggles(store) }
  })

  registry.registerRpc('voice.recordSpoken', (params) => {
    const text = typeof params.text === 'string' ? params.text.slice(0, 20000) : ''
    if (!text) return { ok: false }
    store.set('lastSpoken.text', text)
    store.set('lastSpoken.at', Date.now())
    store.set('lastSpoken.messageId', typeof params.messageId === 'string' ? params.messageId : '')
    return { ok: true, chars: text.length }
  })

  registry.registerRpc('voice.heartbeat', () => {
    store.set('heartbeat.at', Date.now())
    store.set('heartbeat.version', version)
    return { ok: true }
  })

  registry.registerRpc('voice.lastSpoken', () => ({
    text: typeof store.get('lastSpoken.text') === 'string' ? store.get('lastSpoken.text') : '',
    at: typeof store.get('lastSpoken.at') === 'number' ? store.get('lastSpoken.at') : 0,
    messageId: typeof store.get('lastSpoken.messageId') === 'string' ? store.get('lastSpoken.messageId') : '',
  }))

  registry.registerRpc('voice.service', async (params) => {
    const settings = getSettings()
    if (!isLocalServiceUrl(settings.serviceUrl)) return { ok: false, output: 'service non local : action refusée' }
    return runServiceAction(String(params.action ?? 'status') as ServiceAction)
  })

  registry.registerRpc('voice.status', async () => {
    const settings = getSettings()
    const health = await fetchHealth(settings.serviceUrl)
    lastHealthError = health.ok ? null : health.error ?? health.lastError ?? 'service indisponible'
    return { ...health, serviceUrl: settings.serviceUrl }
  })

  registry.registerRpc('voice.preview', (params) => {
    const text = typeof params.text === 'string' && params.text.trim()
      ? params.text
      : 'Bonjour, la voix locale fonctionne.'
    return { text: summarizeForSpeech(text), settings: getSettings() }
  })

  registry.registerRpc('voice.frame', (params, context) => {
    const settings = getSettings()
    const sessionId = sessionIdFrom(params, context)
    if (!sessionId) {
      const node: DeclarativeNode = {
        type: 'callout',
        tone: 'neutral',
        text: { en: 'Open voice session to dictate.', fr: 'Ouvre une session pour dicter.' },
      }
      return { content: node }
    }
    const toggles = readToggles(store)
    const node: DeclarativeNode = {
      type: 'iframe',
      url: buildFrameUrl({
        assetBase: settings.assetBase,
        sessionId,
        serviceUrl: settings.serviceUrl,
        language: settings.language,
        voice: settings.voice,
        speed: settings.speed,
        readReplies: settings.readReplies && toggles.ttsEnabled,
        readCode: settings.readCode,
        hotkey: settings.hotkey,
        inputDevice: settings.inputDevice,
        sensitivity: settings.sensitivity,
        silenceMs: settings.silenceMs,
        maxSeconds: settings.maxSeconds,
        sttEnabled: toggles.pluginEnabled && toggles.sttEnabled,
        ttsEnabled: toggles.pluginEnabled && toggles.ttsEnabled,
        conversation: toggles.pluginEnabled,
        pluginEnabled: toggles.pluginEnabled,
      }),
      height: 84,
      width: '100%',
    }
    return { content: node }
  })

  registry.registerUiComponent({
    id: 'voice-bar',
    zone: 'composer.toolbar',
    position: 'inside',
    order: 5,
    visibleWhen: { hasSession: true },
    component: {
      type: 'text',
      text: { en: 'Voice ready', fr: 'Voix prête' },
      muted: true,
    },
    contentSource: { kind: 'rpc', method: 'voice.frame' },
  })

  registry.registerUiAction({
    id: 'voice-settings',
    slot: 'session.header.actions',
    label: { en: 'Voice', fr: 'Voix' },
    icon: 'mic',
    variant: 'ghost',
    tooltip: { en: 'Voice settings', fr: 'Réglages de la voix' },
    onActivate: { kind: 'openSettings', tab: 'plugin:openfox-voice:voice' },
  })

  registry.registerUiAction({
    id: 'voice-control',
    slot: 'session.header.actions',
    label: { en: 'Voice control', fr: 'Pilotage vocal' },
    icon: 'sliders',
    variant: 'ghost',
    tooltip: { en: 'Voice control panel', fr: 'Panneau de pilotage vocal' },
    onActivate: { kind: 'openPanel', panelId: 'voice-control' },
  })

  registry.registerUiPanel({
    id: 'voice-control',
    title: { en: 'Voice control', fr: 'Pilotage vocal' },
    size: 'md',
    kind: 'iframe',
    url: 'control.html',
  })

  registry.registerSettingsTab({
    id: 'voice',
    label: { en: 'Voice', fr: 'Voix' },
    icon: 'mic',
    order: 70,
    content: [
      {
        type: 'callout',
        tone: 'info',
        title: { en: 'Local speech engine', fr: 'Moteur vocal local' },
        text: {
          en: 'Install the Python service from service/install.sh, then check its status.',
          fr: 'Installe le service Python depuis service/install.sh, puis vérifie son état.',
        },
      },
      {
        type: 'details',
        title: { en: 'How it works', fr: 'Comment ça marche' },
        children: [
          {
            type: 'text',
            text: {
              en: 'Voice input interrupts speech. Stop only mutes playback; a new question is sent once and each final assistant reply is read once.',
              fr: 'La parole interrompt la voix. Stop coupe seulement la lecture ; une nouvelle question est envoyée une fois et chaque réponse finale est lue une fois.',
            },
            muted: true,
          },
        ],
      },
    ],
  })

  registry.registerRpc('voice.stageReply', (params) => {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
    const messageId = typeof params.messageId === 'string' ? params.messageId : ''
    const role = typeof params.role === 'string' ? params.role : ''
    const text = typeof params.text === 'string' ? params.text : ''
    const streaming = params.streaming === true
    if (role !== 'assistant' || streaming || !readToggles(store).pluginEnabled) return { ok: false }
    const staged = replyBus.stage(sessionId, messageId, text)
    if (staged) replyBus.publishAll(sessionId)
    return { ok: staged }
  })

  function publishFinalReply(sessionId: string, messageId: string, text: string): void {
    if (!sessionId || !messageId || !text || !readToggles(store).pluginEnabled) return
    const staged = replyBus.stage(sessionId, messageId, text, Date.now(), true)
    finalReplies.delete(sessionId)
    if (!staged) return
    replyBus.publishAll(sessionId)
    publish(undefined, 'voice.reply.ready', { sessionId, messageId })
  }

  function publishCompletedReply(payload: PluginHookPayload, expectedReason: string): void {
    const data = payload.data ?? {}
    const reason = typeof data.reason === 'string' ? data.reason : ''
    if (reason !== expectedReason || !payload.sessionId || !readToggles(store).pluginEnabled) return
    const final = finalReplies.get(payload.sessionId)
    if (!final) return
    if (typeof data.messageId === 'string' && data.messageId !== final.messageId) {
      finalReplies.delete(payload.sessionId)
      return
    }
    publishFinalReply(payload.sessionId, final.messageId, final.text)
  }

  registry.registerHook('message.created', (payload: PluginHookPayload) => {
    const data = payload.data ?? {}
    const messageId = typeof data.messageId === 'string' ? data.messageId : ''
    const role = typeof data.role === 'string' ? data.role : ''
    const segments = Array.isArray(data.segments) ? data.segments : []
    const text = textFromMessageSegments(segments)
    if (!messageId || !payload.sessionId || data.partial === true || !text) return
    if (role && role !== 'assistant') return
    if (!readToggles(store).pluginEnabled) return
    const hasToolCalls = segments.some((segment) => Boolean(segment) && typeof segment === 'object' &&
      (segment as Record<string, unknown>).type === 'tool_call')
    if (hasToolCalls) {
      finalReplies.set(payload.sessionId, { messageId, text })
      return
    }
    publishFinalReply(payload.sessionId, messageId, text)
  })

  registry.registerHook('turn.completed', (payload: PluginHookPayload) => {
    publishCompletedReply(payload, 'complete')
  })

  registry.registerHook('workflow.step.completed', (payload: PluginHookPayload) => {
    publishCompletedReply(payload, 'step_done')
  })

  registry.registerHook('session.created', (payload: PluginHookPayload) => {
    finalReplies.delete(payload.sessionId)
    replyBus.clear(payload.sessionId)
  })

  void (async () => {
    const settings = getSettings()
    const health = await fetchHealth(settings.serviceUrl)
    if (!health.ok) {
      notify({
        title: { en: 'Voice service unreachable', fr: 'Service vocal injoignable' },
        body: {
          en: `Start the local service (${settings.serviceUrl}) to enable dictation.`,
          fr: `Démarre le service local (${settings.serviceUrl}) pour activer la dictée.`,
        },
        level: 'warning',
      })
      return
    }
    logger.info('Voice service online', { gpu: health.gpu, model: health.stt?.model, voice: health.tts?.voice })
  })().catch((error: unknown) => {
    logger.warn('Voice startup check failed', { error: String(error), lastHealthError })
  })
}

export function deactivate(): void {
  replyBus.clear()
  submissions.clear()
}

const definition: PluginDefinition = { register, deactivate }

export default definition
