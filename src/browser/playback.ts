export type PlayResult = 'ended' | 'stopped' | 'failed'
export type PlaybackCancelReason = 'stop' | 'user' | 'replace' | 'error'

export interface SpeechQueueEvent<T> {
  type:
    | 'prepare-start'
    | 'prepare-ready'
    | 'prepare-failed'
    | 'play-start'
    | 'play-ended'
    | 'play-failed'
    | 'stale'
    | 'cancel'
    | 'gap'
    | 'idle'
  text?: T
  generation: number
  reason?: PlaybackCancelReason | string
  ms?: number
  error?: string
}

export interface SpeechQueueOptions<T, P> {
  prepare: (text: T, signal: AbortSignal) => Promise<P>
  play: (text: T, prepared: P, signal: AbortSignal) => Promise<PlayResult>
  onEvent?: (event: SpeechQueueEvent<T>) => void
  lookahead?: number
  gapMs?: number
  now?: () => number
}

interface Entry<T, P> {
  text: T
  controller: AbortController
  prepared?: P
  preparation?: Promise<P>
  failed: boolean
}

export class SpeechQueue<T, P = unknown> {
  private readonly options: SpeechQueueOptions<T, P>
  private entries: Array<Entry<T, P>> = []
  private active: Entry<T, P> | null = null
  private running = false
  private generation = 0
  private lastEndAt = 0

  constructor(options: SpeechQueueOptions<T, P>) {
    this.options = options
  }

  get pending(): number {
    return this.entries.length + (this.active ? 1 : 0)
  }

  get currentGeneration(): number {
    return this.generation
  }

  enqueueMany(texts: T[]): void {
    if (this.running) this.cancel('replace')
    for (const text of texts) {
      this.entries.push({ text, controller: new AbortController(), failed: false })
    }
    this.prepareAhead()
    this.startPump()
  }

  cancel(reason: PlaybackCancelReason = 'stop'): void {
    this.generation += 1
    const pending = [...(this.active ? [this.active] : []), ...this.entries]
    this.active = null
    this.entries = []
    this.running = false
    for (const entry of pending) entry.controller.abort(reason)
    this.emit({ type: 'cancel', generation: this.generation, reason })
  }

  private emit(event: Omit<SpeechQueueEvent<T>, 'generation'> & { generation?: number }): void {
    this.options.onEvent?.({ ...event, generation: event.generation ?? this.generation })
  }

  private prepareAhead(): void {
    const lookahead = this.options.lookahead ?? 3
    const generation = this.generation
    const available = [...(this.active ? [this.active] : []), ...this.entries].slice(0, lookahead)
    for (const entry of available) {
      if (entry.preparation || entry.prepared !== undefined || entry.failed) continue
      const preparation = this.prepare(entry, generation)
      entry.preparation = preparation
      void preparation.catch(() => undefined)
    }
  }

  private async prepare(entry: Entry<T, P>, generation: number): Promise<P> {
    this.emit({ type: 'prepare-start', text: entry.text, generation })
    try {
      const prepared = await this.options.prepare(entry.text, entry.controller.signal)
      if (generation !== this.generation || entry.controller.signal.aborted) {
        this.emit({ type: 'stale', text: entry.text, generation })
        throw new Error('stale')
      }
      entry.prepared = prepared
      this.emit({ type: 'prepare-ready', text: entry.text, generation })
      return prepared
    } catch (error) {
      if (generation !== this.generation || entry.controller.signal.aborted) {
        this.emit({ type: 'stale', text: entry.text, generation })
      } else {
        entry.failed = true
        this.emit({
          type: 'prepare-failed',
          text: entry.text,
          generation,
          error: error instanceof Error ? error.message : String(error),
        })
      }
      throw error
    }
  }

  private startPump(): void {
    if (this.running) return
    this.running = true
    const generation = this.generation
    void this.pump(generation).finally(() => {
      if (generation === this.generation) {
        this.running = false
        if (this.entries.length > 0) this.startPump()
      }
    })
  }

  private async pump(generation: number): Promise<void> {
    try {
      while (generation === this.generation) {
        const entry = this.entries.shift() ?? null
        this.active = entry
        if (entry) this.prepareAhead()
        if (!entry) {
          this.emit({ type: 'idle', generation })
          return
        }
        try {
          if (entry.failed) continue
          const prepared = entry.prepared !== undefined
            ? entry.prepared
            : await (entry.preparation ?? this.prepare(entry, generation))
          if (generation !== this.generation || entry.controller.signal.aborted) {
            this.emit({ type: 'stale', text: entry.text, generation })
            continue
          }
          const now = this.options.now?.() ?? Date.now()
          if (this.lastEndAt > 0 && now - this.lastEndAt > (this.options.gapMs ?? 80)) {
            this.emit({ type: 'gap', text: entry.text, generation, ms: now - this.lastEndAt })
          }
          this.emit({ type: 'play-start', text: entry.text, generation })
          const result = await this.options.play(entry.text, prepared, entry.controller.signal)
          if (generation !== this.generation || entry.controller.signal.aborted) {
            this.emit({ type: 'stale', text: entry.text, generation })
            continue
          }
          if (result === 'failed') {
            this.emit({ type: 'play-failed', text: entry.text, generation })
          } else if (result === 'ended') {
            this.lastEndAt = this.options.now?.() ?? Date.now()
            this.emit({ type: 'play-ended', text: entry.text, generation })
          } else {
            this.emit({ type: 'stale', text: entry.text, generation, reason: 'stopped' })
          }
        } catch (error) {
          if (generation !== this.generation || entry.controller.signal.aborted) {
            this.emit({ type: 'stale', text: entry.text, generation })
          } else {
            this.emit({
              type: 'play-failed',
              text: entry.text,
              generation,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        } finally {
          if (generation === this.generation && this.active === entry) this.active = null
          if (generation === this.generation) this.prepareAhead()
        }
      }
    } finally {
      if (generation === this.generation && !this.entries.length) this.active = null
    }
  }
}
