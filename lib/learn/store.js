import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

// A tiny key-value interface: get, set, setNX (with TTL) and compare-and-delete.
// Production uses Upstash Redis over its REST API, so there is no client dependency.

export function upstashStore({ url, token, fetch = globalThis.fetch }) {
  async function command(...args) {
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(args)
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || data.error) throw new Error('store_unavailable')
    return data.result
  }
  return {
    get: key => command('GET', key),
    set: (key, value, ttlMs) => ttlMs ? command('SET', key, value, 'PX', String(ttlMs)) : command('SET', key, value),
    setNX: async (key, value, ttlMs) => await command('SET', key, value, 'NX', 'PX', String(ttlMs)) === 'OK',
    del: key => command('DEL', key),
    delIfEquals: (key, value) => command('EVAL',
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      '1', key, value)
  }
}

export function memoryStore(now = Date.now) {
  const data = new Map()
  const live = key => {
    const entry = data.get(key)
    if (entry?.expires && entry.expires <= now()) data.delete(key)
    return data.get(key)
  }
  return {
    data,
    async get(key) { return live(key)?.value ?? null },
    async set(key, value, ttlMs) { data.set(key, { value, expires: ttlMs ? now() + ttlMs : 0 }); return 'OK' },
    async setNX(key, value, ttlMs) {
      if (live(key)) return false
      data.set(key, { value, expires: now() + ttlMs })
      return true
    },
    async del(key) { return data.delete(key) ? 1 : 0 },
    async delIfEquals(key, value) { return live(key)?.value === value ? (data.delete(key), 1) : 0 }
  }
}

// Local development only: a memory store persisted to a private file.
export function fileStore(path) {
  const memory = memoryStore()
  let loaded
  const load = () => loaded ??= readFile(path, 'utf8').then(text => {
    for (const [key, entry] of Object.entries(JSON.parse(text))) memory.data.set(key, entry)
  }).catch(() => {})
  const save = async () => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(path, JSON.stringify(Object.fromEntries(memory.data)), { mode: 0o600 })
  }
  const wrap = (name, persist) => async (...args) => {
    await load()
    const result = await memory[name](...args)
    if (persist) await save()
    return result
  }
  return {
    get: wrap('get'), set: wrap('set', true), setNX: wrap('setNX', true),
    del: wrap('del', true), delIfEquals: wrap('delIfEquals', true)
  }
}

export function storeFromEnv(env = process.env) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN
  if (url && token) return upstashStore({ url, token })
  if (!env.VERCEL) return fileStore('.dwo/store.json')
  return null
}
