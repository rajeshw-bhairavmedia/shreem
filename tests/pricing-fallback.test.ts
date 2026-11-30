import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ESTIMATED_PRICING_FALLBACK,
  PRICING_CACHE_KEY,
  gstRateFor,
  loadPricingConfig,
  shippingFor,
  type PricingConfig,
  type StorageLike,
} from '../src/lib/pricing.js'

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v)
    },
  }
}

test('src/lib/pricing.ts fallback order and helpers', async (t) => {
  const liveConfig: PricingConfig = {
    freeShippingAbove: 1499,
    shippingFee: 149,
    maxQuantityPerItem: 8,
    gstRates: [
      { threshold: 2500, rate: 5 },
      { threshold: null, rate: 18 },
    ],
  }

  await t.test('1. uses live backend config and writes it to sessionStorage', async () => {
    const storage = createMemoryStorage()
    const result = await loadPricingConfig({
      storage,
      apiOptions: {
        fetchImpl: async () => new Response(JSON.stringify(liveConfig), { status: 200 }),
      },
    })

    assert.equal(result.source, 'live')
    assert.deepEqual(result.config, liveConfig)
    assert.deepEqual(JSON.parse(storage.getItem(PRICING_CACHE_KEY)!), liveConfig)
  })

  await t.test('2. falls back to sessionStorage cache when backend is unavailable', async () => {
    const storage = createMemoryStorage()
    storage.setItem(PRICING_CACHE_KEY, JSON.stringify(liveConfig))

    const result = await loadPricingConfig({
      storage,
      apiOptions: {
        fetchImpl: async () => {
          throw new Error('Network offline')
        },
      },
    })

    assert.equal(result.source, 'cache')
    assert.deepEqual(result.config, liveConfig)
  })

  await t.test('3. falls back to static estimated table when neither backend nor cache is available', async () => {
    const storage = createMemoryStorage()
    const result = await loadPricingConfig({
      storage,
      apiOptions: {
        fetchImpl: async () => new Response('Service Unavailable', { status: 503 }),
      },
    })

    assert.equal(result.source, 'estimated')
    assert.deepEqual(result.config, ESTIMATED_PRICING_FALLBACK)
  })

  await t.test('shippingFor and gstRateFor compute from provided config', () => {
    assert.equal(shippingFor(0, liveConfig), 0)
    assert.equal(shippingFor(1498, liveConfig), 149)
    assert.equal(shippingFor(1499, liveConfig), 0)
    assert.equal(gstRateFor(2500, liveConfig), 5)
    assert.equal(gstRateFor(2501, liveConfig), 18)
  })
})
