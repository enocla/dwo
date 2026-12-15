import { authorize } from '../lib/auth.js'
import { running, existing, query, failure } from '../lib/sandbox.js'
import { allowed, homes } from '../worker/targets.js'

export default async function page(req, res) {
  if (!authorize(req, res, ['POST'])) return
  const { url, site, format = 'text' } = req.body ?? {}
  const target = url ?? homes[site]
  if (!allowed(target) || !['text', 'aria'].includes(format)) {
    return res.status(400).json({ error: 'invalid_target_or_format' })
  }
  try {
    const box = await existing()
    if (!running(box)) return res.status(409).json({ status: 'closed' })
    const result = await query(box, { url: target, format })
    return res.status(result.error || result.status ? 409 : 200).json(result)
  } catch (error) {
    return failure(res, error)
  }
}
