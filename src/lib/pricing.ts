import { useEffect, useState } from 'react'
import { apiGet, type ApiRequestOptions } from './api.js'

export interface GstRateTier {
  threshold: number | null
  rate: number
}

export interface PricingConfig {
  freeShippingAbove: number
  shippingFee: number
  maxQuantityPerItem: number
  gstRates: GstRateTier[]
}

export type PricingSource = 'live' | 'cache' | 'estimated'

export interface PricingResult {
  config: PricingConfig
  source: PricingSource
}

export const PRICING_CACHE_KEY = 'shreem-pricing-config-v1'

/**
 * Display-only fallback values used ONLY when both the backend and sessionStorage
 * cache are unavailable. Never used as checkout authority.
 */
export const ESTIMATED_PRICING_FALLBACK: PricingConfig = {
  freeShippingAbove: 999,
  shippingFee: 99,
  maxQuantityPerItem: 10,
  gstRates: [
    { threshold: 2500, rate: 5 },
    { threshold: null, rate: 18 },
  ],
}

export function isValidPricingConfig(value: unknown): value is PricingConfig {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  if (
    typeof v.freeShippingAbove !== 'number' ||
    typeof v.shippingFee !== 'number' ||
    typeof v.maxQuantityPerItem !== 'number' ||
    !Array.isArray(v.gstRates) ||
    v.gstRates.length === 0
  ) {
    return false
  }
  return v.gstRates.every(
    (t) =>
      t &&
      typeof t === 'object' &&
      ((t as Record<string, unknown>).threshold === null ||
        typeof (t as Record<string, unknown>).threshold === 'number') &&
      typeof (t as Record<string, unknown>).rate === 'number',
  )
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null
  } catch {
    return null
  }
}

export function readCachedPricing(storage: StorageLike | null = defaultStorage()): PricingConfig | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(PRICING_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return isValidPricingConfig(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function writeCachedPricing(config: PricingConfig, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return
  try {
    storage.setItem(PRICING_CACHE_KEY, JSON.stringify(config))
  } catch {
    // Ignore storage quota / private mode errors.
  }
}

/**
 * Fallback order:
 * 1. Live fetch from GET /api/config/pricing (and cache in sessionStorage)
 * 2. Last successful response from sessionStorage cache
 * 3. Static display-only fallback (marked source: 'estimated')
 */
export async function loadPricingConfig(
  options: { storage?: StorageLike | null; apiOptions?: ApiRequestOptions } = {},
): Promise<PricingResult> {
  const storage = options.storage !== undefined ? options.storage : defaultStorage()
  try {
    const live = await apiGet<unknown>('/api/config/pricing', options.apiOptions)
    if (isValidPricingConfig(live)) {
      writeCachedPricing(live, storage)
      return { config: live, source: 'live' }
    }
  } catch {
    // Fall through to cache / estimated fallback.
  }

  const cached = readCachedPricing(storage)
  if (cached) {
    return { config: cached, source: 'cache' }
  }

  return { config: ESTIMATED_PRICING_FALLBACK, source: 'estimated' }
}

/** Shipping is charged on the amount after any coupon discount. */
export function shippingFor(subtotal: number, config: PricingConfig): number {
  return subtotal === 0 || subtotal >= config.freeShippingAbove ? 0 : config.shippingFee
}

export function gstRateFor(unitPrice: number, config: PricingConfig): number {
  for (const tier of config.gstRates) {
    if (tier.threshold === null || unitPrice <= tier.threshold) {
      return tier.rate
    }
  }
  return config.gstRates[config.gstRates.length - 1].rate
}

let inFlightPricing: Promise<PricingResult> | null = null
let resolvedPricing: PricingResult | null = null

export function resetPricingClientState(): void {
  inFlightPricing = null
  resolvedPricing = null
}

function getSharedPricing(): Promise<PricingResult> {
  if (resolvedPricing?.source === 'live') return Promise.resolve(resolvedPricing)
  if (!inFlightPricing) {
    inFlightPricing = loadPricingConfig().then((result) => {
      resolvedPricing = result
      inFlightPricing = null
      return result
    })
  }
  return inFlightPricing
}

export function usePricing(): {
  config: PricingConfig
  source: PricingSource
  loading: boolean
} {
  const [state, setState] = useState<{ config: PricingConfig; source: PricingSource; loading: boolean }>(() => {
    if (resolvedPricing) {
      return { config: resolvedPricing.config, source: resolvedPricing.source, loading: false }
    }
    const cached = readCachedPricing()
    if (cached) {
      return { config: cached, source: 'cache', loading: true }
    }
    return { config: ESTIMATED_PRICING_FALLBACK, source: 'estimated', loading: true }
  })

  useEffect(() => {
    let cancelled = false
    getSharedPricing().then((result) => {
      if (!cancelled) {
        setState({ config: result.config, source: result.source, loading: false })
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  return state
}
