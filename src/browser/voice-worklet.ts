import { EchoCanceller, type ReferenceAudio } from './echo.js'

interface WorkletProcessor {
  readonly port: MessagePort
}

declare const AudioWorkletProcessor: {
  new (): WorkletProcessor
}
declare function registerProcessor(name: string, processor: new () => WorkletProcessor): void
declare const sampleRate: number
declare const currentTime: number

interface ReferenceMessage extends ReferenceAudio {
  type: 'reference'
}

class VoiceCaptureProcessor extends AudioWorkletProcessor {
  declare readonly port: MessagePort
  private buffer = new Float32Array(Math.max(128, Math.round(sampleRate / 10)))
  private offset = 0
  private frameStart = 0
  private enabled = true
  private readonly canceller = new EchoCanceller()

  constructor() {
    super()
    this.port.onmessage = (event: MessageEvent<ReferenceMessage | { type: string; id?: string; value?: boolean }>) => {
      const data = event.data
      if (data.type === 'reference') {
        this.canceller.setReference(data)
      } else if (data.type === 'clear-reference') {
        this.canceller.clearReference(data.id)
      } else if (data.type === 'enabled') {
        this.enabled = data.value !== false
        this.offset = 0
      } else if (data.type === 'reset') {
        this.offset = 0
        this.canceller.clearReference()
      }
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const output = outputs[0]
    if (output) {
      for (const channel of output) channel.fill(0)
    }
    const input = inputs[0]?.[0]
    if (!this.enabled || !input) return true
    for (let index = 0; index < input.length; index += 1) {
      if (this.offset === 0) this.frameStart = currentTime * 1000
      this.buffer[this.offset] = input[index]
      this.offset += 1
      if (this.offset < this.buffer.length) continue
      const result = this.canceller.process(this.buffer, this.frameStart / 1000 + this.buffer.length / sampleRate, sampleRate)
      const samples = result.samples
      this.port.postMessage({
        type: 'audio',
        samples,
        rms: result.rms,
        rawRms: result.rawRms,
        correlation: result.correlation,
        residualRatio: result.residualRatio,
        referenceActive: result.referenceActive,
        at: this.frameStart,
      }, [samples.buffer])
      this.offset = 0
    }
    return true
  }
}

registerProcessor('openfox-voice-capture', VoiceCaptureProcessor)
