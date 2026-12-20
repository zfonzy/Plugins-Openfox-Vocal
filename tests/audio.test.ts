import { describe, expect, it } from 'vitest'

import { audioForStt, encodeWav, STT_SAMPLE_RATE } from '../src/browser/audio.js'

describe('audio helpers', () => {
  it('writes a mono PCM16 WAV header', async () => {
    const blob = encodeWav(new Float32Array([0, 0.5, -0.5, 1]))
    const view = new DataView(await blob.arrayBuffer())
    expect(blob.type).toBe('audio/wav')
    expect(view.byteLength).toBe(52)
    expect(view.getUint32(24, true)).toBe(STT_SAMPLE_RATE)
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint16(34, true)).toBe(16)
    expect(view.getInt16(44, true)).toBe(0)
  })

  it('resamples microphone audio to the STT rate', async () => {
    const input = new Float32Array(48000)
    input.fill(0.25)
    const blob = audioForStt(input, 48000)
    const view = new DataView(await blob.arrayBuffer())
    expect(view.byteLength).toBe(44 + 16000 * 2)
    expect(view.getUint32(24, true)).toBe(16000)
  })
})
