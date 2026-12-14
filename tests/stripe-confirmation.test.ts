import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getStripe } from '../lib/stripe'
import { PLANS } from '../lib/plans'
import { POST } from '../app/api/stripe-webhook/route'

const mocks = vi.hoisted(() => ({ send: vi.fn(), admin: vi.fn() }))
vi.mock('../lib/supabase/admin', () => ({ createAdminClient: mocks.admin }))
vi.mock('resend', () => ({ Resend: class { emails = { send: mocks.send } } }))

const secret = 'whsec_fixture'
const events = new Set<string>()
let subscription: Record<string, unknown> | null
let status: string
let price: string

beforeEach(() => {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_fixture')
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret)
  vi.stubEnv('RESEND_API_KEY', 'fixture')
  for (const plan of PLANS) vi.stubEnv('STRIPE_PRICE_' + plan.id.toUpperCase(), plan.id)
  events.clear()
  subscription = null
  status = 'active'
  price = 'basic'
  vi.spyOn(getStripe().subscriptions, 'retrieve').mockImplementation(async id => ({
    id, customer: 'cus_fixture', status,
    items: { data: [{ price: { id: price }, current_period_end: 2100000000 }] },
  }) as never)
  mocks.send.mockReset().mockResolvedValue({ data: { id: 'mail' } })
  const profile = { id: 'user', first_name: 'Demo', subscription_confirmation_sent_at: null as string | null }
  mocks.admin.mockReturnValue({
    auth: { admin: { getUserById: async () => ({ data: { user: { email: 'test@example.org' } } }) } },
    rpc: async () => ({}),
    from(table: string) {
      let key: string
      return {
        select() { return this },
        eq(_: string, value: string) { key = value; return this },
        async maybeSingle() {
          if (table === 'stripe_events') return { data: events.has(key) ? { id: key } : null }
          return { data: table === 'profiles' ? profile : subscription }
        },
        async single() { return { data: table === 'profiles' ? profile : subscription } },
        update(values: Record<string, unknown>) {
          return { eq: () => ({ is: () => { Object.assign(profile, values); return {} } }) }
        },
        async upsert(row: Record<string, unknown>) { subscription = row; return {} },
        async insert(row: { id: string }) { events.add(row.id); return {} },
      }
    },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

// Exercise the real signature verifier, webhook, billing sync and mail composer.
async function checkout(id: string, payment = 'paid', sub = 'sub_1', type = 'checkout.session.completed') {
  const payload = JSON.stringify({ id, type, data: { object: {
    mode: 'subscription', subscription: sub, client_reference_id: 'user', payment_status: payment,
  } } })
  const signature = getStripe().webhooks.generateTestHeaderString({ payload, secret })
  return POST(new Request('https://example.org/api/stripe-webhook', {
    method: 'POST', body: payload, headers: { 'stripe-signature': signature },
  }))
}

it.each(PLANS)('confirms paid $name once across duplicate and distinct events', async plan => {
  price = plan.id
  expect((await checkout('evt_1')).status).toBe(200)
  await checkout('evt_1')
  await checkout('evt_2')
  expect(mocks.send).toHaveBeenCalledTimes(1)
  const message = mocks.send.mock.calls[0][0]
  expect(message.subject).toContain(plan.name)
  expect(message.to).toBe('test@example.org')
  expect(message.text).toContain('$' + plan.monthlyPriceUsd + '/month')
})

it('waits for successful settlement of an incomplete unpaid checkout', async () => {
  status = 'incomplete'
  expect((await checkout('evt_1', 'unpaid')).status).toBe(200)
  expect(mocks.send).not.toHaveBeenCalled()
  status = 'active'
  await checkout('evt_2', 'paid', 'sub_1', 'checkout.session.async_payment_succeeded')
  expect(mocks.send).toHaveBeenCalledTimes(1)
})

it('does not confirm an unpaid checkout even if the subscription looks active', async () => {
  await checkout('evt_1', 'unpaid')
  expect(mocks.send).not.toHaveBeenCalled()
})

it('allows a retry when payment precedes activation', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  status = 'incomplete'
  expect((await checkout('evt_1')).status).toBe(500)
  expect(mocks.send).not.toHaveBeenCalled()
  status = 'active'
  expect((await checkout('evt_1')).status).toBe(200)
  expect(mocks.send).toHaveBeenCalledTimes(1)
})

it.each(['canceled', 'past_due', 'unpaid', 'incomplete_expired'])('skips %s subscriptions', async value => {
  status = value
  await checkout('evt_1')
  expect(mocks.send).not.toHaveBeenCalled()
})

it('does not confirm an older canceled checkout against a different active subscription', async () => {
  await checkout('evt_new', 'paid', 'sub_new')
  status = 'canceled'
  await checkout('evt_old', 'paid', 'sub_old')
  expect(mocks.send).toHaveBeenCalledTimes(1)
})

it('confirms a new subscription after cancellation on the same profile', async () => {
  await checkout('evt_1')
  expect(mocks.send).toHaveBeenCalledTimes(1)
  status = 'canceled'
  await checkout('evt_2')
  status = 'active'
  await checkout('evt_3', 'paid', 'sub_2')
  expect(mocks.send).toHaveBeenCalledTimes(2)
  expect(events.has('subscription-confirmation/sub_2')).toBe(true)
})

it('retries delivery failures without prematurely recording success', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.send.mockResolvedValueOnce({ error: { message: 'synthetic' } })
  expect((await checkout('evt_1')).status).toBe(500)
  expect(events.size).toBe(0)
  expect((await checkout('evt_1')).status).toBe(200)
  expect(mocks.send.mock.calls[0][1]).toEqual(mocks.send.mock.calls[1][1])
})
