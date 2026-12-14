import { createHash, timingSafeEqual } from 'node:crypto'
import { Resend } from 'resend'
import { env } from '../../../../lib/env'

// MAIL_CHECK holds a fixed recipient, Unix expiry (ms) and SHA-256 of a
// random 32-byte bearer (hex string). Never accept mail content from callers.
export async function POST(request: Request) {
  const disabled = () => new Response(null, { status: 404 })
  const token = request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]
  const config = process.env.MAIL_CHECK
  if (!config || !token || process.env.VERCEL_ENV !== 'production') return disabled()

  let settings
  try {
    settings = JSON.parse(config)
  } catch {
    return disabled()
  }
  const { to, expires, digest } = settings ?? {}
  const now = Date.now()
  if (typeof to !== 'string' || !/^[\w.+-]+@[\w.-]+\.[a-z]+$/i.test(to) ||
      !Number.isSafeInteger(expires) || expires <= now || expires > now + 30 * 60_000 ||
      typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) ||
      !timingSafeEqual(createHash('sha256').update(token).digest(), Buffer.from(digest, 'hex'))) {
    return disabled()
  }

  try {
    const { data, error } = await new Resend(env.resendApiKey()).emails.send({
      from: 'Careerely <hello@careerely.ai>',
      to,
      subject: 'Careerely – test av e-postlevering',
      text: 'Hei! Dette er en test fra Careerely i produksjon. Du trenger ikke gjøre noe. Ingen konto- eller abonnementsopplysninger er endret.',
    }, { idempotencyKey: 'mail-check-' + expires })
    if (!error && data?.id) return Response.json({ id: data.id })
  } catch {
    // Keep provider errors and configuration out of responses.
  }
  return new Response(null, { status: 502 })
}
