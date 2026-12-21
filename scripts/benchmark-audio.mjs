import { performance } from 'node:perf_hooks'
import { EchoCanceller, signalRms } from '../src/browser/echo.ts'

const RATE = 16000
const FRAME = Number(process.env.AUDIO_FRAME_SAMPLES || 1600)
const FRAMES = 50

function tone(length, frequency, amplitude, phase = 0) {
  const samples = new Float32Array(length)
  for (let index = 0; index < length; index += 1) {
    const time = index / RATE
    samples[index] = amplitude * (
      Math.sin(2 * Math.PI * frequency * time + phase) +
      0.35 * Math.sin(2 * Math.PI * frequency * 2.03 * time + phase)
    )
  }
  return samples
}

function delayed(reference, at, delaySeconds, gain) {
  const output = new Float32Array(FRAME)
  const frameStart = at - FRAME / RATE
  for (let index = 0; index < output.length; index += 1) {
    const time = frameStart + index / RATE
    const referenceIndex = Math.floor((time - delaySeconds) * RATE)
    output[index] = gain * reference[referenceIndex]
  }
  return output
}

const reference = tone(RATE * 2, 145, 0.2)
const microphone = delayed(reference, 0.8, 0.07, 0.55)
const canceller = new EchoCanceller()
canceller.setReference({ id: 'benchmark', samples: reference, sampleRate: RATE, startTime: 0 })

for (let index = 0; index < 5; index += 1) canceller.process(microphone, 0.8, RATE)
const started = performance.now()
let residual = 0
for (let index = 0; index < FRAMES; index += 1) {
  const result = canceller.process(microphone, 0.8, RATE)
  residual = Math.max(residual, result.rms)
}
const elapsed = performance.now() - started
const result = {
  frames: FRAMES,
  totalMs: Number(elapsed.toFixed(2)),
  msPerFrame: Number((elapsed / FRAMES).toFixed(3)),
  frameBudgetMs: Number((FRAME / RATE * 1000).toFixed(1)),
  residualRms: Number(residual.toFixed(5)),
  inputRms: Number(signalRms(microphone).toFixed(5)),
}
console.log(JSON.stringify(result, null, 2))
if (result.msPerFrame > result.frameBudgetMs || result.residualRms > signalRms(microphone) * 0.08) process.exitCode = 1
