import type {
  DeclarativeNode,
  PluginDefinition,
  PluginHookPayload,
  PluginMessageTransform,
  PluginMessageTransformContext,
  PluginMessageTransformResult,
  PluginRegistry,
} from 'openfox/plugin'

import { buildProgressLine, canSpeakProgress, describeToolCallPast, progressPhrase } from './progress.js'
import {
  isLocalServiceUrl,
  readToggles,
  runServiceAction,
  setPluginRunning,
  toggleValue,
  writeToggle,
  type ServiceAction,
  type ToggleTarget,
} from './control.js'
import { advanceTurn, buildFrameUrl, fetchHealth, standbyTurn, type VoiceTurn, type VoiceTurnEvent } from './service.js'
import { DEFAULT_SETTINGS, normalizeSettings, settingsSchema, type VoiceSettings } from './settings.js'
import { readFile, writeFile } from 'node:fs/promises'

import {
  SPOKEN_SUMMARY_INSTRUCTION,
  gateUtterance,
  isEchoOfSpoken,
  prepareUserUtterance,
  speechForReply,
  summarizeForSpeech,
} from './spoken.js'

interface ProgressEntry {
  id: number
  text: string
  spoken?: string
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
    return { ...DEFAULT_SETTINGS }
  }
}

function applyWakeOverride(settings: VoiceSettings, stored: unknown): VoiceSettings {
  if (stored === true || stored === 'true') return { ...settings, wakeWordEnabled: true }
  if (stored === false || stored === 'false') return { ...settings, wakeWordEnabled: false }
  return settings
}

function pushProgress(text: string): void {
  const phrase = progressPhrase(text)
  if (!phrase || /terminé,\s*je te lis la réponse/i.test(phrase) || /system\s*prompt/i.test(phrase)) return
  progressCursor += 1
  progressQueue.push({ id: progressCursor, text: phrase, at: Date.now() })
  while (progressQueue.length > 25) progressQueue.shift()
}

