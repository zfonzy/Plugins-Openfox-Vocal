import { describe, expect, it } from 'vitest'

import { buildFrameUrl, fetchHealth } from '../src/service.js'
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
      voice: 'ff_siwis',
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
  })
})

describe('fetchHealth', () => {
  it('reports unreachable service without throwing', async () => {
    const health = await fetchHealth('http://127.0.0.1:1', 300)
    expect(health.ok).toBe(false)
    expect(health.reachable).toBe(false)
  })
})
