import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { ApiError } from './errors.ts'

// AES-256-GCM for session records at rest. The AAD names the record kind, so a sealed LEARN
// session cannot be read back as a Crowdmark one or the other way around.
function cipherKey(secret: string | undefined) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new ApiError('store_not_configured', 503, 'Session store is not configured.')
  }
  return createHash('sha256').update(secret).digest()
}

export function seal(record: unknown, secret: string | undefined, aad: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', cipherKey(secret), iv)
  cipher.setAAD(Buffer.from(aad))
  const data = Buffer.concat([cipher.update(JSON.stringify(record)), cipher.final()])
  return JSON.stringify({
    v: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  })
}

export function open<T>(sealed: string, secret: string | undefined, aad: string): T | null {
  try {
    const { v, iv, tag, data } = JSON.parse(sealed)
    if (v !== 1) return null
    const decipher = createDecipheriv('aes-256-gcm', cipherKey(secret), Buffer.from(iv, 'base64'))
    decipher.setAAD(Buffer.from(aad))
    decipher.setAuthTag(Buffer.from(tag, 'base64'))
    const plain = Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()])
    return JSON.parse(plain.toString()) as T
  } catch {
    return null
  }
}
