import assert from 'node:assert/strict'
import test from 'node:test'
import { POST } from '../legacy-api/send-otp.js'

const TEST_OTP_6 = '739154'
const TEST_OTP_8 = '84920173'
const TEST_SUPABASE_URL = 'https://mock.supabase.co'
const TEST_RESEND_BASE = 'https://mock.resend.test'

const BASE_ENV = {
  SUPABASE_URL: TEST_SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test_service_role_987654321',
  RESEND_API_KEY: 're_test_super_secret_key_987654321',
  ORDER_EMAIL_FROM: 'Shreem <no-reply@shreemlifestyle.com>',
  RESEND_API_BASE: TEST_RESEND_BASE,
}

function withEnv(overrides: Record<string, string | undefined>, fn: () => Promise<void>) {
  return async () => {
    const previous = new Map<string, string | undefined>()
    for (const [key, val] of Object.entries(overrides)) {
      previous.set(key, process.env[key])
      if (val === undefined) delete process.env[key]
      else process.env[key] = val
    }
    try {
      await fn()
    } finally {
      for (const [key, val] of previous.entries()) {
        if (val === undefined) delete process.env[key]
        else process.env[key] = val
      }
    }
  }
}

interface MockFetchOptions {
  emailOtp?: string | null
  isAdmin?: boolean
  recentRequests?: Array<{ created_at: string }>
  onResendCall?: (body: unknown) => void
  onOtpRequestInsert?: () => void
}

