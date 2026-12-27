export interface AudioFrame {
  samples: Float32Array
  rms?: number
  at: number
}

export interface DetectorResult {
  started: boolean
  completed: Float32Array | null
  discarded: boolean
  capturing: boolean
  level: number
}

export interface DetectorOptions {
  sampleRate: number
  silenceMs?: number
  maxSeconds?: number
  sensitivity?: number
  minSpeechMs?: number
  preRollMs?: number
  playbackVoiceFrames?: number
}

export type UtteranceAction = 'stop' | 'reply' | 'ignore'

export interface ClassifiedUtterance {
  action: UtteranceAction
  text: string
}

const STOP_PHRASES = new Set([
  'arrete',
  'arrete toi',
  'arrete de parler',
  'arretez',
  'stop',
  'stoppe',
  'tais toi',
  'silence',
  'coupe',
  'coupe la parole',
  'assez',
  'ca suffit',
  'chut',
  'shut up',
  'be quiet',
])

export function normalizeUtterance(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function classifyUtterance(text: string): ClassifiedUtterance {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return { action: 'ignore', text: '' }
  if (/[\u0400-\u052F\u1C80-\u1C8F\u2DE0-\u2DFF\uA640-\uA69F\u3040-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF66-\uFF9D\u{20000}-\u{2FA1F}]/u.test(clean)) return { action: 'ignore', text: '' }
  const normalized = normalizeUtterance(clean)
  if (STOP_PHRASES.has(normalized)) return { action: 'stop', text: clean }
  return { action: 'reply', text: clean }
}

function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let index = 0; index < samples.length; index += 1) sum += samples[index] * samples[index]
  return Math.sqrt(sum / samples.length)
}

function concat(frames: Float32Array[]): Float32Array {
  const length = frames.reduce((total, frame) => total + frame.length, 0)
  const output = new Float32Array(length)
  let offset = 0
  for (const frame of frames) {
    output.set(frame, offset)
    offset += frame.length
  }
  return output
}

export class SpeechDetector {
  readonly sampleRate: number
  readonly silenceMs: number
  readonly maxSeconds: number
  readonly sensitivity: number
  readonly minSpeechMs: number
  readonly preRollMs: number
  readonly playbackVoiceFrames: number
  capturing = false
  private playbackActive = false
  private playbackFrames = 0
  private noiseFloor = 0.006
  private peak = 0
  private startedAt = 0
  private lastVoiceAt = 0
  private voicedMs = 0
  private frames: Float32Array[] = []
  private ring: Array<{ samples: Float32Array; at: number }> = []

  constructor(options: DetectorOptions) {
    this.sampleRate = options.sampleRate
    this.silenceMs = options.silenceMs ?? 450
    this.maxSeconds = options.maxSeconds ?? 90
    this.sensitivity = options.sensitivity ?? 1
    this.minSpeechMs = options.minSpeechMs ?? 180
    this.preRollMs = options.preRollMs ?? 300
    this.playbackVoiceFrames = options.playbackVoiceFrames ?? 3
  }

  setPlaybackActive(active: boolean): void {
    this.playbackActive = active
    this.playbackFrames = 0
    if (active && !this.capturing) {
      this.ring = []
      this.frames = []
    }
  }

  reset(): void {
    this.capturing = false
    this.playbackFrames = 0
    this.peak = 0
    this.voicedMs = 0
    this.frames = []
    this.ring = []
  }

  process(frame: AudioFrame): DetectorResult {
    const samples = frame.samples
    const level = Number.isFinite(frame.rms) ? Math.max(0, frame.rms!) : rms(samples)
    const at = frame.at
    const result: DetectorResult = {
      started: false,
      completed: null,
      discarded: false,
      capturing: this.capturing,
      level,
    }
    if (samples.length === 0) return result

    if (!this.capturing) {
      this.updateNoiseFloor(level)
      const threshold = this.voiceThreshold()
      if (level <= threshold) {
        this.playbackFrames = 0
        if (!this.playbackActive) this.pushRing(samples, at)
        return result
      }

      if (this.playbackActive) {
        this.playbackFrames += 1
        if (this.playbackFrames < this.playbackVoiceFrames) return result
      }

      this.capturing = true
      this.startedAt = at
      this.lastVoiceAt = at
      this.voicedMs = (samples.length / this.sampleRate) * 1000
      this.peak = level
      this.frames = this.playbackActive ? [] : this.ring.map((entry) => entry.samples)
      this.frames.push(samples)
      this.ring = []
      this.playbackActive = false
      this.playbackFrames = 0
      result.started = true
      result.capturing = true
      return result
    }

    this.frames.push(samples)
    const threshold = this.voiceThreshold()
    const silenceThreshold = Math.max(this.noiseFloor * 1.35, this.peak * 0.1, 0.004)
    if (level > threshold) {
      this.lastVoiceAt = at
      this.peak = Math.max(this.peak, level)
      this.voicedMs += (samples.length / this.sampleRate) * 1000
    }

    const silentFor = at - this.lastVoiceAt
    const tooLong = at - this.startedAt >= this.maxSeconds * 1000
    const ended = tooLong || (silentFor >= this.silenceMs && level < silenceThreshold)
    if (!ended) {
      result.capturing = true
      return result
    }

    const audio = concat(this.frames)
    const longEnough = this.voicedMs >= this.minSpeechMs && this.frames.length >= 2
    this.reset()
    if (longEnough) result.completed = audio
    else result.discarded = true
    result.capturing = false
    return result
  }

  private voiceThreshold(): number {
    const playbackBoost = this.playbackActive ? 1.35 : 1
    return Math.max(0.008, this.noiseFloor * 2.1 * this.sensitivity * playbackBoost)
  }

  private updateNoiseFloor(level: number): void {
    if (level > this.voiceThreshold()) return
    const target = Math.min(0.025, Math.max(0.002, level))
    this.noiseFloor = this.noiseFloor * 0.94 + target * 0.06
  }

  private pushRing(samples: Float32Array, at: number): void {
    this.ring.push({ samples, at })
    const cutoff = at - this.preRollMs
    while (this.ring.length > 0 && this.ring[0].at < cutoff) this.ring.shift()
  }
}
