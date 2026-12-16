import { authorize } from '../lib/auth.ts'
import { type Req, type Res, sendJson } from '../lib/http.ts'
import { existing, failure, query, running, start } from '../lib/sandbox.ts'

export default async function session(req: Req, res: Res) {
  if (!authorize(req, res, ['POST', 'GET', 'DELETE'])) return
  const body = (req.body ?? {}) as Record<string, unknown>
  if (
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => key !== 'login') ||
    ('login' in body && typeof body.login !== 'boolean')
  ) {
    return sendJson(res, 400, { error: 'invalid_session_request' })
  }
  try {
    let box = await existing()
    if (req.method === 'DELETE') {
      if (box) await box.delete({ deleteOrphanSnapshots: true })
      return sendJson(res, 200, { status: 'closed', approved: false })
    }
    if (!running(box) && req.method === 'POST') box = await start(box)
    if (!box || !running(box)) return sendJson(res, 200, { status: 'closed', approved: false })
    let result = await query(box)
    if (req.method === 'POST' && result.status === 'starting') {
      // A restored VM can be alive before its browser worker has restarted.
      await start(box)
      result = await query(box)
    }
    if (
      req.method === 'POST' &&
      (body.login || result.canReconnect) &&
      !result.approved &&
      !result.retryAfter &&
      ['sign_in_required', 'sign_in_failed', 'launch_failed'].includes(result.status)
    ) {
      const { EMAIL, PASSWORD } = process.env
      if (!EMAIL || !PASSWORD) return sendJson(res, 503, { error: 'login_not_configured' })
      result = await query(box, { EMAIL, PASSWORD }, 'login')
    }
    const pending = ['starting', 'launching', 'signing_in', 'opening_crowdmark']
    return sendJson(res, pending.includes(result.status) ? 202 : 200, {
      ...result,
      approved: result.approved === true,
    })
  } catch (error) {
    return failure(res, error)
  }
}
