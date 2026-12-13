import { execFile } from 'node:child_process'

export interface VoiceToggles {
  sttEnabled: boolean
  ttsEnabled: boolean
}

export const DEFAULT_TOGGLES: VoiceToggles = {
  sttEnabled: true,
  ttsEnabled: true,
}

const STT_KEY = 'toggles.sttEnabled'
const TTS_KEY = 'toggles.ttsEnabled'

export interface ToggleStore {
  get(key: string): unknown
  set(key: string, value: boolean): void
}

export function readToggles(store: ToggleStore): VoiceToggles {
  const stt = store.get(STT_KEY)
  const tts = store.get(TTS_KEY)
  return {
    sttEnabled: stt === undefined || stt === null ? DEFAULT_TOGGLES.sttEnabled : stt === true || stt === 'true',
    ttsEnabled: tts === undefined || tts === null ? DEFAULT_TOGGLES.ttsEnabled : tts === true || tts === 'true',
  }
}

export function writeToggle(store: ToggleStore, target: 'stt' | 'tts', value: boolean): VoiceToggles {
  if (target === 'stt') store.set(STT_KEY, value)
  else store.set(TTS_KEY, value)
  return readToggles(store)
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
  return `${stt}, ${tts}`
}
