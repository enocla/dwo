import { authorize } from '../lib/auth.js'
import { running, existing, start, query, failure } from '../lib/sandbox.js'

export default async function session(req, res) {
  if (!authorize(req, res, ['POST', 'GET', 'DELETE'])) return
  const body = req.body ?? {}
  if (typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => key !== 'login') ||
      ('login' in body && typeof body.login !== 'boolean')) {
    return res.status(400).json({ error: 'invalid_session_request' })
  }
  try {
    let box = await existing()
    if (req.method === 'DELETE') {
      if (box) await box.delete({ deleteOrphanSnapshots: true })
      return res.status(200).json({ status: 'closed', approved: false })
    }
    if (!running(box) && req.method === 'POST') box = await start(box)
    if (!running(box)) return res.status(200).json({ status: 'closed', approved: false })
    let result = await query(box)
    if (req.method === 'POST' && result.status === 'starting') {
      // A restored VM can be alive before its browser worker has restarted.
      await start(box)
      result = await query(box)
    }
    if (req.method === 'POST' && (body.login || result.canReconnect) && !result.approved && !result.retryAfter &&
        ['sign_in_required', 'sign_in_failed', 'launch_failed'].includes(result.status)) {
      const { EMAIL, PASSWORD } = process.env
      if (!EMAIL || !PASSWORD) return res.status(503).json({ error: 'login_not_configured' })
      result = await query(box, { EMAIL, PASSWORD }, 'login')
    }
    const pending = ['starting', 'launching', 'signing_in', 'opening_crowdmark']
    return res.status(pending.includes(result.status) ? 202 : 200).json({ ...result, approved: result.approved === true })
  } catch (error) {
    return failure(res, error)
  }
}
