import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// Durable JSON documents that are written rarely and read often: fetched course outlines, the
// grading scheme a model read from each one, and the owner's grade overrides. Sessions stay in
// the Redis store (lib/store.ts). Production keeps these in a private Vercel Blob store, so
// nothing is evicted and no Redis memory is used.
export interface Documents {
  read<T>(key: string): Promise<T | null>
  write(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
}

const safeKey = (key: string) => {
  if (!/^[a-z0-9][a-z0-9/_.-]{0,200}\.json$/.test(key) || key.includes('..'))
    throw new Error('invalid_document_key')
  return key
}

export function blobDocuments({
  token,
  prefix = 'dwo/',
}: {
  token: string
  prefix?: string
}): Documents {
  // Loaded on first use, so tests and local runs never import the SDK.
  const sdk = () => import('@vercel/blob')
  return {
    async read<T>(key: string) {
      const { get } = await sdk()
      const found = await get(prefix + safeKey(key), {
        access: 'private',
        token,
        useCache: false,
        abortSignal: AbortSignal.timeout(10000),
      })
      if (found?.statusCode !== 200 || !found.stream) return null
      return JSON.parse(await new Response(found.stream).text()) as T
    },
    async write(key, value) {
      const { put } = await sdk()
      await put(prefix + safeKey(key), JSON.stringify(value), {
        access: 'private',
        token,
        contentType: 'application/json',
        addRandomSuffix: false,
        allowOverwrite: true,
        cacheControlMaxAge: 60,
        abortSignal: AbortSignal.timeout(10000),
      })
    },
    async remove(key) {
      const { del } = await sdk()
      await del(prefix + safeKey(key), { token, abortSignal: AbortSignal.timeout(10000) })
    },
  }
}

export function memoryDocuments(): Documents & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    async read<T>(key: string) {
      const text = data.get(safeKey(key))
      return text === undefined ? null : (JSON.parse(text) as T)
    },
    async write(key, value) {
      data.set(safeKey(key), JSON.stringify(value))
    },
    async remove(key) {
      data.delete(safeKey(key))
    },
  }
}

// Local development only: one private file per document.
export function fileDocuments(root: string): Documents {
  const path = (key: string) => join(root, safeKey(key))
  return {
    async read<T>(key: string) {
      try {
        return JSON.parse(await readFile(path(key), 'utf8')) as T
      } catch {
        return null
      }
    },
    async write(key, value) {
      await mkdir(dirname(path(key)), { recursive: true, mode: 0o700 })
      await writeFile(path(key), JSON.stringify(value), { mode: 0o600 })
    },
    async remove(key) {
      await rm(path(key), { force: true })
    },
  }
}

export function documentsFromEnv(env: NodeJS.ProcessEnv = process.env): Documents | null {
  if (env.BLOB_READ_WRITE_TOKEN) return blobDocuments({ token: env.BLOB_READ_WRITE_TOKEN })
  if (!env.VERCEL) return fileDocuments('.dwo/documents')
  return null
}
