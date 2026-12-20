import { describe, expect, it } from 'vitest'

import {
  advanceTurn,
  buildFrameUrl,
  canAcceptTranscript,
  canStartSynthesis,
  fetchHealth,
  messagesFromSessionPayload,
  micLockVisible,
  standbyTurn,
} from '../src/service.js'
import { DEFAULT_SETTINGS, normalizeBaseUrl, normalizeSettings } from '../src/settings.js'

describe('normalizeBaseUrl', () => {
  it('keeps valid http urls without trailing slash', () => {
    expect(normalizeBaseUrl('http://127.0.0.1:8791/')).toBe('http://127.0.0.1:8791')
  })

  it('rejects invalid protocols and garbage', () => {
    expect(normalizeBaseUrl('ftp://x')).toBe(DEFAULT_SETTINGS.serviceUrl)
    expect(normalizeBaseUrl('nope')).toBe(DEFAULT_SETTINGS.serviceUrl)
    expect(normalizeBaseUrl(undefined)).toBe(DEFAULT_SETTINGS.serviceUrl)
  })
})

describe('normalizeSettings', () => {
  it('applies defaults', () => {
    const settings = normalizeSettings({})
    expect(settings.serviceUrl).toBe('http://127.0.0.1:8791')
    expect(settings.readReplies).toBe(true)
    expect(settings.readMode).toBe('full')
    expect(settings.autoSend).toBe(true)
    expect(settings.wakeWordEnabled).toBe(false)
    expect(settings.wakeWord).toBe('fox')
  })

  it('coerces strings and clamps numbers', () => {
    const settings = normalizeSettings({ autoSend: 'false', speed: 9, silenceMs: 10, readMode: 'summary' })
    expect(settings.autoSend).toBe(false)
    expect(settings.speed).toBe(2)
    expect(settings.silenceMs).toBe(300)
    expect(settings.readMode).toBe('summary')
  })
})

describe('buildFrameUrl', () => {
  it('encodes the session and settings', () => {
    const url = buildFrameUrl({
      assetBase: '/api/plugins/openfox-voice/assets',
      sessionId: 'abc-123',
      serviceUrl: 'http://127.0.0.1:8791',
      language: 'fr',
      voice: 'piper-siwis',
      speed: 1,
      autoSend: true,
      readReplies: true,
      readMode: 'summary',
      readCode: false,
      progressNotes: true,
      hotkey: 'ctrl+shift+space',
      silenceMs: 900,
      maxSeconds: 60,
    })
    expect(url.startsWith('/api/plugins/openfox-voice/assets/assets/voice.html?')).toBe(true)
    const query = new URLSearchParams(url.split('?')[1])
    expect(query.get('session')).toBe('abc-123')
    expect(query.get('autosend')).toBe('1')
    expect(query.get('readmode')).toBe('summary')
    expect(query.get('service')).toBe('http://127.0.0.1:8791')
    expect(query.get('fox')).toBe('0')
  })
})

describe('voice turn cycle', () => {
  it('releases the lock when the reply starts and speaks with the mic closed', () => {
    let turn = standbyTurn()
    expect(micLockVisible(turn)).toBe(false)
    expect(canAcceptTranscript(turn)).toBe(true)
    expect(canStartSynthesis(turn)).toBe(true)

    turn = advanceTurn(turn, 'capture')
    expect(turn.phase).toBe('processing')
    expect(micLockVisible(turn)).toBe(true)
    expect(canAcceptTranscript(turn)).toBe(true)
    expect(canStartSynthesis(turn)).toBe(true)

    turn = advanceTurn(turn, 'reply')
    expect(turn.phase).toBe('reply')
    expect(canAcceptTranscript(turn)).toBe(true)
    expect(canStartSynthesis(turn)).toBe(true)
    expect(turn.micOpen).toBe(false)

    turn = advanceTurn(turn, 'speak')
    expect(turn.phase).toBe('speaking')
    expect(canStartSynthesis(turn)).toBe(true)
    expect(micLockVisible(turn)).toBe(true)

    turn = advanceTurn(turn, 'speak-end')
    expect(turn).toEqual(standbyTurn())
    expect(micLockVisible(turn)).toBe(false)
    expect(canAcceptTranscript(turn)).toBe(true)
  })

  it('returns to standby when the send fails', () => {
    const failed = advanceTurn(advanceTurn(standbyTurn(), 'capture'), 'error')
    expect(failed).toEqual(standbyTurn())
    expect(micLockVisible(failed)).toBe(false)
  })

  it('stop during speech reopens the microphone immediately', () => {
    const speaking = advanceTurn(advanceTurn(standbyTurn(), 'reply'), 'speak')
    const stopped = advanceTurn(speaking, 'stop')
    expect(speaking.phase).toBe('speaking')
    expect(stopped).toEqual(standbyTurn())
    expect(stopped.micOpen).toBe(true)
    expect(micLockVisible(stopped)).toBe(false)
  })
})

describe('messagesFromSessionPayload', () => {
  it('reads the assistant reply next to the empty session copy', () => {
    const messages = messagesFromSessionPayload({
      session: { id: 's', messages: [] },
      messages: [{ id: 'a1', role: 'assistant', content: 'Le fichier est corrigé.' }],
    })
    expect(messages).toHaveLength(1)
    expect(messages[0]?.role).toBe('assistant')
    expect(messages[0]?.content).toBe('Le fichier est corrigé.')
  })
})

describe('fetchHealth', () => {
  it('reports unreachable service without throwing', async () => {
    const health = await fetchHealth('http://127.0.0.1:1', 300)
    expect(health.ok).toBe(false)
    expect(health.reachable).toBe(false)
  })
})
