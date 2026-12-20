export class SubmissionGuard<T> {
  private readonly submissions = new Map<string, Promise<T>>()
  private readonly limit: number

  constructor(limit = 50) {
    this.limit = Math.max(1, limit)
  }

  run(id: string, submit: () => Promise<T>): Promise<T> {
    const existing = this.submissions.get(id)
    if (existing) return existing
    const promise = submit()
    this.submissions.set(id, promise)
    if (this.submissions.size > this.limit) {
      const oldest = this.submissions.keys().next().value as string | undefined
      if (oldest) this.submissions.delete(oldest)
    }
    return promise
  }

  clear(): void {
    this.submissions.clear()
  }
}
