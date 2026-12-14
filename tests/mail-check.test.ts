import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { POST } from '../app/api/ops/mail-check/route'

const send = vi.hoisted(() => vi.fn())
vi.mock('resend', () => ({ Resend: class { emails = { send } } }))
const token = 'a'.repeat(64)
const digest = createHash('sha256').update(token).digest('hex')
const to = 'owner@example.org'
const expires = Date.now() + 600000
const call = (key = token) => POST(new Request('https://example.org/api/ops/mail-check', {
  method: 'POST', headers: { authorization: 'Bearer ' + key },
  body: JSON.stringify({ to: 'other@example.org' }),
}))
beforeEach(() => {
  send.mockReset()
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.stubEnv('MAIL_CHECK', JSON.stringify({ digest, to, expires }))
  vi.stubEnv('RESEND_API_KEY', 'test')
})
afterEach(() => { vi.unstubAllEnvs() })
it('rejects invalid credentials and preview deployments', async () => {
  expect((await call('b'.repeat(64))).status).toBe(404)
  vi.stubEnv('VERCEL_ENV', 'preview')
  expect((await call()).status).toBe(404)
  expect(send).not.toHaveBeenCalled()
})
it.each(['', '{', 'null', JSON.stringify({ digest, to, expires: 1 }),
  JSON.stringify({ digest, to, expires: Date.now() + 3600000 })])('fails closed for config %s', async value => {
  vi.stubEnv('MAIL_CHECK', value)
  expect((await call()).status).toBe(404)
  expect(send).not.toHaveBeenCalled()
})
it('uses only the configured recipient and a stable idempotency key', async () => {
  send.mockResolvedValue({ data: { id: 'sent' } })
  expect(await (await call()).json()).toEqual({ id: 'sent' })
  await call()
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ to }), { idempotencyKey: 'mail-check-' + expires })
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1])
})
it('does not expose delivery errors', async () => {
  send.mockResolvedValue({ error: { message: 'private' } })
  expect((await call()).status).toBe(502)
  send.mockRejectedValue(new Error('private'))
  expect(await (await call()).text()).toBe('')
})
