import type {
  DeclarativeNode,
  PluginDefinition,
  PluginHookPayload,
  PluginMessageTransform,
  PluginMessageTransformContext,
  PluginMessageTransformResult,
  PluginRegistry,
} from 'openfox/plugin'

import { buildProgressLine, describeToolCallPast, progressPhrase } from './progress.js'
import {
  isLocalServiceUrl,
  readToggles,
  runServiceAction,
  toggleValue,
  writeToggle,
  type ServiceAction,
  type ToggleTarget,
} from './control.js'
import { buildFrameUrl, fetchHealth } from './service.js'
import { DEFAULT_SETTINGS, normalizeSettings, settingsSchema, type VoiceSettings } from './settings.js'
import { SPOKEN_SUMMARY_INSTRUCTION, summarizeForSpeech } from './spoken.js'

interface ProgressEntry {
  id: number
  text: string
  at: number
}

const progressQueue: ProgressEntry[] = []
const replyQueue: ProgressEntry[] = []
let replyCursor = 0
const recentActions: string[] = []
let progressCursor = 0
let lastHealthError: string | null = null

function currentSettings(registry: PluginRegistry): VoiceSettings {
  try {
    return normalizeSettings(registry.context.settings('global') as Record<string, unknown>)
  } catch {
    return DEFAULT_SETTINGS
  }
}

function pushProgress(text: string): void {
  const phrase = progressPhrase(text)
  if (!phrase) return
  progressCursor += 1
  progressQueue.push({ id: progressCursor, text: phrase, at: Date.now() })
  while (progressQueue.length > 25) progressQueue.shift()
}

