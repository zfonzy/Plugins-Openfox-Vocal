import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('../src/browser/voice-worklet.ts', import.meta.url), 'utf8')

describe('voice worklet output', () => {
  it('explicitly clears every output channel before processing microphone input', () => {
    expect(source).toContain('for (const output of outputs)')
    expect(source).toContain('channel.fill(0)')
  })
})
