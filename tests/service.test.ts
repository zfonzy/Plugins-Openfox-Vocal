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
  it('applies the simplified defaults', () => {
    const settings = normalizeSettings({})
    expect(settings.serviceUrl).toBe('http://127.0.0.1:8791')
    expect(settings.assetBase).toBe('/api/plugins/openfox-voice/assets')
    expect(settings.readReplies).toBe(true)
    expect(settings.readCode).toBe(false)
    expect(settings).not.toHaveProperty('wakeWord')
    expect(settings).not.toHaveProperty('replyTailLines')
  })

  it('coerces strings and clamps numbers', () => {
    const settings = normalizeSettings({ readReplies: 'false', speed: 9, silenceMs: 10 })
    expect(settings.readReplies).toBe(false)
    expect(settings.speed).toBe(2)
    expect(settings.silenceMs).toBe(300)
  })

  it('normalizes legacy asset base paths', () => {
    expect(normalizeSettings({ assetBase: '/api/plugins/openfox-voice/assets/' }).assetBase).toBe('/api/plugins/openfox-voice/assets')
    expect(normalizeSettings({ assetBase: '/api/plugins/openfox-voice' }).assetBase).toBe('/api/plugins/openfox-voice/assets')
  })
})

describe('buildFrameUrl', () => {
  it('encodes the session and only the supported settings', () => {
    const url = buildFrameUrl({
      assetBase: '/api/plugins/openfox-voice/assets',
      sessionId: 'abc-123',
      serviceUrl: 'http://127.0.0.1:8791',
      language: 'fr',
      voice: 'piper-siwis',
      speed: 1,
      readReplies: true,
      readCode: false,
      hotkey: 'ctrl+shift+space',
      silenceMs: 700,
      maxSeconds: 30,
    })
    expect(url.startsWith('/api/plugins/openfox-voice/assets/assets/voice.html?')).toBe(true)
    const query = new URLSearchParams(url.split('?')[1])
    expect(query.get('session')).toBe('abc-123')
    expect(query.get('read')).toBe('1')
    expect(query.get('service')).toBe('http://127.0.0.1:8791')
    expect(query.has('fox')).toBe(false)
    expect(query.has('tail')).toBe(false)
    expect(query.has('autosend')).toBe(false)
  })
})

describe('voice turn cycle', () => {
  it('gives the microphone priority while waiting and speaking', () => {
    let turn = standbyTurn()
    expect(micLockVisible(turn)).toBe(false)
    expect(canAcceptTranscript(turn)).toBe(true)
    expect(canStartSynthesis(turn)).toBe(true)

    turn = advanceTurn(turn, 'capture')
    expect(turn.phase).toBe('processing')
    expect(micLockVisible(turn)).toBe(true)
    expect(canAcceptTranscript(turn)).toBe(false)
    expect(canStartSynthesis(turn)).toBe(false)

    turn = advanceTurn(turn, 'speak')
    expect(turn.phase).toBe('speaking')
    expect(turn.micOpen).toBe(true)
    expect(canAcceptTranscript(turn)).toBe(true)
    expect(canStartSynthesis(turn)).toBe(true)

    turn = advanceTurn(turn, 'stop')
    expect(turn).toEqual(standbyTurn())
    expect(micLockVisible(turn)).toBe(false)
  })

  it('returns to standby when the send fails', () => {
    const failed = advanceTurn(advanceTurn(standbyTurn(), 'capture'), 'error')
    expect(failed).toEqual(standbyTurn())
  })
})

describe('messagesFromSessionPayload', () => {
  it('reads final messages from the session API', () => {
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
