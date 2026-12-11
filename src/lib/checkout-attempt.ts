/**
 * Checkout-attempt idempotency management (separate from `shreem-cart-id`).
 *
 * Stored in `sessionStorage` under `shreem-checkout-attempt` as `{ key, fingerprint }`:
 * - Retries of identical checkout details reuse the same UUID key.
 * - Changing cart items, quantities, coupon, or delivery address changes the fingerprint
 *   and mints a fresh UUID key.
 * - Cleared after successful payment or a terminal failure (`retryWithNewKey: true`).
 */

export const CHECKOUT_ATTEMPT_KEY = 'shreem-checkout-attempt'

export interface CheckoutAttempt {
  key: string
  fingerprint: string
}

export interface CheckoutFingerprintItem {
  slug: string
  variantId?: string
  size?: string
  color?: string
  quantity: number
}

export interface CheckoutFingerprintAddress {
  full_name?: string
  name?: string
  phone?: string
  line1?: string
  line2?: string
  city?: string
  state?: string
  pincode?: string
}

export interface CheckoutFingerprintInput {
  items: CheckoutFingerprintItem[]
  couponCode?: string | null
  address: CheckoutFingerprintAddress
}

export interface CheckoutAttemptOptions {
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  generateKey?: () => string
}

function normalizePhone(raw: string | undefined): string {
  return (raw ?? '')
    .replace(/[\s-]/g, '')
    .replace(/^(\+91|91|0)(?=\d{10}$)/, '')
}

function normalizeText(raw: string | undefined): string {
  return (raw ?? '').trim().replace(/\s+/g, ' ')
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : undefined
  } catch {
    return undefined
  }
}

function defaultGenerateKey(): string {
  return crypto.randomUUID()
}

/**
 * Builds a deterministic fingerprint for the current checkout attempt from
 * sorted cart items, coupon code, and normalized delivery address.
 */
export function buildCheckoutFingerprint(input: CheckoutFingerprintInput): string {
  const normalizedItems = input.items
    .map((item) => {
      const variantId = (item.variantId ?? '').trim()
      const slug = (item.slug ?? '').trim()
      return {
        identity: variantId || slug,
        variantId,
        slug,
        size: (item.size ?? '').trim().toLowerCase(),
        color: (item.color ?? '').trim().toLowerCase(),
        quantity: Number(item.quantity) || 0,
      }
    })
    .sort((a, b) => {
      return (
        a.identity.localeCompare(b.identity) ||
        a.slug.localeCompare(b.slug) ||
        a.size.localeCompare(b.size) ||
        a.color.localeCompare(b.color) ||
        a.quantity - b.quantity
      )
    })

  const couponCode = (input.couponCode ?? '').trim().toUpperCase()
  const address = {
    name: normalizeText(input.address.full_name ?? input.address.name).toLowerCase(),
    phone: normalizePhone(input.address.phone),
    line1: normalizeText(input.address.line1).toLowerCase(),
    line2: normalizeText(input.address.line2).toLowerCase(),
    city: normalizeText(input.address.city).toLowerCase(),
    state: normalizeText(input.address.state).toLowerCase(),
    pincode: (input.address.pincode ?? '').trim(),
  }

  return JSON.stringify({
    items: normalizedItems,
    couponCode,
    address,
  })
}

function readStoredAttempt(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined,
): CheckoutAttempt | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(CHECKOUT_ATTEMPT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CheckoutAttempt> | null
    if (
      !parsed ||
      typeof parsed.key !== 'string' ||
      typeof parsed.fingerprint !== 'string'
    ) {
      return null
    }
    const trimmedKey = parsed.key.trim()
    if (trimmedKey.length < 1 || trimmedKey.length > 128) {
      return null
    }
    return { key: trimmedKey, fingerprint: parsed.fingerprint }
  } catch {
    return null
  }
}

function writeStoredAttempt(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined,
  attempt: CheckoutAttempt,
): void {
  if (!storage) return
  try {
    storage.setItem(CHECKOUT_ATTEMPT_KEY, JSON.stringify(attempt))
  } catch {
    // Storage unavailable (e.g. private browsing quota); checkout still proceeds in-memory.
  }
}

/**
 * Returns the existing checkout attempt key if the fingerprint matches,
 * or mints and persists a fresh UUID key when checkout details changed.
 */
export function getOrCreateCheckoutAttempt(
  input: CheckoutFingerprintInput,
  options: CheckoutAttemptOptions = {},
): CheckoutAttempt {
  const storage = options.storage ?? defaultStorage()
  const generateKey = options.generateKey ?? defaultGenerateKey
  const fingerprint = buildCheckoutFingerprint(input)

  const existing = readStoredAttempt(storage)
  if (existing && existing.fingerprint === fingerprint) {
    return existing
  }

  const next: CheckoutAttempt = {
    key: generateKey().trim(),
    fingerprint,
  }
  writeStoredAttempt(storage, next)
  return next
}

/** Forces a fresh checkout-attempt UUID key for the given checkout details. */
export function rotateCheckoutAttempt(
  input: CheckoutFingerprintInput,
  options: CheckoutAttemptOptions = {},
): CheckoutAttempt {
  const storage = options.storage ?? defaultStorage()
  const generateKey = options.generateKey ?? defaultGenerateKey
  const next: CheckoutAttempt = {
    key: generateKey().trim(),
    fingerprint: buildCheckoutFingerprint(input),
  }
  writeStoredAttempt(storage, next)
  return next
}

/** Clears the persisted checkout attempt (after successful payment or terminal failure). */
export function clearCheckoutAttempt(
  options: Pick<CheckoutAttemptOptions, 'storage'> = {},
): void {
  const storage = options.storage ?? defaultStorage()
  if (!storage) return
  try {
    storage.removeItem(CHECKOUT_ATTEMPT_KEY)
  } catch {
    // Storage unavailable.
  }
}
