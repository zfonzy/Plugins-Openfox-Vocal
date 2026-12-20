import { execFile } from 'node:child_process'

export interface VoiceToggles {
  sttEnabled: boolean
  ttsEnabled: boolean
  conversation: boolean
  pluginEnabled: boolean
}

export const DEFAULT_TOGGLES: VoiceToggles = {
  sttEnabled: true,
  ttsEnabled: true,
  conversation: true,
  pluginEnabled: true,
}

const STT_KEY = 'toggles.sttEnabled'
const TTS_KEY = 'toggles.ttsEnabled'
const CONVERSATION_KEY = 'toggles.conversation'
const PLUGIN_KEY = 'toggles.pluginEnabled'

export interface ToggleStore {
  get(key: string): unknown
  set(key: string, value: boolean): void
}

function storedFlag(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback
  if (value === false || value === 'false' || value === 0 || value === '0') return false
  return value === true || value === 'true' || value === 1 || value === '1'
}

export function readToggles(store: ToggleStore): VoiceToggles {
  return {
    sttEnabled: storedFlag(store.get(STT_KEY), DEFAULT_TOGGLES.sttEnabled),
    ttsEnabled: storedFlag(store.get(TTS_KEY), DEFAULT_TOGGLES.ttsEnabled),
    conversation: true,
    pluginEnabled: storedFlag(store.get(PLUGIN_KEY), DEFAULT_TOGGLES.pluginEnabled),
  }
}

export type ToggleTarget = 'stt' | 'tts' | 'conversation' | 'plugin'

export function writeToggle(store: ToggleStore, target: ToggleTarget, value: boolean): VoiceToggles {
  if (target === 'stt') store.set(STT_KEY, value)
  else if (target === 'tts') store.set(TTS_KEY, value)
  else if (target === 'plugin') store.set(PLUGIN_KEY, value)
  else store.set(CONVERSATION_KEY, value)
  return readToggles(store)
}

export function setPluginRunning(store: ToggleStore, running: boolean): VoiceToggles {
  return writeToggle(store, 'plugin', running)
}

export function toggleValue(toggles: VoiceToggles, target: ToggleTarget): boolean {
  if (target === 'stt') return toggles.sttEnabled
  if (target === 'tts') return toggles.ttsEnabled
  if (target === 'plugin') return toggles.pluginEnabled
  return toggles.conversation
}

export function recognitionOpen(toggles: VoiceToggles): boolean {
  return toggles.pluginEnabled && toggles.sttEnabled
}

export type ServiceAction = 'status' | 'start' | 'stop' | 'restart'

const UNIT = 'openfox-voice.service'

export function isLocalServiceUrl(serviceUrl: string): boolean {
  try {
    const url = new URL(serviceUrl)
    return ['127.0.0.1', 'localhost', '::1', '0.0.0.0'].includes(url.hostname)
  } catch {
    return false
  }
}

export function runServiceAction(action: ServiceAction, unit = UNIT, timeoutMs = 20000): Promise<{ ok: boolean; output: string }> {
  if (!['status', 'start', 'stop', 'restart'].includes(action)) {
    return Promise.resolve({ ok: false, output: `action inconnue: ${action}` })
  }
  const run = (systemctlAction: string) =>
    new Promise<{ ok: boolean; output: string }>((resolve) => {
      execFile(
        'systemctl',
        ['--user', systemctlAction, unit, '--no-pager', '--quiet'],
        { timeout: timeoutMs },
        (error, stdout, stderr) => {
          const output = `${stdout ?? ''}${stderr ?? ''}`.trim()
          if (error) {
            resolve({ ok: false, output: output || error.message })
            return
          }
          resolve({ ok: true, output })
        },
      )
    })

  if (action === 'start' || action === 'restart') {
    return run('reset-failed').then(() => run(action))
  }
  return run(action)
}

export function describeToggles(toggles: VoiceToggles): string {
  const stt = toggles.sttEnabled ? 'micro actif' : 'micro coupé'
  const tts = toggles.ttsEnabled ? 'voix active' : 'voix coupée'
  const conversation = toggles.conversation ? 'conversation active' : 'conversation coupée'
  const plugin = toggles.pluginEnabled ? 'plugin actif' : 'plugin arrêté'
  return `${stt}, ${tts}, ${conversation}, ${plugin}`
}
