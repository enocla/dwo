import type { Raw } from '../learn/client.ts'
import { type CrowdmarkRecord, CrowdmarkError, origin } from './session.ts'

export interface CrowdmarkSessionSource {
  get(): Promise<CrowdmarkRecord | null>
  refresh(options?: { stale?: CrowdmarkRecord | null }): Promise<CrowdmarkRecord>
}

// Crowdmark answers 401 "Please sign in before continuing." once its session ends.
const expired = (response: Response) =>
  response.status === 401 ||
  (response.status >= 300 &&
    response.status < 400 &&
    /\/sign-in|\/auth\//.test(response.headers.get('location') ?? ''))

export function createCrowdmark({
  session,
  fetch = globalThis.fetch,
}: {
  session: CrowdmarkSessionSource
  fetch?: typeof globalThis.fetch
}) {
  async function request(path: string) {
    if (!path.startsWith('/api/')) throw new CrowdmarkError('invalid_path', 400)
    let current = (await session.get()) ?? (await session.refresh())
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(origin + path, {
        redirect: 'manual',
        signal: AbortSignal.timeout(30000),
        headers: { cookie: current.cookie, accept: 'application/vnd.api+json' },
      })
      if (!expired(response)) return response
      await response.body?.cancel().catch(() => {})
      if (attempt)
        throw new CrowdmarkError(
          'crowdmark_session_rejected',
          502,
          'Crowdmark rejected a fresh session.',
        )
      current = await session.refresh({ stale: current })
    }
  }

  async function json(path: string): Promise<Raw> {
    const response = await request(path)
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      if (response.status === 404)
        throw new CrowdmarkError('not_found', 404, 'Not found on Crowdmark.')
      if (response.status === 403)
        throw new CrowdmarkError('forbidden', 403, 'Crowdmark does not allow this.')
      throw new CrowdmarkError(
        'crowdmark_error',
        502,
        `Crowdmark responded with ${response.status}.`,
      )
    }
    try {
      return await response.json()
    } catch {
      throw new CrowdmarkError('crowdmark_error', 502, 'Crowdmark returned an unexpected response.')
    }
  }

  return { request, json }
}

export type Crowdmark = ReturnType<typeof createCrowdmark>
