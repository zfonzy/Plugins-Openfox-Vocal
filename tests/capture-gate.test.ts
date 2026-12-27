import { describe, expect, it } from 'vitest'

import { shouldAcceptUserOnset, shouldRejectEchoUtterance } from '../src/browser/capture-gate.js'

describe('capture gate', () => {
  it('does not accept an echo-only onset during synthesis', () => {
    expect(shouldAcceptUserOnset({
      resultStarted: true,
      capturing: true,
      userAccepted: false,
      userFrame: false,
      speaking: true,
    })).toBe(false)
  })

  it('accepts a user onset immediately during synthesis', () => {
    expect(shouldAcceptUserOnset({
      resultStarted: true,
      capturing: true,
      userAccepted: false,
      userFrame: true,
      speaking: true,
    })).toBe(true)
  })

  it('accepts a user frame arriving after an echo onset', () => {
    expect(shouldAcceptUserOnset({
      resultStarted: false,
      capturing: true,
      userAccepted: false,
      userFrame: true,
      speaking: true,
    })).toBe(true)
  })

  it('does not interrupt twice for the same utterance', () => {
    expect(shouldAcceptUserOnset({
      resultStarted: false,
      capturing: true,
      userAccepted: true,
      userFrame: true,
      speaking: true,
    })).toBe(false)
  })

  it('accepts a new onset while idle', () => {
    expect(shouldAcceptUserOnset({
      resultStarted: true,
      capturing: true,
      userAccepted: false,
      userFrame: true,
      speaking: false,
    })).toBe(true)
  })

  it('rejects an echo-only utterance before STT', () => {
    expect(shouldRejectEchoUtterance(true, false, true)).toBe(true)
  })

  it('allows an utterance containing a user frame', () => {
    expect(shouldRejectEchoUtterance(true, true, true)).toBe(false)
    expect(shouldRejectEchoUtterance(true, true, false)).toBe(false)
  })
})
