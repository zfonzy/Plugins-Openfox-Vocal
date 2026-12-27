export interface ReferenceAudio {
  id: string
  samples: Float32Array
  sampleRate: number
  startTime: number
  offset?: number
}

export interface EchoFrame {
  samples: Float32Array
  rms: number
  rawRms: number
  correlation: number
  residualRatio: number
  referenceActive: boolean
}

interface StoredReference extends ReferenceAudio {
  analysis: Float32Array
}

const ANALYSIS_RATE = 8000
const MAX_LAG_SECONDS = 0.35
const COARSE_STEP = 8
const REFINE_RADIUS = 12

export function signalRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let index = 0; index < samples.length; index += 1) sum += samples[index] * samples[index]
  return Math.sqrt(sum / samples.length)
}

export function resampleLinear(samples: Float32Array, sourceRate: number, targetRate: number): Float32Array {
  if (sourceRate === targetRate || samples.length === 0) return samples.slice()
  const length = Math.max(1, Math.round((samples.length * targetRate) / sourceRate))
  const output = new Float32Array(length)
  const ratio = sourceRate / targetRate
  for (let index = 0; index < length; index += 1) {
    const position = index * ratio
    const left = Math.min(samples.length - 1, Math.floor(position))
    const right = Math.min(samples.length - 1, left + 1)
    const fraction = position - left
    output[index] = samples[left] * (1 - fraction) + samples[right] * fraction
  }
  return output
}

export function echoDominated(frame: Pick<EchoFrame, 'correlation' | 'residualRatio' | 'referenceActive'>): boolean {
  return frame.referenceActive && frame.correlation >= 0.55 && frame.residualRatio <= 0.5
}

export function isUserAudioFrame(
  frame: Pick<EchoFrame, 'correlation' | 'residualRatio' | 'referenceActive' | 'rms' | 'rawRms'>,
  speaking: boolean,
): boolean {
  if (!speaking || !frame.referenceActive) return true
  if (!echoDominated(frame)) return true
  return frame.rms > frame.rawRms * 0.55
}

export class EchoCanceller {
  private reference: StoredReference | null = null
  private estimatedLag = 0
  private hasEstimatedLag = false

  setReference(reference: ReferenceAudio): void {
    this.reference = {
      ...reference,
      samples: reference.samples.slice(),
      analysis: resampleLinear(reference.samples, reference.sampleRate, ANALYSIS_RATE),
    }
  }

  clearReference(id?: string): void {
    if (!id || this.reference?.id === id) {
      this.reference = null
      this.estimatedLag = 0
      this.hasEstimatedLag = false
    }
  }

  process(samples: Float32Array, frameEndSeconds: number, inputRate = ANALYSIS_RATE): EchoFrame {
    const rawRms = signalRms(samples)
    const reference = this.reference
    if (!reference || samples.length === 0 || rawRms < 0.0001) {
      return emptyResult(samples, rawRms)
    }

    const mic = resampleLinear(samples, inputRate, ANALYSIS_RATE)
    const micEnergy = energy(mic)
    if (mic.length === 0 || micEnergy < 1e-12) return emptyResult(samples, rawRms)

    const frameDuration = mic.length / ANALYSIS_RATE
    const frameStartSeconds = frameEndSeconds - frameDuration
    const playheadAtStart = frameStartSeconds - reference.startTime + (reference.offset ?? 0)
    const expectedStart = Math.floor(playheadAtStart * ANALYSIS_RATE)
    const maxLag = Math.min(
      Math.floor(MAX_LAG_SECONDS * ANALYSIS_RATE),
      Math.max(0, expectedStart),
      Math.max(0, reference.analysis.length - expectedStart - mic.length),
    )
    let best = {
      lag: 0,
      gain: 0,
      correlation: 0,
      residualRatio: 1,
      score: Number.POSITIVE_INFINITY,
    }
    const residual = new Float32Array(mic.length)

    const consider = (lag: number): void => {
      const start = expectedStart - lag
      if (start < 0 || start + mic.length > reference.analysis.length) return
      let dot = 0
      let referenceEnergy = 0
      for (let index = 0; index < mic.length; index += 1) {
        const value = reference.analysis[start + index]
        dot += mic[index] * value
        referenceEnergy += value * value
      }
      if (referenceEnergy < 1e-12) return
      const gain = Math.min(2, Math.max(0, dot / referenceEnergy))
      let residualEnergy = 0
      for (let index = 0; index < mic.length; index += 1) {
        const value = mic[index] - gain * reference.analysis[start + index]
        residual[index] = value
        residualEnergy += value * value
      }
      const correlation = dot / Math.sqrt(micEnergy * referenceEnergy)
      const residualRatio = residualEnergy / micEnergy
      const score = residualRatio - correlation * 0.05
      if (score < best.score) best = { lag, gain, correlation, residualRatio, score }
    }

    const searchCenter = this.hasEstimatedLag ? this.estimatedLag : 0
    const searchRadius = this.hasEstimatedLag ? REFINE_RADIUS * 2 : maxLag
    const searchFrom = Math.max(0, searchCenter - searchRadius)
    const searchTo = Math.min(maxLag, searchCenter + searchRadius)
    for (let lag = searchFrom; lag <= searchTo; lag += COARSE_STEP) consider(lag)
    const from = Math.max(searchFrom, best.lag - REFINE_RADIUS)
    const to = Math.min(searchTo, best.lag + REFINE_RADIUS)
    for (let lag = from; lag <= to; lag += 1) {
      if (lag % COARSE_STEP !== 0) consider(lag)
    }
    consider(best.lag)

    if (best.correlation < 0.25) return emptyResult(samples, rawRms, best.correlation, best.residualRatio)
    this.estimatedLag = best.lag
    this.hasEstimatedLag = true
    const start = expectedStart - best.lag
    for (let index = 0; index < mic.length; index += 1) {
      residual[index] = mic[index] - best.gain * reference.analysis[start + index]
    }
    const cleanedAnalysis = residual
    const cleaned = resampleLinear(cleanedAnalysis, ANALYSIS_RATE, inputRate)
    if (cleaned.length !== samples.length) {
      const resized = new Float32Array(samples.length)
      resized.set(cleaned.subarray(0, Math.min(cleaned.length, resized.length)))
      return {
        samples: resized,
        rms: signalRms(resized),
        rawRms,
        correlation: Math.max(0, best.correlation),
        residualRatio: best.residualRatio,
        referenceActive: true,
      }
    }
    return {
      samples: cleaned,
      rms: signalRms(cleaned),
      rawRms,
      correlation: Math.max(0, best.correlation),
      residualRatio: best.residualRatio,
      referenceActive: true,
    }
  }
}

function energy(samples: Float32Array): number {
  let sum = 0
  for (let index = 0; index < samples.length; index += 1) sum += samples[index] * samples[index]
  return sum
}

function emptyResult(samples: Float32Array, rawRms: number, correlation = 0, residualRatio = 1): EchoFrame {
  return {
    samples: samples.slice(),
    rms: rawRms,
    rawRms,
    correlation,
    residualRatio,
    referenceActive: false,
  }
}
