import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

// A tiny key-value interface: get, set, setNX (with TTL) and compare-and-delete.
// Production uses Upstash Redis over its REST API, so there is no client dependency.
export interface Store {
  get(key: string): Promise<string | null>
  set(key: string, value: string, ttlMs?: number): Promise<unknown>
  setNX(key: string, value: string, ttlMs: number): Promise<boolean>
  del(key: string): Promise<unknown>
  delIfEquals(key: string, value: string): Promise<unknown>
}

export function upstashStore({
  url,
  token,
  fetch = globalThis.fetch,
}: {
  url: string
  token: string
  fetch?: typeof globalThis.fetch
}): Store {
  async function command(...args: string[]) {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(args),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || data.error) throw new Error('store_unavailable')
    return data.result
  }
  return {
    get: (key) => command('GET', key),
    set: (key, value, ttlMs) =>
      ttlMs ? command('SET', key, value, 'PX', String(ttlMs)) : command('SET', key, value),
    setNX: async (key, value, ttlMs) =>
      (await command('SET', key, value, 'NX', 'PX', String(ttlMs))) === 'OK',
    del: (key) => command('DEL', key),
    delIfEquals: (key, value) =>
      command(
        'EVAL',
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        '1',
        key,
        value,
      ),
  }
}

type Entry = { value: string; expires: number }

export function memoryStore(now = Date.now): Store & { data: Map<string, Entry> } {
  const data = new Map<string, Entry>()
  const live = (key: string) => {
    const entry = data.get(key)
    if (entry?.expires && entry.expires <= now()) data.delete(key)
    return data.get(key)
  }
  return {
    data,
    async get(key) {
      return live(key)?.value ?? null
    },
    async set(key, value, ttlMs) {
      data.set(key, { value, expires: ttlMs ? now() + ttlMs : 0 })
      return 'OK'
    },
    async setNX(key, value, ttlMs) {
      if (live(key)) return false
      data.set(key, { value, expires: now() + ttlMs })
      return true
    },
    async del(key) {
      return data.delete(key) ? 1 : 0
    },
    async delIfEquals(key, value) {
      if (live(key)?.value !== value) return 0
      data.delete(key)
      return 1
    },
  }
}

// Local development only: a memory store persisted to a private file.
export function fileStore(path: string): Store {
  const memory = memoryStore()
  let loaded: Promise<void> | undefined
  const load = () => {
    loaded ??= readFile(path, 'utf8')
      .then((text) => {
        for (const [key, entry] of Object.entries(JSON.parse(text) as Record<string, Entry>)) {
          memory.data.set(key, entry)
        }
      })
      .catch(() => {})
    return loaded
  }
  const save = async () => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(path, JSON.stringify(Object.fromEntries(memory.data)), { mode: 0o600 })
  }
  const wrap =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>, persist = false) =>
    async (...args: A) => {
      await load()
      const result = await run(...args)
      if (persist) await save()
      return result
    }
  return {
    get: wrap(memory.get),
    set: wrap(memory.set, true),
    setNX: wrap(memory.setNX, true),
    del: wrap(memory.del, true),
    delIfEquals: wrap(memory.delIfEquals, true),
  }
}

export function storeFromEnv(env: NodeJS.ProcessEnv = process.env): Store | null {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN
  if (url && token) return upstashStore({ url, token })
  if (!env.VERCEL) return fileStore('.dwo/store.json')
  return null
}
