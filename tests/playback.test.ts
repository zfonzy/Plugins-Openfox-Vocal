import { describe, expect, it } from 'vitest'

import { SpeechQueue, type PlayResult, type SpeechQueueEvent } from '../src/browser/playback.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function harness() {
  const events: SpeechQueueEvent<string>[] = []
  const prepared: string[] = []
  const played: string[] = []
  const playGates = new Map<string, ReturnType<typeof deferred<PlayResult>>>()
  const prepareGates = new Map<string, ReturnType<typeof deferred<string>>>()
  const queue = new SpeechQueue<string>({
    prepare: (text) => {
      prepared.push(text)
      const gate = deferred<string>()
      prepareGates.set(text, gate)
      return gate.promise
    },
    play: (text) => {
      played.push(text)
      const gate = deferred<PlayResult>()
      playGates.set(text, gate)
      return gate.promise
    },
    onEvent: (event) => events.push(event),
  })
  return { queue, events, prepared, played, playGates, prepareGates }
}

async function flush() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('SpeechQueue', () => {
  it('prepares the next sentence while the current sentence is playing', async () => {
    const h = harness()
    h.queue.enqueueMany(['Première.', 'Deuxième.', 'Troisième.'])
    await flush()
    expect(h.prepared).toEqual(['Première.', 'Deuxième.', 'Troisième.'])
    h.prepareGates.get('Première.')!.resolve('audio-1')
    h.prepareGates.get('Deuxième.')!.resolve('audio-2')
    await flush()
    expect(h.played).toEqual(['Première.'])
    expect(h.prepared).toEqual(['Première.', 'Deuxième.', 'Troisième.'])
    h.prepareGates.get('Troisième.')!.resolve('audio-3')
    h.playGates.get('Première.')!.resolve('ended')
    await flush()
    expect(h.played).toEqual(['Première.', 'Deuxième.'])
    expect(h.prepared).toContain('Troisième.')
    h.queue.cancel()
  })

  it('does not play a prepared sentence after cancellation', async () => {
    const h = harness()
    h.queue.enqueueMany(['Ancienne.'])
    await flush()
    h.queue.cancel('user')
    h.prepareGates.get('Ancienne.')!.resolve('audio')
    await flush()
    expect(h.played).toEqual([])
    expect(h.events.some((event) => event.type === 'stale')).toBe(true)
  })

  it('ignores a stale ended event after a new utterance is queued', async () => {
    const h = harness()
    h.queue.enqueueMany(['Ancienne.'])
    await flush()
    h.prepareGates.get('Ancienne.')!.resolve('audio-old')
    await flush()
    expect(h.played).toEqual(['Ancienne.'])
    h.queue.cancel('user')
    h.queue.enqueueMany(['Nouvelle.'])
    await flush()
    h.playGates.get('Ancienne.')!.resolve('ended')
    h.prepareGates.get('Nouvelle.')!.resolve('audio-new')
    await flush()
    expect(h.played).toEqual(['Ancienne.', 'Nouvelle.'])
    expect(h.events.filter((event) => event.type === 'play-start').map((event) => event.text)).toEqual([
      'Ancienne.',
      'Nouvelle.',
    ])
    h.queue.cancel()
  })

  it('skips only a failed sentence and continues with the next one', async () => {
    const h = harness()
    h.queue.enqueueMany(['Première.', 'Deuxième.'])
    await flush()
    h.prepareGates.get('Première.')!.resolve('audio-1')
    h.prepareGates.get('Deuxième.')!.resolve('audio-2')
    await flush()
    h.playGates.get('Première.')!.resolve('failed')
    await flush()
    expect(h.played).toEqual(['Première.', 'Deuxième.'])
    expect(h.events.some((event) => event.type === 'play-failed' && event.text === 'Première.')).toBe(true)
    h.queue.cancel()
  })

  it('appends new sentences without cancelling active playback', async () => {
    const h = harness()
    h.queue.enqueueMany(['Première.'])
    await flush()
    h.prepareGates.get('Première.')!.resolve('audio-1')
    await flush()
    expect(h.played).toEqual(['Première.'])
    h.queue.enqueueMany(['Deuxième.'])
    await flush()
    expect(h.events.some((event) => event.type === 'cancel')).toBe(false)
    h.playGates.get('Première.')!.resolve('ended')
    h.prepareGates.get('Deuxième.')!.resolve('audio-2')
    await flush()
    expect(h.played).toEqual(['Première.', 'Deuxième.'])
    h.queue.cancel()
  })

  it('restarts cleanly when a new reply replaces active playback', async () => {
    const h = harness()
    h.queue.enqueueMany(['Ancienne.'])
    await flush()
    h.prepareGates.get('Ancienne.')!.resolve('audio-old')
    await flush()
    expect(h.played).toEqual(['Ancienne.'])
    h.queue.enqueueMany(['Nouvelle.'])
    await flush()
    h.playGates.get('Ancienne.')!.resolve('stopped')
    h.prepareGates.get('Nouvelle.')!.resolve('audio-new')
    await flush()
    expect(h.played).toEqual(['Ancienne.', 'Nouvelle.'])
    expect(h.events.some((event) => event.type === 'stale' && event.text === 'Ancienne.')).toBe(true)
    h.queue.cancel()
  })

  it('aborts preparation and playback on a voice-only stop', async () => {
    const h = harness()
    let signal: AbortSignal | undefined
    const queue = new SpeechQueue<string>({
      prepare: (_text, current) => {
        signal = current
        return new Promise<string>(() => {})
      },
      play: () => Promise.resolve('ended'),
    })
    queue.enqueueMany(['Longue réponse.'])
    await flush()
    queue.cancel('stop')
    expect(signal?.aborted).toBe(true)
    expect(queue.pending).toBe(0)
  })
})
