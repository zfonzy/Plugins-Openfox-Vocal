import { describe, expect, it } from 'vitest'

import {
  DEFAULT_TOGGLES,
  describeToggles,
  isLocalServiceUrl,
  readToggles,
  recognitionOpen,
  toggleValue,
  writeToggle,
} from '../src/control.js'

function memoryStore(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial))
  return {
    data,
    get: (key: string) => data.get(key),
    set: (key: string, value: boolean) => {
      data.set(key, value)
    },
  }
}

describe('readToggles', () => {
  it('defaults to enabled', () => {
    expect(readToggles(memoryStore())).toEqual(DEFAULT_TOGGLES)
  })

  it('reads stored booleans and strings', () => {
    expect(readToggles(memoryStore({ 'toggles.sttEnabled': false, 'toggles.ttsEnabled': 'true' }))).toEqual({
      sttEnabled: false,
      ttsEnabled: true,
      conversation: true,
      pluginEnabled: true,
    })
  })
})

describe('writeToggle', () => {
  it('persists the requested module only', () => {
    const store = memoryStore()
    const toggles = writeToggle(store, 'tts', false)
    expect(toggles).toEqual({ sttEnabled: true, ttsEnabled: false, conversation: true, pluginEnabled: true })
    expect(store.data.get('toggles.ttsEnabled')).toBe(false)
    expect(store.data.get('toggles.sttEnabled')).toBeUndefined()
  })
})

describe('conversation toggle', () => {
  it('is always active (single conversation mode)', () => {
    const store = memoryStore()
    expect(readToggles(store).conversation).toBe(true)
    const toggles = writeToggle(store, 'conversation', false)
    expect(toggles.conversation).toBe(true)
    expect(toggleValue(toggles, 'conversation')).toBe(true)
  })
})

describe('isLocalServiceUrl', () => {
  it('accepts loopback hosts', () => {
    expect(isLocalServiceUrl('http://127.0.0.1:8791')).toBe(true)
    expect(isLocalServiceUrl('http://localhost:8791')).toBe(true)
  })

  it('rejects remote hosts and garbage', () => {
    expect(isLocalServiceUrl('http://10.0.0.5:8791')).toBe(false)
    expect(isLocalServiceUrl('nope')).toBe(false)
  })
})

describe('recognitionOpen', () => {
  it('closes recognition when the plugin or the microphone is off', () => {
    expect(recognitionOpen({ ...DEFAULT_TOGGLES })).toBe(true)
    expect(recognitionOpen({ ...DEFAULT_TOGGLES, pluginEnabled: false })).toBe(false)
    expect(recognitionOpen({ ...DEFAULT_TOGGLES, sttEnabled: false })).toBe(false)
  })
})

describe('describeToggles', () => {
  it('summarizes the state in French', () => {
    expect(describeToggles({ sttEnabled: true, ttsEnabled: false, conversation: true, pluginEnabled: true })).toBe(
      'micro actif, voix coupée, conversation active, plugin actif',
    )
  })
})