function createMockFetch(options: MockFetchOptions = {}): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url

    if (url.startsWith(`${TEST_RESEND_BASE}/emails`)) {
      options.onResendCall?.(init?.body ? JSON.parse(String(init.body)) : null)
      return new Response(JSON.stringify({ id: 'email_123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    if (url.startsWith(`${TEST_SUPABASE_URL}/rest/v1/otp_requests`)) {
      if (init?.method === 'POST') {
        options.onOtpRequestInsert?.()
        return new Response(JSON.stringify([{ id: 'req-1' }]), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (init?.method === 'HEAD') {
        return new Response(null, { status: 200, headers: { 'Content-Range': '0-0/0' } })
      }
      return new Response(JSON.stringify(options.recentRequests ?? []), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    if (url.startsWith(`${TEST_SUPABASE_URL}/auth/v1/admin/users`)) {
      return new Response(JSON.stringify({ id: 'user-123', email: 'customer@example.com' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    if (url.startsWith(`${TEST_SUPABASE_URL}/auth/v1/admin/generate_link`)) {
      const otp = 'emailOtp' in options ? options.emailOtp : TEST_OTP_6
      const payload: Record<string, unknown> = {
        id: 'user-123',
        email: 'customer@example.com',
        action_link: 'https://mock.supabase.co/verify?token=abc',
      }
      if (otp !== null && otp !== undefined) {
        payload.email_otp = otp
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    if (url.startsWith(`${TEST_SUPABASE_URL}/rest/v1/admins`)) {
      return new Response(options.isAdmin ? JSON.stringify({ user_id: 'user-123' }) : 'null', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    throw new Error(`Unexpected fetch URL in test: ${url}`)
  }
}

function makeRequest(email = 'customer@example.com') {
  return new Request('http://localhost:5173/api/send-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  })
}

test('legacy-api/send-otp.ts 6-digit OTP enforcement', async (t) => {
  await t.test(
    'sends email when Supabase Auth returns a 6-digit OTP',
    withEnv(BASE_ENV, async () => {
      let resendCalls = 0
      const origFetch = globalThis.fetch
      globalThis.fetch = createMockFetch({
        emailOtp: TEST_OTP_6,
        onResendCall: () => {
          resendCalls += 1
        },
      })

      try {
        const res = await POST(makeRequest())
        assert.equal(res.status, 200)
        const bodyText = await res.text()
        assert.deepEqual(JSON.parse(bodyText), { ok: true, resendAfter: 60 })
        assert.ok(!bodyText.includes(TEST_OTP_6), 'OTP must not appear in response body')
        assert.equal(resendCalls, 1)
      } finally {
        globalThis.fetch = origFetch
      }
    }),
  )

  await t.test(
    'rejects 8-digit OTP before email delivery and logs expected/actual length without exposing OTP',
    withEnv(BASE_ENV, async () => {
      let resendCalls = 0
      let insertCalls = 0
      const errorLogs: unknown[][] = []
      const origFetch = globalThis.fetch
      const origConsoleError = console.error

      console.error = (...args: unknown[]) => {
        errorLogs.push(args)
      }
      globalThis.fetch = createMockFetch({
        emailOtp: TEST_OTP_8,
        onResendCall: () => {
          resendCalls += 1
        },
        onOtpRequestInsert: () => {
          insertCalls += 1
        },
      })

      try {
        const res = await POST(makeRequest())
        assert.equal(res.status, 500)
        const bodyText = await res.text()
        assert.deepEqual(JSON.parse(bodyText), {
          error: 'Sign-in by email is temporarily unavailable due to a configuration error. Please try again later.',
        })
        assert.equal(resendCalls, 0)
        assert.equal(insertCalls, 0)
        assert.ok(!bodyText.includes(TEST_OTP_8), 'OTP must not appear in response body')

        assert.equal(errorLogs.length, 1)
        assert.equal(errorLogs[0][0], 'OTP length mismatch:')
        assert.deepEqual(errorLogs[0][1], { expectedLength: 6, actualLength: 8 })
        assert.ok(!JSON.stringify(errorLogs).includes(TEST_OTP_8), 'OTP must never appear in logs')
      } finally {
        console.error = origConsoleError
        globalThis.fetch = origFetch
      }
    }),
  )

  await t.test(
    'handles missing OTP safely without sending email',
    withEnv(BASE_ENV, async () => {
      let resendCalls = 0
      const errorLogs: unknown[][] = []
      const origFetch = globalThis.fetch
      const origConsoleError = console.error

      console.error = (...args: unknown[]) => {
        errorLogs.push(args)
      }
      globalThis.fetch = createMockFetch({
        emailOtp: null,
        onResendCall: () => {
          resendCalls += 1
        },
      })

      try {
        const res = await POST(makeRequest())
        assert.equal(res.status, 500)
        assert.deepEqual(await res.json(), { error: 'Something went wrong. Please try again.' })
        assert.equal(resendCalls, 0)
        assert.equal(errorLogs.length, 1)
      } finally {
        console.error = origConsoleError
        globalThis.fetch = origFetch
      }
    }),
  )

  await t.test(
    'preserves existing rate limiting and admin restrictions',
    withEnv(BASE_ENV, async () => {
      const origFetch = globalThis.fetch
      try {
        let resendCalls = 0
        globalThis.fetch = createMockFetch({
          recentRequests: [{ created_at: new Date(Date.now() - 5_000).toISOString() }],
          onResendCall: () => {
            resendCalls += 1
          },
        })

        const rateRes = await POST(makeRequest())
        assert.equal(rateRes.status, 429)
        const rateBody = (await rateRes.json()) as { error: string }
        assert.match(rateBody.error, /Please wait \d+ seconds before requesting another code\./)
        assert.equal(resendCalls, 0)

        globalThis.fetch = createMockFetch({
          isAdmin: true,
          onResendCall: () => {
            resendCalls += 1
          },
        })

        const adminRes = await POST(makeRequest('admin@example.com'))
        assert.equal(adminRes.status, 403)
        assert.deepEqual(await adminRes.json(), {
          error: 'This email is used for the store admin. Please shop with a different email.',
        })
        assert.equal(resendCalls, 0)
      } finally {
        globalThis.fetch = origFetch
      }
    }),
  )
})
