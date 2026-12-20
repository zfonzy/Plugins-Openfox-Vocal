import { describe, expect, it } from 'vitest'

import { EchoCanceller, echoDominated, signalRms } from '../src/browser/echo.js'

const RATE = 16000
const FRAME = 1600

function tone(length: number, frequency: number, amplitude: number, phase = 0): Float32Array {
  const samples = new Float32Array(length)
  for (let index = 0; index < length; index += 1) {
    const time = index / RATE
    samples[index] = amplitude * (
      Math.sin(2 * Math.PI * frequency * time + phase) +
      0.35 * Math.sin(2 * Math.PI * frequency * 2.03 * time + phase)
    )
  }
  return samples
}

function delayed(reference: Float32Array, at: number, delaySeconds: number, gain: number, sampleRate = RATE): Float32Array {
  const output = new Float32Array(Math.round((FRAME * sampleRate) / RATE))
  const frameStart = at - FRAME / RATE
  for (let index = 0; index < output.length; index += 1) {
    const time = frameStart + index / sampleRate
    const referenceIndex = Math.floor((time - delaySeconds) * RATE)
    output[index] = gain * reference[referenceIndex]
  }
  return output
}

describe('EchoCanceller', () => {
  it('passes microphone audio through when no reference is playing', () => {
    const canceller = new EchoCanceller()
    const mic = tone(FRAME, 190, 0.1)
    const result = canceller.process(mic, 0.5)
    expect(result.referenceActive).toBe(false)
    expect(result.samples).toEqual(mic)
    expect(result.rms).toBe(signalRms(mic))
  })

  it('cancels a delayed and amplified TTS reference', () => {
    const reference = tone(RATE * 2, 145, 0.2)
    const mic = delayed(reference, 0.8, 0.07, 0.55)
    const canceller = new EchoCanceller()
    canceller.setReference({ id: 'sentence-1', samples: reference, sampleRate: RATE, startTime: 0 })
    const result = canceller.process(mic, 0.8, RATE)
    expect(result.referenceActive).toBe(true)
    expect(result.correlation).toBeGreaterThan(0.95)
    expect(echoDominated(result)).toBe(true)
    expect(result.rms).toBeLessThan(signalRms(mic) * 0.08)
  })

  it('keeps the residual of a user speaking over the TTS', () => {
    const reference = tone(RATE * 2, 145, 0.2)
    const echo = delayed(reference, 0.8, 0.07, 0.45)
    const voice = tone(FRAME, 230, 0.12, 0.7)
    const mic = echo.map((value, index) => value + voice[index])
    const canceller = new EchoCanceller()
    canceller.setReference({ id: 'sentence-1', samples: reference, sampleRate: RATE, startTime: 0 })
    const result = canceller.process(mic, 0.8, RATE)
    expect(echoDominated(result)).toBe(false)
    expect(result.rms).toBeGreaterThan(0.04)
    expect(result.rms).toBeLessThan(signalRms(mic))
  })

  it('cancels TTS when microphone and reference sample rates differ', () => {
    const reference = tone(RATE * 2, 145, 0.2)
    const mic = delayed(reference, 0.8, 0.07, 0.55, 48000)
    const canceller = new EchoCanceller()
    canceller.setReference({ id: 'sentence-1', samples: reference, sampleRate: RATE, startTime: 0 })
    const result = canceller.process(mic, 0.8, 48000)
    expect(result.referenceActive).toBe(true)
    expect(result.rms).toBeLessThan(signalRms(mic) * 0.12)
  })

  it('keeps cancelling echo across repeated frames without lag drift', () => {
    const reference = tone(RATE * 2, 145, 0.2)
    const mic = delayed(reference, 0.8, 0.07, 0.55)
    const canceller = new EchoCanceller()
    canceller.setReference({ id: 'sentence-1', samples: reference, sampleRate: RATE, startTime: 0 })
    for (let index = 0; index < 50; index += 1) {
      const result = canceller.process(mic, 0.8, RATE)
      expect(result.referenceActive).toBe(true)
      expect(result.correlation).toBeGreaterThan(0.95)
      expect(result.rms).toBeLessThan(signalRms(mic) * 0.08)
    }
  })

  it('clears only the matching reference', () => {
    const reference = tone(RATE, 145, 0.2)
    const canceller = new EchoCanceller()
    canceller.setReference({ id: 'new', samples: reference, sampleRate: RATE, startTime: 0 })
    canceller.clearReference('old')
    expect(canceller.process(tone(FRAME, 145, 0.1), 0.2, RATE).referenceActive).toBe(true)
    canceller.clearReference('new')
    expect(canceller.process(tone(FRAME, 145, 0.1), 0.2, RATE).referenceActive).toBe(false)
  })
})
