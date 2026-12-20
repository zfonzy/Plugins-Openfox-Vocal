import { describe, expect, it } from 'vitest'

import { sttRequestUrl } from '../src/browser/stt.js'

describe('sttRequestUrl', () => {
  it('preserves explicit languages', () => {
    expect(sttRequestUrl('http://127.0.0.1:8791/', 'fr')).toBe('http://127.0.0.1:8791/stt?language=fr')
    expect(sttRequestUrl('http://127.0.0.1:8791', 'en')).toBe('http://127.0.0.1:8791/stt?language=en')
  })

  it('maps auto to an empty value instead of French', () => {
    expect(sttRequestUrl('http://127.0.0.1:8791', 'auto')).toBe('http://127.0.0.1:8791/stt?language=')
    expect(sttRequestUrl('http://127.0.0.1:8791', ' AUTO ')).toBe('http://127.0.0.1:8791/stt?language=')
  })
})
