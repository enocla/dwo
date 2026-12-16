import { randomUUID } from 'node:crypto'

type Job = { id: string; input: unknown; complete: (result: unknown) => void }
type Poll = { id?: string; input?: unknown }

// A single in-memory request, bounded on both ends. No page cache or browser credentials.
export class Bridge {
  waiting: ((data: Poll) => void) | null = null
  job: Job | null = null
  lastSeen = 0

  get connected() {
    return Date.now() - this.lastSeen < 35000
  }

  poll({ id, result }: { id?: string; result?: unknown }): Poll | Promise<Poll> {
    this.lastSeen = Date.now()
    if (id && this.job?.id === id) this.job.complete(result)
    if (this.job) return { id: this.job.id, input: this.job.input }
    this.waiting?.({})
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.waiting?.({}), 20000)
      this.waiting = (data) => {
        clearTimeout(timer)
        this.waiting = null
        resolve(data)
      }
    })
  }

  read(input: unknown): unknown {
    if (this.job) return { error: 'busy' }
    const id = randomUUID()
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.job?.complete({ error: 'bridge_timeout' }), 32000)
      this.job = {
        id,
        input,
        complete: (result) => {
          clearTimeout(timer)
          this.job = null
          resolve(result)
        },
      }
      this.waiting?.({ id, input })
    })
  }
}
