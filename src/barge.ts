import { normalizeForMatch } from './spoken.js'

export type BargeAction = 'stop' | 'resume' | 'reply'

const STOP_PHRASE =
  /^(arrete|arrete toi|arrete de parler|arretez|stop|stoppe|tais toi|silence|coupe|coupe la parole|assez|ca suffit|chut|n en dis pas plus|shut up|be quiet)$/

const RESUME_PHRASE =
  /^(oui|ouais|ok|okay|d accord|mm|mmm|mmh|hmm|hum|ah|euh|continue|vas y|je t ecoute|go on|uh huh|hein|ouais ouais)$/

const MAX_ECHO_LAG_S = 0.22
const RESIDUAL_RATIO = 0.38

function rms(samples: ArrayLike<number>): number {
  if (!samples.length) return 0
  let sum = 0
  for (let index = 0; index < samples.length; index += 1) sum += samples[index] * samples[index]
  return Math.sqrt(sum / samples.length)
}

export function cancelTtsEcho(
  mic: ArrayLike<number>,
  tts: ArrayLike<number>,
  sampleRate: number,
): { residual: Float64Array; lag: number; gain: number } {
  const count = mic.length
  const residual = new Float64Array(count)
  for (let index = 0; index < count; index += 1) residual[index] = mic[index]
  if (count === 0) return { residual, lag: 0, gain: 0 }

  const maxLag = Math.max(0, Math.floor(MAX_ECHO_LAG_S * Math.max(1, sampleRate)))
  let bestError = Number.POSITIVE_INFINITY
  let bestLag = 0
  let bestGain = 0
  let bestResidual = residual

  const consider = (lag: number) => {
    if (tts.length < count + lag) return
    const start = tts.length - count - lag
    let dot = 0
    let refEnergy = 0
    for (let index = 0; index < count; index += 1) {
      const ref = tts[start + index]
      dot += mic[index] * ref
      refEnergy += ref * ref
    }
    const gain = Math.min(2, Math.max(0, dot / (refEnergy + 1e-12)))
    const next = new Float64Array(count)
    let error = 0
    for (let index = 0; index < count; index += 1) {
      const value = mic[index] - gain * tts[start + index]
      next[index] = value
      error += value * value
    }
    error = Math.sqrt(error / count)
    if (error < bestError) {
      bestError = error
      bestLag = lag
      bestGain = gain
      bestResidual = next
    }
  }

  const step = maxLag > 32 ? 4 : 1
  for (let lag = 0; lag <= maxLag; lag += step) consider(lag)
  if (step > 1) {
    const from = Math.max(0, bestLag - step)
    const to = Math.min(maxLag, bestLag + step)
    for (let lag = from; lag <= to; lag += 1) consider(lag)
  }
  return { residual: bestResidual, lag: bestLag, gain: bestGain }
}

export function residualHearsUser(
  mic: ArrayLike<number>,
  tts: ArrayLike<number>,
  sampleRate = 16000,
  noiseFloor = 0.012,
): boolean {
  const micLevel = rms(mic)
  const floor = Math.max(0, noiseFloor)
  if (micLevel < Math.max(floor * 1.4, 0.008)) return false
  if (!tts.length || rms(tts) < 0.008) return micLevel > Math.max(floor * 1.6, 0.01)
  const cancelled = cancelTtsEcho(mic, tts, sampleRate)
  const residualLevel = rms(cancelled.residual)
  const threshold = Math.max(floor * 2.2, 0.012)
  return residualLevel > threshold && residualLevel > micLevel * RESIDUAL_RATIO
}

export function micHearsUser(micRms: number, ttsRms: number, noiseFloor: number, echoGain: number): boolean {
  const mic = Math.max(0, micRms)
  const tts = Math.max(0, ttsRms)
  const floor = Math.max(0, noiseFloor)
  const gain = Math.min(1.5, Math.max(0.05, echoGain))
  if (tts < 0.008) return mic > Math.max(floor * 1.6, 0.01)
  const echo = tts * gain
  return mic > Math.max(floor * 1.8, 0.012, echo * 1.55 + 0.008)
}

export function classifyBargeIn(text: string): BargeAction {
  const phrase = normalizeForMatch(text).replace(/[.!?]+$/g, '').trim()
  if (!phrase || phrase.length < 2) return 'resume'
  if (STOP_PHRASE.test(phrase)) return 'stop'
  if (RESUME_PHRASE.test(phrase)) return 'resume'
  return 'reply'
}
