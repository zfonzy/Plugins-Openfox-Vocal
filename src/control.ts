import { execFile } from 'node:child_process'

export interface VoiceToggles {
  sttEnabled: boolean
  ttsEnabled: boolean
  conversation: boolean
}

export const DEFAULT_TOGGLES: VoiceToggles = {
  sttEnabled: true,
  ttsEnabled: true,
  conversation: true,
}

const STT_KEY = 'toggles.sttEnabled'
const TTS_KEY = 'toggles.ttsEnabled'
const CONVERSATION_KEY = 'toggles.conversation'

export interface ToggleStore {
  get(key: string): unknown
  set(key: string, value: boolean): void
}

export function readToggles(store: ToggleStore): VoiceToggles {
  const stt = store.get(STT_KEY)
  const tts = store.get(TTS_KEY)
  const conversation = store.get(CONVERSATION_KEY)
  return {
    sttEnabled: stt === undefined || stt === null ? DEFAULT_TOGGLES.sttEnabled : stt === true || stt === 'true',
    ttsEnabled: tts === undefined || tts === null ? DEFAULT_TOGGLES.ttsEnabled : tts === true || tts === 'true',
    conversation:
      conversation === undefined || conversation === null
        ? DEFAULT_TOGGLES.conversation
        : conversation === true || conversation === 'true',
  }
}

export type ToggleTarget = 'stt' | 'tts' | 'conversation'

export function writeToggle(store: ToggleStore, target: ToggleTarget, value: boolean): VoiceToggles {
  if (target === 'stt') store.set(STT_KEY, value)
  else if (target === 'tts') store.set(TTS_KEY, value)
  else store.set(CONVERSATION_KEY, value)
  return readToggles(store)
}

export function toggleValue(toggles: VoiceToggles, target: ToggleTarget): boolean {
  if (target === 'stt') return toggles.sttEnabled
  if (target === 'tts') return toggles.ttsEnabled
  return toggles.conversation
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
  return new Promise((resolve) => {
    execFile(
      'systemctl',
      ['--user', action, unit, '--no-pager', '--quiet'],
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
}

export function describeToggles(toggles: VoiceToggles): string {
  const stt = toggles.sttEnabled ? 'dictée active' : 'dictée coupée'
  const tts = toggles.ttsEnabled ? 'lecture active' : 'lecture coupée'
  const conversation = toggles.conversation ? 'conversation active' : 'conversation coupée'
  return `${stt}, ${tts}, ${conversation}`
}
