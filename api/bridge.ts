import { authorize } from '../lib/auth.ts'
import { type Req, type Res, sendJson } from '../lib/http.ts'
import { existing, failure, query, running } from '../lib/sandbox.ts'

export default async function bridge(req: Req, res: Res) {
  if (!authorize(req, res, ['POST'], process.env.DWO_BRIDGE_KEY || '')) return
  if (process.env.DWO_ENABLE_BRIDGE !== '1') return sendJson(res, 403, { error: 'bridge_disabled' })
  const { id, result } = (req.body ?? {}) as { id?: unknown; result?: unknown }
  if (id && (typeof id !== 'string' || !result || typeof result !== 'object')) {
    return sendJson(res, 400, { error: 'invalid_result' })
  }
  try {
    const box = await existing()
    if (!box || !running(box) || (box.expiresAt?.getTime() ?? 0) - Date.now() < 45000) {
      return sendJson(res, 200, { status: 'closed' })
    }
    return sendJson(res, 200, await query(box, { id, result }, 'bridge'))
  } catch (error) {
    return failure(res, error)
  }
}
