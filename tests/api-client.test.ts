import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ApiError,
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  buildApiUrl,
  validateProductionApiBaseUrl,
} from '../src/lib/api.js'

test('src/lib/api.ts central API client', async (t) => {
  await t.test('buildApiUrl joins base URL and normalizes slashes', () => {
    assert.equal(buildApiUrl('/api/config/pricing', 'https://api.shreemlifestyle.com/'), 'https://api.shreemlifestyle.com/api/config/pricing')
    assert.equal(buildApiUrl('api/send-otp', 'https://api.shreemlifestyle.com'), 'https://api.shreemlifestyle.com/api/send-otp')
    assert.equal(buildApiUrl('/api/send-otp', ''), '/api/send-otp')
  })

  await t.test('attaches Authorization Bearer header when accessToken is provided', async () => {
    let capturedUrl = ''
    let capturedAuth: string | null = null
    let capturedMethod = ''

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input)
      capturedMethod = init?.method ?? 'GET'
      capturedAuth = new Headers(init?.headers).get('authorization')
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    const res = await apiPost<{ ok: boolean }>(
      '/api/create-order',
      { items: [] },
      { baseUrl: 'https://api.example.com', accessToken: 'jwt-123', fetchImpl: mockFetch },
    )

    assert.deepEqual(res, { ok: true })
    assert.equal(capturedUrl, 'https://api.example.com/api/create-order')
    assert.equal(capturedMethod, 'POST')
    assert.equal(capturedAuth, 'Bearer jwt-123')
  })

  await t.test('supports GET, PATCH, DELETE and extracts JSON error messages', async () => {
    const methods: string[] = []
    const okFetch: typeof fetch = async (_input, init) => {
      methods.push(init?.method ?? 'GET')
      return new Response(JSON.stringify({ done: true }), { status: 200 })
    }

    await apiGet('/api/admin-colors', { fetchImpl: okFetch })
    await apiPatch('/api/admin-colors', { id: '1' }, { fetchImpl: okFetch })
    await apiDelete('/api/admin-colors?id=1', { fetchImpl: okFetch })
    assert.deepEqual(methods, ['GET', 'PATCH', 'DELETE'])

    const errFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: 'Invalid coupon code.' }), { status: 400 })
    await assert.rejects(
      () => apiPost('/api/apply-coupon', { code: 'BAD' }, { fetchImpl: errFetch }),
      /Invalid coupon code\./,
    )

    const nonJsonErrFetch: typeof fetch = async () => new Response('Bad Gateway', { status: 502 })
    await assert.rejects(
      () => apiGet('/api/cart-reminder', { fetchImpl: nonJsonErrFetch, fallbackError: 'Custom fallback' }),
      (err: unknown) =>
        err instanceof ApiError &&
        err instanceof Error &&
        err.status === 502 &&
        err.retryWithNewKey === false &&
        /Custom fallback/.test(err.message),
    )

    const structuredErrFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          error: 'This checkout attempt has expired.',
          retryWithNewKey: true,
          orderNumber: 'SL2001',
        }),
        { status: 409 },
      )
    await assert.rejects(
      () => apiPost('/api/create-order', {}, { fetchImpl: structuredErrFetch }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 409 &&
        err.retryWithNewKey === true &&
        err.data.orderNumber === 'SL2001' &&
        err.message === 'This checkout attempt has expired.',
    )
  })

  await t.test('validateProductionApiBaseUrl enforces absolute HTTPS URLs', () => {
    assert.equal(
      validateProductionApiBaseUrl('https://shreem-backend-example.a.run.app/'),
      'https://shreem-backend-example.a.run.app',
    )
    assert.throws(() => validateProductionApiBaseUrl(undefined), /Missing required environment variable VITE_API_BASE_URL/)
    assert.throws(() => validateProductionApiBaseUrl('   '), /Missing required environment variable VITE_API_BASE_URL/)
    assert.throws(() => validateProductionApiBaseUrl('/api'), /must be an absolute HTTPS URL/)
    assert.throws(() => validateProductionApiBaseUrl('http://localhost:3000'), /require an absolute HTTPS URL/)
  })
})
