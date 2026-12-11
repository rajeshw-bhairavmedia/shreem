import { useEffect, useState } from 'react'
import { apiGet, type ApiRequestOptions } from './api.js'

export interface GstRateTier {
  /** Inclusive upper unit-price threshold (₹), or null for everything above the previous tier. */
  threshold: number | null
  /** GST rate percentage (e.g. 5 or 18). */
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
 * cache are unavailable. Never used as checkout authority or for official tax invoices.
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

/** Alias for `ESTIMATED_PRICING_FALLBACK` matching the staging pricing module. */
export const FALLBACK_PRICING_CONFIG: PricingConfig = ESTIMATED_PRICING_FALLBACK

function isValidGstTier(raw: unknown): raw is GstRateTier {
  if (!raw || typeof raw !== 'object') return false
  const tier = raw as Record<string, unknown>
  const validThreshold =
    tier.threshold === null ||
    (typeof tier.threshold === 'number' && Number.isFinite(tier.threshold) && tier.threshold >= 0)
  const validRate = typeof tier.rate === 'number' && Number.isFinite(tier.rate) && tier.rate >= 0
  return validThreshold && validRate
}

export function isValidPricingConfig(value: unknown): value is PricingConfig {
  if (!value || typeof value !== 'object') return false
  const cfg = value as Record<string, unknown>
  return (
    typeof cfg.freeShippingAbove === 'number' &&
    Number.isFinite(cfg.freeShippingAbove) &&
    cfg.freeShippingAbove >= 0 &&
    typeof cfg.shippingFee === 'number' &&
    Number.isFinite(cfg.shippingFee) &&
    cfg.shippingFee >= 0 &&
    typeof cfg.maxQuantityPerItem === 'number' &&
    Number.isInteger(cfg.maxQuantityPerItem) &&
    cfg.maxQuantityPerItem >= 1 &&
    Array.isArray(cfg.gstRates) &&
    cfg.gstRates.length > 0 &&
    cfg.gstRates.every(isValidGstTier)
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

export function readCachedPricing(
  storage: StorageLike | null = defaultStorage(),
): PricingConfig | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(PRICING_CACHE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isValidPricingConfig(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function writeCachedPricing(
  config: PricingConfig,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return
  try {
    storage.setItem(PRICING_CACHE_KEY, JSON.stringify(config))
  } catch {
    // Ignore storage quota / private mode errors.
  }
}

let inFlightPricing: Promise<PricingResult> | null = null
let resolvedPricing: PricingResult | null = null

export function resetPricingClientState(): void {
  inFlightPricing = null
  resolvedPricing = null
}

/**
 * Returns the best synchronously available pricing config:
 * 1. Live config already fetched in this session
 * 2. Last successful response from `sessionStorage`
 * 3. Static estimated fallback for storefront display
 */
export function getInitialPricingConfig(): PricingResult {
  if (resolvedPricing) return resolvedPricing
  const cached = readCachedPricing()
  if (cached) return { config: cached, source: 'cache' }
  return { config: ESTIMATED_PRICING_FALLBACK, source: 'estimated' }
}

/**
 * Fetches live pricing configuration from `GET /api/config/pricing` with fallback order:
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

/** Shipping is charged on the amount after any coupon discount. Matches backend `shippingFor`. */
export function shippingFor(
  subtotal: number,
  config: Pick<PricingConfig, 'freeShippingAbove' | 'shippingFee'> = ESTIMATED_PRICING_FALLBACK,
): number {
  return subtotal === 0 || subtotal >= config.freeShippingAbove ? 0 : config.shippingFee
}

/**
 * Resolves GST rate (%) from a pricing config or tier table. Matches backend `gstRateFor`.
 * For official tax invoices, only pass verified/live pricing — never estimated fallback rates.
 */
export function gstRateFor(
  unitPrice: number,
  configOrRates: PricingConfig | readonly GstRateTier[],
): number {
  const tiers: readonly GstRateTier[] = 'gstRates' in configOrRates ? configOrRates.gstRates : configOrRates
  for (const tier of tiers) {
    if (tier.threshold === null || unitPrice <= tier.threshold) {
      return tier.rate
    }
  }
  return tiers[tiers.length - 1].rate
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

/** React hook for storefront pricing display (starts with cached/estimated, upgrades to live). */
export function usePricing(): {
  config: PricingConfig
  source: PricingSource
  loading: boolean
} {
  const [state, setState] = useState<{
    config: PricingConfig
    source: PricingSource
    loading: boolean
  }>(() => {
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

/** Alias for `usePricing` matching the staging pricing hook name. */
export const usePricingConfig = usePricing