export function register(registry: PluginRegistry): void {
  const logger = registry.context.logger
  const store = registry.context.storage

  registry.registerSettings(settingsSchema)
  registry.registerAsset('assets/voice.html')
  registry.registerAsset('assets/voice.js')
  registry.registerAsset('assets/voice.css')
  registry.registerAsset('assets/control.html')
  registry.registerAsset('assets/control.js')
  registry.registerAsset('assets/control.css')

  registry.registerRpc('voice.settings', () => currentSettings(registry))

  registry.registerRpc('voice.state', async () => {
    const settings = currentSettings(registry)
    const toggles = readToggles(store)
    const health = await fetchHealth(settings.serviceUrl)
    return { ...toggles, settings, health }
  })

  registry.registerRpc('voice.setToggle', (params) => {
    const raw = String(params.target ?? 'stt')
    const target: ToggleTarget = raw === 'tts' || raw === 'conversation' ? raw : 'stt'
    const current = readToggles(store)
    const flip = params.value === 'toggle'
    const requested = params.value !== false && params.value !== 'false'
    const value = flip ? !toggleValue(current, target) : requested
    const toggles = writeToggle(store, target, value)
    logger.info('Voice toggle updated', { target, value })
    return toggles
  })

  registry.registerRpc('voice.replies', (params) => {
    const since = Number(params.since ?? 0)
    return { items: replyQueue.filter((entry) => entry.id > since), cursor: replyCursor }
  })

  registry.registerRpc('voice.recordSpoken', (params) => {
    const text = typeof params.text === 'string' ? params.text.slice(0, 4000) : ''
    if (!text) return { ok: false }
    store.set('lastSpoken.text', text)
    store.set('lastSpoken.at', Date.now())
    return { ok: true, chars: text.length }
  })

  registry.registerRpc('voice.heartbeat', () => {
    store.set('heartbeat.at', Date.now())
    store.set('heartbeat.version', registry.context.version)
    return { ok: true }
  })

  registry.registerRpc('voice.lastSpoken', () => {
    const text = store.get('lastSpoken.text')
    const at = store.get('lastSpoken.at')
    return {
      text: typeof text === 'string' ? text : '',
      at: typeof at === 'number' ? at : 0,
    }
  })

  registry.registerRpc('voice.service', async (params) => {
    const settings = currentSettings(registry)
    if (!isLocalServiceUrl(settings.serviceUrl)) {
      return { ok: false, output: 'service non local : action refusée' }
    }
    const action = String(params.action ?? 'status') as ServiceAction
    return runServiceAction(action)
  })

  registry.registerRpc('voice.status', async () => {
    const settings = currentSettings(registry)
    const health = await fetchHealth(settings.serviceUrl)
    if (!health.ok) {
      lastHealthError = health.error ?? health.lastError ?? 'service indisponible'
    } else {
      lastHealthError = null
    }
    return { ...health, serviceUrl: settings.serviceUrl }
  })

  registry.registerRpc('voice.progress', (params) => {
    const since = Number(params.since ?? 0)
    const settings = currentSettings(registry)
    if (!settings.progressNotes) return { lines: [], cursor: progressCursor }
    return {
      lines: progressQueue.filter((entry) => entry.id > since).map((entry) => entry.text),
      cursor: progressCursor,
    }
  })

  registry.registerRpc('voice.preview', async (params) => {
    const settings = currentSettings(registry)
    const text = typeof params.text === 'string' && params.text.trim() ? params.text : 'Bonjour, la voix locale fonctionne.'
    const summary = summarizeForSpeech(text)
    return { text: summary, settings }
  })

  registry.registerRpc('voice.frame', (params, context) => {
    const settings = currentSettings(registry)
    const sessionId =
      (typeof context?.sessionId === 'string' && context.sessionId) ||
      (typeof params.sessionId === 'string' ? params.sessionId : '')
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
        autoSend: settings.autoSend,
        readReplies: settings.readReplies && toggles.ttsEnabled,
        readMode: settings.readMode,
        readCode: settings.readCode,
        progressNotes: settings.progressNotes && toggles.ttsEnabled,
        hotkey: settings.hotkey,
        inputDevice: settings.inputDevice,
        sensitivity: settings.sensitivity,
        wakeWord: settings.wakeWord,
        silenceMs: settings.silenceMs,
        maxSeconds: settings.maxSeconds,
        sttEnabled: toggles.sttEnabled,
        ttsEnabled: toggles.ttsEnabled,
        conversation: toggles.conversation,
      }),
      height: 40,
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
    url: `${currentSettings(registry).assetBase}/assets/control.html`,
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
          en: 'Install the Python service from the repository (service/install.sh) then reload this tab to check the status.',
          fr: 'Installe le service Python depuis le dépôt (service/install.sh) puis recharge cet onglet pour vérifier l’état.',
        },
      },
      {
        type: 'stack',
        direction: 'row',
        gap: 'sm',
        children: [
          {
            type: 'button',
            label: { en: 'Check status', fr: 'Vérifier l’état' },
            variant: 'default',
            onActivate: { kind: 'rpc', method: 'voice.status' },
          },
          {
            type: 'button',
            label: { en: 'Dictation shortcut', fr: 'Raccourci de dictée' },
            variant: 'ghost',
            onActivate: { kind: 'rpc', method: 'voice.settings' },
          },
        ],
      },
      {
        type: 'details',
        title: { en: 'How it works', fr: 'Comment ça marche' },
        children: [
          {
            type: 'text',
            text: {
              en: 'Dictation sends microphone audio to the local service (faster-whisper). Replies are read by Kokoro, either through the spoken summary written by the model or the full rendered reply.',
              fr: 'La dictée envoie l’audio du micro au service local (faster-whisper). Les réponses sont lues par Kokoro, soit via le résumé parlé écrit par le modèle, soit via la réponse intégrale rendue.',
            },
            muted: true,
          },
        ],
      },
    ],
  })

  registry.registerHook('tool.completed', (payload: PluginHookPayload) => {
    const settings = currentSettings(registry)
    if (!settings.progressNotes || !readToggles(store).ttsEnabled) return
    const line = buildProgressLine(payload.data)
    if (line) pushProgress(line)
    const toolName = typeof payload.data?.toolName === 'string' ? payload.data.toolName : ''
    if (toolName) {
      const rawArgs = (payload.data?.args ?? payload.data?.arguments ?? {}) as Record<string, unknown>
      const past = describeToolCallPast(toolName, typeof rawArgs === 'string' ? {} : rawArgs)
      if (past && !recentActions.includes(past)) {
        recentActions.push(past)
        while (recentActions.length > 4) recentActions.shift()
      }
    }
  })

  registry.registerHook('message.created', (payload: PluginHookPayload) => {
    const data = payload.data ?? {}
    const segments = Array.isArray(data.segments) ? (data.segments as Record<string, unknown>[]) : []
    const text = segments
      .filter((segment) => segment && segment.type === 'text' && typeof segment.content === 'string')
      .map((segment) => String(segment.content))
      .join('\n')
      .trim()
    if (!text) return
    replyCursor += 1
    replyQueue.push({ id: replyCursor, text, at: Date.now() })
    while (replyQueue.length > 10) replyQueue.shift()
  })

  registry.registerHook('turn.completed', () => {
    const settings = currentSettings(registry)
    if (!settings.progressNotes || !readToggles(store).ttsEnabled) return
    if (recentActions.length > 0) {
      pushProgress(`Terminé : ${recentActions.join(', ')}`)
      recentActions.length = 0
    } else {
      pushProgress('Terminé, je te lis la réponse')
    }
  })

  registry.registerHook('session.created', () => {
    progressQueue.length = 0
    progressCursor = 0
    recentActions.length = 0
  })

  const transform: PluginMessageTransform = {
    id: 'voice-spoken-summary',
    priority: 40,
    transform(
      messages: Parameters<PluginMessageTransform['transform']>[0],
      context: PluginMessageTransformContext,
    ): PluginMessageTransformResult {
      const settings = currentSettings(registry)
      if (!settings.readReplies || settings.readMode !== 'summary' || !readToggles(store).ttsEnabled) {
        return { messages }
      }
      const alreadyPresent = context.systemPrompt.includes('<!-- say:')
      if (alreadyPresent) return { messages }
      logger.debug('Injecting spoken summary instruction', { sessionId: context.sessionId })
      return {
        messages,
        systemPrompt: `${context.systemPrompt}\n\n${SPOKEN_SUMMARY_INSTRUCTION}`,
      }
    },
  }
  registry.registerMessageTransform(transform)

  void (async () => {
    const settings = currentSettings(registry)
    const health = await fetchHealth(settings.serviceUrl)
    if (!health.ok) {
      registry.context.notify({
        title: { en: 'Voice service unreachable', fr: 'Service vocal injoignable' },
        body: {
          en: `Start the local service (${settings.serviceUrl}) to enable dictation.`,
          fr: `Démarre le service local (${settings.serviceUrl}) pour activer la dictée.`,
        },
        level: 'warning',
      })
      return
    }
    logger.info('Voice service online', {
      gpu: health.gpu,
      model: health.stt?.model,
      voice: health.tts?.voice,
    })
  })().catch((error: unknown) => {
    logger.warn('Voice startup check failed', { error: String(error), lastHealthError })
  })
}

export function deactivate(): void {
  progressQueue.length = 0
  progressCursor = 0
}

const definition: PluginDefinition = { register, deactivate }

export default definition