export function register(registry: PluginRegistry): void {
  const logger = registry.context.logger
  const store = registry.context.storage
  let turn: VoiceTurn = standbyTurn()
  const effectiveSettings = (): VoiceSettings => applyWakeOverride(currentSettings(registry), store.get('wakeWordEnabled'))

  registry.registerSettings(settingsSchema)
  registry.registerAsset('assets/voice.html')
  registry.registerAsset('assets/voice.js')
  registry.registerAsset('assets/voice.css')
  registry.registerAsset('assets/control.html')
  registry.registerAsset('assets/control.js')
  registry.registerAsset('assets/control.css')

  registry.registerRpc('voice.settings', () => effectiveSettings())

  registry.registerRpc('voice.state', async () => {
    const settings = effectiveSettings()
    const toggles = readToggles(store)
    const health = await fetchHealth(settings.serviceUrl)
    return { ...toggles, settings, health }
  })

  registry.registerRpc('voice.setToggle', (params) => {
    const raw = String(params.target ?? 'stt')
    const target: ToggleTarget = raw === 'tts' || raw === 'conversation' || raw === 'plugin' ? raw : 'stt'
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
    const pluginOn = readToggles(store).pluginEnabled
    return {
      items: pluginOn ? replyQueue.filter((entry) => entry.id > since) : [],
      cursor: replyCursor,
    }
  })

  registry.registerRpc('voice.prepareSpeech', (params) => {
    const settings = currentSettings(registry)
    const raw = typeof params.text === 'string' ? params.text : ''
    const text = speechForReply(raw, settings.replyTailLines)
    return { text }
  })

  registry.registerRpc('voice.echo', (params) => {
    const settings = currentSettings(registry)
    const text = prepareUserUtterance(typeof params.text === 'string' ? params.text : '')
    if (!text || !settings.echoTranscript || !readToggles(store).pluginEnabled) return { text: '', speak: false }
    return { text, speak: true }
  })

  registry.registerRpc('voice.setWakeFilter', async (params) => {
    const enabled = params.value === true || params.value === 'true' || params.value === '1'
    store.set('wakeWordEnabled', enabled)
    const voiceConfigPath = new URL('../config/voice.json', import.meta.url)
    const raw = JSON.parse(await readFile(voiceConfigPath, 'utf8')) as Record<string, unknown>
    raw.wakeWord = 'fox'
    raw.wakeWordEnabled = enabled
    await writeFile(voiceConfigPath, `${JSON.stringify(raw, null, 2)}\n`)
    await fetch('http://127.0.0.1:10369/api/plugins/openfox-voice/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values: { wakeWordEnabled: enabled, wakeWord: 'fox' } }),
    }).catch(() => undefined)
    logger.info('Wake filter updated', { enabled })
    return { wakeWordEnabled: enabled, wakeWord: 'fox' }
  })

  registry.registerRpc('voice.turn', (params) => {
    const event = String(params.event ?? '') as VoiceTurnEvent
    if (event === 'capture' || event === 'reply' || event === 'speak' || event === 'speak-end' || event === 'stop' || event === 'error') {
      turn = advanceTurn(turn, event)
    }
    return turn
  })

  registry.registerRpc('voice.submit', async (params, context) => {
    const settings = effectiveSettings()
    const phrase = gateUtterance(
      typeof params.text === 'string' ? params.text : '',
      settings.wakeWordEnabled,
      settings.wakeWord,
    )
    const sessionId =
      (typeof params.sessionId === 'string' && params.sessionId) ||
      (typeof context?.sessionId === 'string' ? context.sessionId : '')
    if (!phrase) return { ok: false, error: settings.wakeWordEnabled ? 'filtre' : 'vide' }
    const spokenText = store.get('lastSpoken.text')
    const spokenAt = store.get('lastSpoken.at')
    if (
      typeof spokenText === 'string' &&
      typeof spokenAt === 'number' &&
      Date.now() - spokenAt < 15000 &&
      isEchoOfSpoken(phrase, spokenText)
    ) {
      logger.info('Voice transcript dropped as echo', { chars: phrase.length })
      return { ok: false, error: 'echo', text: phrase }
    }
    const sentText = store.get('lastSubmit.text')
    const sentAt = store.get('lastSubmit.at')
    if (
      typeof sentText === 'string' &&
      typeof sentAt === 'number' &&
      Date.now() - sentAt < 8000 &&
      isEchoOfSpoken(phrase, sentText)
    ) {
      logger.info('Voice transcript dropped as duplicate', { chars: phrase.length })
      return { ok: false, error: 'doublon', text: phrase }
    }
    if (!readToggles(store).pluginEnabled) return { ok: false, error: 'arrêté' }
    if (!sessionId) return { ok: false, error: 'session' }
    turn = advanceTurn(turn, 'capture')
    store.set('lastSubmit.text', phrase)
    store.set('lastSubmit.at', Date.now())
    try {
      const response = await fetch(`http://127.0.0.1:10369/api/sessions/${encodeURIComponent(sessionId)}/message`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: phrase }),
      })
      if (!response.ok) {
        turn = advanceTurn(turn, 'error')
        logger.info('Voice transcript rejected', { sessionId, chars: phrase.length, status: response.status })
        return { ok: false, status: response.status, text: phrase }
      }
      logger.info('Voice transcript sent', { sessionId, chars: phrase.length, status: response.status })
      return { ok: true, status: response.status, text: phrase }
    } catch (error) {
      turn = advanceTurn(turn, 'error')
      logger.warn('Voice transcript failed', { sessionId, error: String(error) })
      return { ok: false, error: 'echec', text: phrase }
    }
  })

  registry.registerRpc('voice.plugin', async (params) => {
    const settings = currentSettings(registry)
    const action = String(params.action ?? 'status')
    let service = { ok: true, output: '' }
    if (action === 'stop') {
      setPluginRunning(store, false)
      if (isLocalServiceUrl(settings.serviceUrl)) service = await runServiceAction('stop')
    } else if (action === 'start') {
      setPluginRunning(store, true)
      if (isLocalServiceUrl(settings.serviceUrl)) service = await runServiceAction('start')
    } else if (action === 'restart') {
      setPluginRunning(store, true)
      if (isLocalServiceUrl(settings.serviceUrl)) service = await runServiceAction('restart')
    }
    logger.info('Voice plugin power', { action, serviceOk: service.ok })
    return { action, ok: service.ok, output: service.output, ...readToggles(store) }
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
    const settings = effectiveSettings()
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
        silenceMs: settings.silenceMs,
        maxSeconds: settings.maxSeconds,
        sttEnabled: toggles.pluginEnabled && toggles.sttEnabled,
        ttsEnabled: toggles.pluginEnabled && toggles.ttsEnabled,
        conversation: toggles.pluginEnabled && toggles.conversation,
        pluginEnabled: toggles.pluginEnabled,
        echoTranscript: settings.echoTranscript,
        replyTailLines: settings.replyTailLines,
        wakeWordEnabled: settings.wakeWordEnabled,
      }),
      height: 68,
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
              fr: 'Bouton reconnaissance : la veille capte la phrase, l’affiche, la dit, puis l’envoie au modèle. Bouton synthèse : seules les dernières lignes de la réponse finale sont lues, sans code ni section pensée. Bouton arrêt : coupe le plugin, un second clic le relance.',
            },
            muted: true,
          },
        ],
      },
    ],
  })

  registry.registerHook('tool.completed', (payload: PluginHookPayload) => {
    const settings = currentSettings(registry)
    const toggles = readToggles(store)
    if (!canSpeakProgress(toggles.pluginEnabled, settings.progressNotes, toggles.ttsEnabled)) return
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
    const role = typeof data.role === 'string' ? data.role : ''
    if (role && role !== 'assistant') return
    if (!text || !readToggles(store).pluginEnabled) return
    const spoken = speechForReply(text, currentSettings(registry).replyTailLines)
    if (!spoken) return
    replyCursor += 1
    replyQueue.push({ id: replyCursor, text, spoken, at: Date.now() })
    while (replyQueue.length > 10) replyQueue.shift()
  })

  registry.registerHook('turn.completed', () => {
    recentActions.length = 0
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
      const toggles = readToggles(store)
      if (!toggles.pluginEnabled || !settings.readReplies || settings.readMode !== 'summary' || !toggles.ttsEnabled) {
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
