import { describe, expect, it } from 'vitest'

import { classifyUtterance, isNewUserTurn, SpeechDetector } from '../src/browser/conversation.js'

const RATE = 16000
const FRAME = 1600

function frame(rms: number, at: number, fill = rms) {
  const samples = new Float32Array(FRAME)
  samples.fill(fill)
  const actual = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length)
  return { samples, rms: actual || rms, at }
}

function silence(detector: SpeechDetector, start: number, count: number) {
  let last = detector.process(frame(0.001, start))
  let completed: Float32Array | null = last.completed
  let discarded = last.discarded
  let started = last.started
  for (let index = 1; index < count; index += 1) {
    last = detector.process(frame(0.001, start + index * 100))
    completed = completed ?? last.completed
    discarded = discarded || last.discarded
    started = started || last.started
  }
  return { ...last, completed, discarded, started }
}

describe('SpeechDetector', () => {
  it('does not emit audio while silence is monitored during speech playback', () => {
    const detector = new SpeechDetector({ sampleRate: RATE, silenceMs: 300 })
    detector.setPlaybackActive(true)
    const result = silence(detector, 0, 600)
    expect(result.completed).toBeNull()
    expect(result.started).toBe(false)
    expect(detector.capturing).toBe(false)
  })

  it('monitors sixty seconds of playback silence without emitting audio', () => {
    const detector = new SpeechDetector({ sampleRate: RATE, silenceMs: 300 })
    detector.setPlaybackActive(true)
    const result = silence(detector, 0, 600)
    expect(result.completed).toBeNull()
    expect(result.started).toBe(false)
  })

  it('starts on voice, keeps pre-roll and emits one utterance after silence', () => {
    const detector = new SpeechDetector({ sampleRate: RATE, silenceMs: 300, maxSeconds: 10 })
    silence(detector, 0, 15)
    const first = detector.process(frame(0.08, 1500))
    expect(first.started).toBe(true)
    detector.process(frame(0.07, 1600))
    detector.process(frame(0.06, 1700))
    detector.process(frame(0.05, 1800))
    const result = silence(detector, 1900, 5)
    expect(result.completed).not.toBeNull()
    expect(result.completed!.length).toBeGreaterThan(FRAME * 3)
    expect(detector.capturing).toBe(false)
    expect(detector.process(frame(0.001, 2500)).completed).toBeNull()
  })

  it('interrupts playback on the first sustained voice frame without a three-frame delay', () => {
    const detector = new SpeechDetector({ sampleRate: RATE, silenceMs: 300 })
    detector.setPlaybackActive(true)
    detector.process(frame(0.001, 0))
    const started = detector.process(frame(0.09, 100))
    expect(started.started).toBe(true)
    expect(detector.capturing).toBe(true)
  })

  it('does not include playback pre-roll in an interruption capture', () => {
    const detector = new SpeechDetector({ sampleRate: RATE, silenceMs: 200 })
    detector.setPlaybackActive(true)
    detector.process(frame(0.001, 0))
    const started = detector.process(frame(0.09, 100))
    expect(started.started).toBe(true)
    detector.process(frame(0.06, 200))
    const result = silence(detector, 300, 4)
    expect(result.completed).not.toBeNull()
    expect(result.completed!.length).toBeLessThan(FRAME * 6)
  })

  it('discards a short noise spike without emitting audio', () => {
    const detector = new SpeechDetector({ sampleRate: RATE, silenceMs: 100 })
    silence(detector, 0, 15)
    detector.process(frame(0.09, 1500))
    const result = silence(detector, 1600, 3)
    expect(result.completed).toBeNull()
    expect(result.discarded).toBe(true)
  })

  it('forces completion at the maximum duration', () => {
    const detector = new SpeechDetector({ sampleRate: RATE, silenceMs: 5000, maxSeconds: 1 })
    silence(detector, 0, 15)
    let result = detector.process(frame(0.08, 1500))
    let completed: Float32Array | null = result.completed
    for (let at = 1600; at <= 2600; at += 100) {
      result = detector.process(frame(0.07, at))
      completed = completed ?? result.completed
    }
    expect(completed).not.toBeNull()
  })
})

describe('classifyUtterance', () => {
  it('maps stop phrases to a voice-only command', () => {
    expect(classifyUtterance('Stop.')).toEqual({ action: 'stop', text: 'Stop.' })
    expect(classifyUtterance('Arrête de parler')).toEqual({ action: 'stop', text: 'Arrête de parler' })
    expect(classifyUtterance('Tais-toi !')).toEqual({ action: 'stop', text: 'Tais-toi !' })
  })

  it('maps every other non-empty phrase to a new request', () => {
    expect(classifyUtterance('Quelle heure est-il ?')).toEqual({
      action: 'reply',
      text: 'Quelle heure est-il ?',
    })
    expect(classifyUtterance('   ')).toEqual({ action: 'ignore', text: '' })
  })

  it('ignores fillers and non-speech transcription artifacts', () => {
    for (const text of ['Euh…', 'Mm-hmm.', 'Hmm.', 'Oh.', 'Ah.', 'Um', 'Uh', 'Sous-titres.', 'Merci.']) {
      expect(classifyUtterance(text)).toEqual({ action: 'ignore', text: '' })
    }
  })

  it('keeps real commands and questions made of short words', () => {
    expect(classifyUtterance('Stop.')).toEqual({ action: 'stop', text: 'Stop.' })
    expect(classifyUtterance('Oui.')).toEqual({ action: 'reply', text: 'Oui.' })
    expect(classifyUtterance('Non.')).toEqual({ action: 'reply', text: 'Non.' })
    expect(classifyUtterance('Vas-y.')).toEqual({ action: 'reply', text: 'Vas-y.' })
  })

  it('ignores unsupported scripts instead of sending accidental foreign text', () => {
    expect(classifyUtterance('Ну, стоп, стоп.')).toEqual({ action: 'ignore', text: '' })
    expect(classifyUtterance('Уан и Чи.')).toEqual({ action: 'ignore', text: '' })
    expect(classifyUtterance('Bonjour OpenFox.')).toEqual({ action: 'reply', text: 'Bonjour OpenFox.' })
  })
})

describe('isNewUserTurn', () => {
  it('unlocks synthesis only for a new user message after a spoken reply', () => {
    expect(isNewUserTurn(true, 'u1', 'u2')).toBe(true)
    expect(isNewUserTurn(true, 'u1', 'u1')).toBe(false)
    expect(isNewUserTurn(false, 'u1', 'u2')).toBe(false)
    expect(isNewUserTurn(true, '', 'u2')).toBe(false)
  })
})
