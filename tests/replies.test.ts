import { describe, expect, it } from 'vitest'

import { ReplyBus } from '../src/replies.js'
import { SubmissionGuard } from '../src/submissions.js'

describe('ReplyBus', () => {
  it('publishes one final reply for each assistant message', () => {
    const bus = new ReplyBus()
    bus.stage('s1', 'm1', 'Première réponse.')
    bus.stage('s1', 'm1', 'Première réponse.')
    const first = bus.publish('s1')
    const duplicate = bus.publish('s1')
    expect(first?.messageId).toBe('m1')
    expect(duplicate).toBeNull()
    expect(bus.drain('s1', 0).items).toHaveLength(1)
    expect(bus.drain('s1', first!.id).items).toHaveLength(0)
  })

  it('keeps reply order when several final messages arrive together', () => {
    const bus = new ReplyBus()
    bus.stage('s1', 'm1', 'Première.', 1000)
    bus.stage('s1', 'm2', 'Deuxième.', 1001)
    bus.stage('s1', 'm3', 'Troisième.', 1002)
    bus.publishAll('s1')
    expect(bus.drain('s1', 0).items.map((item) => item.messageId)).toEqual(['m1', 'm2', 'm3'])
  })

  it('queues bursts instead of overwriting pending replies', () => {
    const bus = new ReplyBus()
    bus.stage('s1', 'm1', 'Première.')
    bus.stage('s1', 'm2', 'Deuxième.')
    bus.stage('s1', 'm3', 'Troisième.')
    bus.publish('s1')
    bus.publish('s1')
    bus.publish('s1')
    expect(bus.drain('s1', 0).items.map((item) => item.messageId)).toEqual(['m1', 'm2', 'm3'])
    expect(bus.drain('s1', 2).items.map((item) => item.messageId)).toEqual(['m3'])
  })

  it('keeps sessions isolated and initializes without reading old replies', () => {
    const bus = new ReplyBus()
    bus.stage('s1', 'm1', 'Pour s1.')
    bus.stage('s2', 'm2', 'Pour s2.')
    bus.publish('s1')
    bus.publish('s2')
    expect(bus.drain('s1', 0, true).items).toEqual([])
    expect(bus.drain('s1', 0).items.map((item) => item.text)).toEqual(['Pour s1.'])
    expect(bus.drain('s2', 0).items.map((item) => item.text)).toEqual(['Pour s2.'])
  })

  it('does not clear a newly submitted question when stopping older speech', () => {
    const bus = new ReplyBus()
    bus.suppress('s1')
    bus.stage('s1', 'old-task', 'Réponse après stop.')
    bus.publish('s1')
    expect(bus.drain('s1', 0).items).toEqual([])
    bus.resume('s1', Date.now())
    bus.stage('s1', 'new', 'Nouvelle réponse.')
    bus.publish('s1')
    expect(bus.drain('s1', 0).items.map((item) => item.messageId)).toEqual(['new'])
  })

  it('suppresses voice replies without cancelling the task and resumes on a new utterance', () => {
    const bus = new ReplyBus()
    bus.stage('s1', 'm1', 'Ancienne réponse.')
    bus.publish('s1')
    bus.suppress('s1')
    expect(bus.drain('s1', 0).items).toEqual([])
    bus.stage('s1', 'm2', 'Réponse après stop.')
    bus.publish('s1')
    expect(bus.drain('s1', 0).items).toEqual([])
    bus.resume('s1')
    bus.stage('s1', 'm3', 'Nouvelle question.')
    bus.publish('s1')
    expect(bus.drain('s1', 0).items.map((item) => item.messageId)).toEqual(['m3'])
  })

  it('clears pending and published replies on stop without reusing their cursor', () => {
    const bus = new ReplyBus()
    bus.stage('s1', 'm1', 'Ancienne réponse.')
    bus.stage('s1', 'm2', 'Réponse en attente.')
    bus.publishAll('s1')
    bus.clear('s1')
    bus.suppress('s1')
    expect(bus.drain('s1', 0).items).toEqual([])
    expect(bus.drain('s1', 0).cursor).toBe(0)
    bus.resume('s1')
    bus.stage('s1', 'm3', 'Nouvelle réponse.')
    bus.publishAll('s1')
    const drained = bus.drain('s1', 0)
    expect(drained.items.map((item) => item.messageId)).toEqual(['m3'])
    expect(drained.items[0].id).toBe(1)
  })
})

describe('SubmissionGuard', () => {
  it('shares the same in-flight result for a duplicate utterance id', async () => {
    const guard = new SubmissionGuard()
    let calls = 0
    const submit = () => {
      calls += 1
      return Promise.resolve({ ok: true, calls })
    }
    const first = guard.run('u1', submit)
    const second = guard.run('u1', submit)
    expect(first).toBe(second)
    await expect(first).resolves.toEqual({ ok: true, calls: 1 })
    await expect(second).resolves.toEqual({ ok: true, calls: 1 })
    expect(calls).toBe(1)
  })

  it('does not retry a completed utterance and bounds remembered ids', async () => {
    const guard = new SubmissionGuard(2)
    let calls = 0
    const submit = () => Promise.resolve({ ok: true, calls: ++calls })
    await guard.run('u1', submit)
    await guard.run('u1', submit)
    await guard.run('u2', submit)
    await guard.run('u3', submit)
    await guard.run('u1', submit)
    expect(calls).toBe(4)
  })
})
