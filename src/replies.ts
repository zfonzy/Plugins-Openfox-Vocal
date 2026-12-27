export interface VoiceReply {
  id: number
  messageId: string
  sessionId: string
  text: string
  at: number
}

interface PendingReply {
  messageId: string
  text: string
  at: number
}

export interface ReplyDrain {
  items: VoiceReply[]
  cursor: number
}

export class ReplyBus {
  private readonly pending = new Map<string, PendingReply[]>()
  private readonly seen = new Set<string>()
  private readonly suppressed = new Set<string>()
  private readonly notBefore = new Map<string, number>()
  private queue: VoiceReply[] = []
  private cursor = 0

  stage(sessionId: string, messageId: string, text: string, at = Date.now(), replace = false): boolean {
    const key = `${sessionId}:${messageId}`
    if (!sessionId || !messageId || !text.trim() || this.seen.has(key)) return false
    if (at < (this.notBefore.get(sessionId) ?? 0)) return false
    if (this.suppressed.has(sessionId)) return false
    this.seen.add(key)
    this.rememberSeen(key)
    const pending = replace ? [] : (this.pending.get(sessionId) ?? [])
    pending.push({ messageId, text: text.trim(), at })
    this.pending.set(sessionId, pending)
    return true
  }

  publish(sessionId: string): VoiceReply | null {
    const pending = this.pending.get(sessionId)
    const next = pending?.shift()
    if (pending?.length) this.pending.set(sessionId, pending)
    else this.pending.delete(sessionId)
    if (!next || this.suppressed.has(sessionId)) return null
    const reply: VoiceReply = {
      id: ++this.cursor,
      messageId: next.messageId,
      sessionId,
      text: next.text,
      at: next.at,
    }
    this.queue.push(reply)
    if (this.queue.length > 50) this.queue.shift()
    return reply
  }

  publishAll(sessionId: string): VoiceReply[] {
    const published: VoiceReply[] = []
    while (this.pending.get(sessionId)?.length) {
      const reply = this.publish(sessionId)
      if (reply) published.push(reply)
    }
    return published
  }

  suppress(sessionId: string): void {
    if (!sessionId) return
    this.suppressed.add(sessionId)
    this.pending.delete(sessionId)
    this.queue = this.queue.filter((reply) => reply.sessionId !== sessionId)
  }

  resume(sessionId: string, at = 0): void {
    this.suppressed.delete(sessionId)
    this.notBefore.set(sessionId, at)
    this.pending.delete(sessionId)
  }

  drain(sessionId: string, since: number, initialize = false): ReplyDrain {
    const cursor = this.cursor
    if (initialize || !sessionId || this.suppressed.has(sessionId)) return { items: [], cursor }
    return {
      items: this.queue.filter((reply) => reply.sessionId === sessionId && reply.id > since),
      cursor,
    }
  }

  clear(sessionId?: string): void {
    if (sessionId) {
      this.pending.delete(sessionId)
      this.suppressed.delete(sessionId)
      this.notBefore.delete(sessionId)
      this.queue = this.queue.filter((reply) => reply.sessionId !== sessionId)
      this.cursor = this.queue.reduce((max, reply) => Math.max(max, reply.id), 0)
      return
    }
    this.pending.clear()
    this.seen.clear()
    this.suppressed.clear()
    this.notBefore.clear()
    this.queue = []
    this.cursor = 0
  }

  private rememberSeen(key: string): void {
    if (this.seen.size <= 200) return
    const oldest = this.seen.values().next().value as string | undefined
    if (oldest) this.seen.delete(oldest)
  }
}
