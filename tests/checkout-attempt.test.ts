import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CHECKOUT_ATTEMPT_KEY,
  buildCheckoutFingerprint,
  clearCheckoutAttempt,
  getOrCreateCheckoutAttempt,
  rotateCheckoutAttempt,
  type CheckoutFingerprintInput,
} from '../src/lib/checkout-attempt.js'

function makeMemoryStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
  }
}

const baseInput: CheckoutFingerprintInput = {
  items: [
    { slug: 'banarasi-saree', variantId: 'var-2', size: 'Free Size', color: 'Crimson Red', quantity: 1 },
    { slug: 'silk-dupatta', variantId: 'var-1', size: 'M', color: 'Gold', quantity: 2 },
  ],
  couponCode: 'FESTIVE10',
  address: {
    full_name: 'Priya Sharma',
    phone: '9876543210',
    line1: '123 MG Road',
    line2: 'Apt 4B',
    city: 'Bengaluru',
    state: 'Karnataka',
    pincode: '560001',
  },
}

test('src/lib/checkout-attempt.ts — checkout-attempt idempotency helper', async (t) => {
  await t.test('uses shreem-checkout-attempt storage key (separate from shreem-cart-id)', () => {
    assert.equal(CHECKOUT_ATTEMPT_KEY, 'shreem-checkout-attempt')
    assert.notEqual(CHECKOUT_ATTEMPT_KEY, 'shreem-cart-id')
  })

  await t.test('fingerprint is order-independent for cart items and normalizes coupon & address', () => {
    const fp1 = buildCheckoutFingerprint(baseInput)
    const fp2 = buildCheckoutFingerprint({
      items: [
        { slug: 'silk-dupatta', variantId: 'var-1', size: ' m ', color: 'GOLD', quantity: 2 },
        { slug: 'banarasi-saree', variantId: 'var-2', size: 'free size', color: 'crimson red', quantity: 1 },
      ],
      couponCode: '  festive10 ',
      address: {
        full_name: '  Priya   Sharma ',
        phone: '+91 98765-43210',
        line1: '123 MG Road ',
        line2: ' Apt 4B',
        city: 'bengaluru',
        state: 'Karnataka',
        pincode: ' 560001 ',
      },
    })
    assert.equal(fp1, fp2)
  })

  await t.test('reuses the same key for retries of identical checkout details', () => {
    const storage = makeMemoryStorage()
    let counter = 0
    const generateKey = () => `uuid-attempt-${++counter}`

    const first = getOrCreateCheckoutAttempt(baseInput, { storage, generateKey })
    const retry = getOrCreateCheckoutAttempt(baseInput, { storage, generateKey })

    assert.equal(first.key, 'uuid-attempt-1')
    assert.equal(retry.key, 'uuid-attempt-1')
    assert.equal(counter, 1)
    assert.ok(storage.getItem(CHECKOUT_ATTEMPT_KEY))
  })

  await t.test('mints a new key when cart items, quantity, coupon, or address change', () => {
    const storage = makeMemoryStorage()
    let counter = 0
    const generateKey = () => `uuid-attempt-${++counter}`

    const initial = getOrCreateCheckoutAttempt(baseInput, { storage, generateKey })
    assert.equal(initial.key, 'uuid-attempt-1')

    // Quantity change
    const qtyChanged = getOrCreateCheckoutAttempt(
      {
        ...baseInput,
        items: [
          { ...baseInput.items[0], quantity: 2 },
          baseInput.items[1],
        ],
      },
      { storage, generateKey },
    )
    assert.equal(qtyChanged.key, 'uuid-attempt-2')

    // Coupon change
    const couponChanged = getOrCreateCheckoutAttempt(
      { ...baseInput, couponCode: null },
      { storage, generateKey },
    )
    assert.equal(couponChanged.key, 'uuid-attempt-3')

    // Address change
    const addressChanged = getOrCreateCheckoutAttempt(
      {
        ...baseInput,
        address: { ...baseInput.address, pincode: '560002' },
      },
      { storage, generateKey },
    )
    assert.equal(addressChanged.key, 'uuid-attempt-4')
  })

  await t.test('clearCheckoutAttempt clears storage so next attempt mints a fresh key', () => {
    const storage = makeMemoryStorage()
    let counter = 0
    const generateKey = () => `uuid-attempt-${++counter}`

    const first = getOrCreateCheckoutAttempt(baseInput, { storage, generateKey })
    assert.equal(first.key, 'uuid-attempt-1')

    clearCheckoutAttempt({ storage })
    assert.equal(storage.getItem(CHECKOUT_ATTEMPT_KEY), null)

    const afterClear = getOrCreateCheckoutAttempt(baseInput, { storage, generateKey })
    assert.equal(afterClear.key, 'uuid-attempt-2')
  })

  await t.test('rotateCheckoutAttempt forces a fresh key even for identical details', () => {
    const storage = makeMemoryStorage()
    let counter = 0
    const generateKey = () => `uuid-attempt-${++counter}`

    const first = getOrCreateCheckoutAttempt(baseInput, { storage, generateKey })
    const rotated = rotateCheckoutAttempt(baseInput, { storage, generateKey })
    const subsequent = getOrCreateCheckoutAttempt(baseInput, { storage, generateKey })

    assert.equal(first.key, 'uuid-attempt-1')
    assert.equal(rotated.key, 'uuid-attempt-2')
    assert.equal(subsequent.key, 'uuid-attempt-2')
  })

  await t.test('recovers safely from corrupted storage data or throwing storage', () => {
    const storage = makeMemoryStorage()
    storage.setItem(CHECKOUT_ATTEMPT_KEY, '{not-valid-json')
    const recovered = getOrCreateCheckoutAttempt(baseInput, {
      storage,
      generateKey: () => 'uuid-recovered',
    })
    assert.equal(recovered.key, 'uuid-recovered')

    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: () => {
        throw new Error('SecurityError')
      },
    }
    const inMemory = getOrCreateCheckoutAttempt(baseInput, {
      storage: throwingStorage,
      generateKey: () => 'uuid-in-memory',
    })
    assert.equal(inMemory.key, 'uuid-in-memory')
    assert.doesNotThrow(() => clearCheckoutAttempt({ storage: throwingStorage }))
  })
})
