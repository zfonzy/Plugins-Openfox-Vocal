import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/settings.js'

const voice = readFileSync(new URL('../assets/voice.js', import.meta.url), 'utf8')
const conversation = readFileSync(new URL('../src/browser/conversation.ts', import.meta.url), 'utf8')

describe('low latency voice pipeline', () => {
  it('uses 450 ms endpointing, including for the former default', () => {
    expect(DEFAULT_SETTINGS.silenceMs).toBe(450)
    expect(normalizeSettings({}).silenceMs).toBe(450)
    expect(normalizeSettings({ silenceMs: 700 }).silenceMs).toBe(450)
    expect(conversation).toContain('options.silenceMs ?? 450')
  })

  it('polls replies every 300 ms and shortens sentence gaps', () => {
    expect(voice).toContain('setInterval(() => void pollReplies(), 300)')
    expect(voice).toContain('gapMs: 60')
    expect(voice).toContain('lookahead: 3')
  })

  it('allows 300 seconds of recording, including former defaults', () => {
    expect(DEFAULT_SETTINGS.maxSeconds).toBe(300)
    expect(normalizeSettings({}).maxSeconds).toBe(300)
    expect(normalizeSettings({ maxSeconds: 30 }).maxSeconds).toBe(300)
    expect(normalizeSettings({ maxSeconds: 90 }).maxSeconds).toBe(300)
    expect(normalizeSettings({ maxSeconds: 120 }).maxSeconds).toBe(300)
    expect(normalizeSettings({ maxSeconds: 200 }).maxSeconds).toBe(300)
    expect(voice).toContain("params.get('maxseconds') || '300'")
  })
})
