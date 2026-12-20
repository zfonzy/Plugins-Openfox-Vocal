import { describe, expect, it } from 'vitest'

import { cancelTtsEcho, classifyBargeIn, micHearsUser, residualHearsUser } from '../src/barge.js'

const RATE = 16000
const FRAME = 2048

function speech(count: number, f0: number, amp: number, seed: number): Float64Array {
  let state = seed
  const random = () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0xffffffff
  }
  const signal = new Float64Array(count)
  let phase = 0
  let drift = 0
  for (let index = 0; index < count; index += 1) {
    const time = index / RATE
    drift += (random() - 0.5) * 0.008
    const pitch = f0 * (1 + 0.04 * Math.sin(2 * Math.PI * 3.2 * time) + drift)
    phase += (2 * Math.PI * pitch) / RATE
    const envelope = 0.55 + 0.45 * Math.sin(2 * Math.PI * 2.4 * time + seed) ** 2
    let sample = 0
    const weights = [1, 0.55, 0.3, 0.18, 0.1]
    for (let harmonic = 1; harmonic <= weights.length; harmonic += 1) {
      sample += weights[harmonic - 1] * Math.sin(phase * harmonic)
    }
    sample += 0.04 * (random() * 2 - 1)
    signal[index] = sample * amp * envelope
  }
  return signal
}

function delayedEcho(history: Float64Array, delay: number, gain: number): Float64Array {
  const echo = new Float64Array(FRAME)
  const start = history.length - FRAME - delay
  for (let index = 0; index < FRAME; index += 1) echo[index] = gain * history[start + index]
  return echo
}

function level(samples: Float64Array): number {
  let sum = 0
  for (let index = 0; index < samples.length; index += 1) sum += samples[index] * samples[index]
  return Math.sqrt(sum / samples.length)
}

describe('classifyBargeIn', () => {
  it('stops the current message when the user asks to stop', () => {
    expect(classifyBargeIn('Arrête.')).toBe('stop')
    expect(classifyBargeIn('tais-toi')).toBe('stop')
    expect(classifyBargeIn('ça suffit')).toBe('stop')
  })

  it('resumes when the user only acknowledges', () => {
    expect(classifyBargeIn('oui')).toBe('resume')
    expect(classifyBargeIn("d'accord")).toBe('resume')
    expect(classifyBargeIn('continue')).toBe('resume')
    expect(classifyBargeIn('')).toBe('resume')
  })

  it('treats a new request or a topic change as a new reply', () => {
    expect(classifyBargeIn('Quelle heure est-il ?')).toBe('reply')
    expect(classifyBargeIn('Change de sujet, parle-moi de FreeCAD')).toBe('reply')
    expect(classifyBargeIn('Attends, ouvre le dossier')).toBe('reply')
  })
})

describe('micHearsUser', () => {
  it('ignores a microphone level that matches the TTS echo', () => {
    expect(micHearsUser(0.03, 0.08, 0.012, 0.4)).toBe(false)
  })

  it('detects the user when the microphone is clearly louder than the echo', () => {
    expect(micHearsUser(0.09, 0.08, 0.012, 0.4)).toBe(true)
  })

  it('detects the user while the TTS output is quiet', () => {
    expect(micHearsUser(0.03, 0.002, 0.012, 0.4)).toBe(true)
    expect(micHearsUser(0.004, 0.002, 0.012, 0.4)).toBe(false)
  })
})

describe('residualHearsUser', () => {
  it('rejects delayed TTS captured by the microphone', () => {
    const delay = Math.round(0.07 * RATE)
    const history = speech(FRAME + Math.round(0.22 * RATE) + 400, 145, 0.22, 3)
    const echo = delayedEcho(history, delay, 0.55)
    const cancelled = cancelTtsEcho(echo, history, RATE)
    expect(Math.abs(cancelled.lag - delay)).toBeLessThanOrEqual(1)
    expect(level(cancelled.residual)).toBeLessThan(0.004)
    expect(residualHearsUser(echo, history, RATE, 0.012)).toBe(false)
    expect(micHearsUser(level(echo), 0.08, 0.012, 0.2)).toBe(true)
  })

  it('keeps a real voice, including when it overlaps the TTS', () => {
    const delay = Math.round(0.07 * RATE)
    const history = speech(FRAME + Math.round(0.22 * RATE) + 400, 145, 0.22, 3)
    const voice = speech(FRAME, 190, 0.12, 9)
    expect(residualHearsUser(voice, history, RATE, 0.012)).toBe(true)
    const mixed = delayedEcho(history, delay, 0.42)
    for (let index = 0; index < FRAME; index += 1) mixed[index] += voice[index]
    expect(residualHearsUser(mixed, history, RATE, 0.012)).toBe(true)
  })
})
