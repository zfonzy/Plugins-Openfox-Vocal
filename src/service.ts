export interface ServiceHealth {
  ok: boolean
  reachable: boolean
  ready?: boolean
  cuda?: boolean
  gpu?: string | null
  stt?: { model?: string; device?: string; ready?: boolean }
  tts?: { engine?: string; voice?: string; device?: string; ready?: boolean }
  version?: string
  lastError?: string | null
  error?: string
}

export async function fetchHealth(baseUrl: string, timeoutMs = 4000): Promise<ServiceHealth> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`, { signal: controller.signal })
    if (!response.ok) {
      return { ok: false, reachable: true, error: `HTTP ${response.status}` }
    }
    const payload = (await response.json()) as Record<string, unknown>
    return {
      ok: payload.ok === true,
      reachable: true,
      ready: payload.ready === true,
      cuda: payload.cuda === true,
      gpu: (payload.gpu as string | null) ?? null,
      stt: (payload.stt as ServiceHealth['stt']) ?? undefined,
      tts: (payload.tts as ServiceHealth['tts']) ?? undefined,
      version: (payload.version as string | undefined) ?? undefined,
      lastError: (payload.last_error as string | null) ?? null,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, reachable: false, error: message }
  } finally {
    clearTimeout(timer)
  }
}

export function buildFrameUrl(options: {
  assetBase: string
  sessionId: string
  serviceUrl: string
  language: string
  voice: string
  speed: number
  autoSend: boolean
  readReplies: boolean
  readMode: 'summary' | 'full'
  readCode: boolean
  progressNotes: boolean
  hotkey: string
  inputDevice?: string
  sensitivity?: number
  silenceMs: number
  maxSeconds: number
  sttEnabled?: boolean
  ttsEnabled?: boolean
  conversation?: boolean
  pluginEnabled?: boolean
  echoTranscript?: boolean
  replyTailLines?: number
  wakeWordEnabled?: boolean
}): string {
  const params = new URLSearchParams({
    session: options.sessionId,
    service: options.serviceUrl,
    language: options.language,
    voice: options.voice,
    speed: String(options.speed),
    autosend: options.autoSend ? '1' : '0',
    read: options.readReplies ? '1' : '0',
    readmode: options.readMode,
    readcode: options.readCode ? '1' : '0',
    progress: options.progressNotes ? '1' : '0',
    hotkey: options.hotkey,
    mic: options.inputDevice || '',
    sens: String(options.sensitivity ?? 1),
    silence: String(options.silenceMs),
    maxseconds: String(options.maxSeconds),
    stt: options.sttEnabled === false ? '0' : '1',
    tts: options.ttsEnabled === false ? '0' : '1',
    conv: options.conversation ? '1' : '0',
    plugin: options.pluginEnabled === false ? '0' : '1',
    echo: options.echoTranscript === false ? '0' : '1',
    tail: String(options.replyTailLines ?? 4),
    fox: options.wakeWordEnabled ? '1' : '0',
  })
  const base = options.assetBase.replace(/\/+$/, '')
  return `${base}/assets/voice.html?${params.toString()}`
}

export type VoiceTurnPhase = 'standby' | 'processing' | 'reply' | 'speaking'

export interface VoiceTurn {
  phase: VoiceTurnPhase
  micOpen: boolean
  synthesisAllowed: boolean
}

export type VoiceTurnEvent = 'capture' | 'reply' | 'speak' | 'speak-end' | 'stop' | 'error'

export function standbyTurn(): VoiceTurn {
  return { phase: 'standby', micOpen: true, synthesisAllowed: true }
}

export function advanceTurn(turn: VoiceTurn, event: VoiceTurnEvent): VoiceTurn {
  if (event === 'stop' || event === 'speak-end' || event === 'error') return standbyTurn()
  if (event === 'capture') return { phase: 'processing', micOpen: false, synthesisAllowed: true }
  if (event === 'reply') return { phase: 'reply', micOpen: false, synthesisAllowed: true }
  if (event === 'speak') return { phase: 'speaking', micOpen: false, synthesisAllowed: true }
  return turn
}

export function canAcceptTranscript(_turn: VoiceTurn): boolean {
  return true
}

export function canStartSynthesis(turn: VoiceTurn): boolean {
  return turn.synthesisAllowed
}

export function micLockVisible(turn: VoiceTurn): boolean {
  return !turn.micOpen
}

export function messagesFromSessionPayload(payload: unknown): Array<Record<string, unknown>> {
  if (!payload || typeof payload !== 'object') return []
  const record = payload as Record<string, unknown>
  if (Array.isArray(record.messages)) return record.messages as Array<Record<string, unknown>>
  const session = record.session
  if (session && typeof session === 'object' && Array.isArray((session as Record<string, unknown>).messages)) {
    return (session as { messages: Array<Record<string, unknown>> }).messages
  }
  return []
}
