import { authorize } from '../lib/auth.ts'
import { type Req, type Res, sendJson } from '../lib/http.ts'
import { existing, failure, query, running } from '../lib/sandbox.ts'
import { allowed, homes } from '../worker/targets.ts'

export default async function page(req: Req, res: Res) {
  if (!authorize(req, res, ['POST'])) return
  const {
    url,
    site,
    format = 'text',
  } = (req.body ?? {}) as { url?: string; site?: string; format?: string }
  const target = url ?? (site === 'learn' || site === 'crowdmark' ? homes[site] : undefined)
  if (!allowed(target) || !['text', 'aria'].includes(format)) {
    return sendJson(res, 400, { error: 'invalid_target_or_format' })
  }
  try {
    const box = await existing()
    if (!box || !running(box)) return sendJson(res, 409, { status: 'closed' })
    const result = await query(box, { url: target, format })
    return sendJson(res, result.error || result.status ? 409 : 200, result)
  } catch (error) {
    return failure(res, error)
  }
}
