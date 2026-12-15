import { authorize } from '../lib/auth.js'
import { running, existing, query, failure } from '../lib/sandbox.js'

export default async function bridge(req, res) {
  if (!authorize(req, res, ['POST'], process.env.DWO_BRIDGE_KEY || '')) return
  if (process.env.DWO_ENABLE_BRIDGE !== '1') return res.status(403).json({ error: 'bridge_disabled' })
  const { id, result } = req.body ?? {}
  if (id && (typeof id !== 'string' || !result || typeof result !== 'object')) {
    return res.status(400).json({ error: 'invalid_result' })
  }
  try {
    const box = await existing()
    if (!running(box) || box.expiresAt - Date.now() < 45000) return res.status(200).json({ status: 'closed' })
    return res.status(200).json(await query(box, { id, result }, 'bridge'))
  } catch (error) {
    return failure(res, error)
  }
}
