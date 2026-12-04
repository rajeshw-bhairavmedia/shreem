import { useEffect, useState } from 'react'
import { FREE_SHIPPING_ABOVE, MAX_QUANTITY_PER_ITEM, SHIPPING_FEE } from '../../shared/store'
import { apiGet } from './api'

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

export type PricingSource = 'live' | 'cached' | 'fallback'

export interface PricingResult {
  config: PricingConfig
  source: PricingSource
}

const STORAGE_KEY = 'shreem-pricing-config'

/**
 * Static estimated fallback for storefront display only.
 * Do not use fallback GST tiers for official tax invoices.
 */
export const FALLBACK_PRICING_CONFIG: PricingConfig = {
  freeShippingAbove: FREE_SHIPPING_ABOVE,
  shippingFee: SHIPPING_FEE,
  maxQuantityPerItem: MAX_QUANTITY_PER_ITEM,
  gstRates: [
    { threshold: 2500, rate: 5 },
    { threshold: null, rate: 18 },
  ],
}

let liveConfig: PricingConfig | null = null
let inflight: Promise<PricingResult> | null = null

function isValidGstTier(raw: unknown): raw is GstRateTier {
  if (!raw || typeof raw !== 'object') return false
  const tier = raw as Record<string, unknown>
  const validThreshold = tier.threshold === null || (typeof tier.threshold === 'number' && Number.isFinite(tier.threshold) && tier.threshold >= 0)
  const validRate = typeof tier.rate === 'number' && Number.isFinite(tier.rate) && tier.rate >= 0
  return validThreshold && validRate
}

function isValidPricingConfig(raw: unknown): raw is PricingConfig {
  if (!raw || typeof raw !== 'object') return false
  const cfg = raw as Record<string, unknown>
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

function readCachedConfig(): PricingConfig | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isValidPricingConfig(parsed) ? parsed : null
  } catch {
    return null
  }
}

function writeCachedConfig(config: PricingConfig): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(config))
  } catch {
    // Storage may be unavailable in private browsing or restricted contexts.
  }
}

/**
 * Returns the best synchronously available pricing config:
 * 1. Live config already fetched in this session
 * 2. Last successful response from `sessionStorage`
 * 3. Static estimated fallback for storefront display
 */
export function getInitialPricingConfig(): PricingResult {
  if (liveConfig) return { config: liveConfig, source: 'live' }
  const cached = readCachedConfig()
  if (cached) return { config: cached, source: 'cached' }
  return { config: FALLBACK_PRICING_CONFIG, source: 'fallback' }
}

/**
 * Fetches live pricing configuration from `GET /api/config/pricing` with fallback order:
 * 1. Live backend response
 * 2. Last successful response from `sessionStorage`
 * 3. Static estimated fallback
 */
export function loadPricingConfig(): Promise<PricingResult> {
  if (liveConfig) return Promise.resolve({ config: liveConfig, source: 'live' })
  if (inflight) return inflight

  inflight = apiGet<unknown>('/api/config/pricing')
    .then((data): PricingResult => {
      if (!isValidPricingConfig(data)) {
        throw new Error('Invalid pricing configuration response.')
      }
      liveConfig = data
      writeCachedConfig(data)
      return { config: data, source: 'live' }
    })
    .catch((): PricingResult => {
      const cached = readCachedConfig()
      if (cached) return { config: cached, source: 'cached' }
      return { config: FALLBACK_PRICING_CONFIG, source: 'fallback' }
    })
    .finally(() => {
      inflight = null
    })

  return inflight
}

/** React hook for storefront pricing display (starts with cached/fallback, upgrades to live). */
export function usePricingConfig(): PricingResult {
  const [result, setResult] = useState<PricingResult>(getInitialPricingConfig)

  useEffect(() => {
    let cancelled = false
    loadPricingConfig().then((next) => {
      if (!cancelled) setResult(next)
    })
    return () => {
      cancelled = true
    }
  }, [])

  return result
}

/** Shipping is charged on the amount after any coupon discount. Matches backend `shippingFor`. */
export function shippingFor(
  subtotal: number,
  config: Pick<PricingConfig, 'freeShippingAbove' | 'shippingFee'> = FALLBACK_PRICING_CONFIG,
): number {
  return subtotal === 0 || subtotal >= config.freeShippingAbove ? 0 : config.shippingFee
}

/**
 * Resolves GST rate (%) from a tier table. Matches backend `gstRateFor`.
 * For official tax invoices, only pass verified/live `gstRates` — never estimated fallback rates.
 */
export function gstRateFor(unitPrice: number, gstRates: readonly GstRateTier[]): number {
  for (const tier of gstRates) {
    if (tier.threshold === null || unitPrice <= tier.threshold) {
      return tier.rate
    }
  }
  return gstRates[gstRates.length - 1].rate
}
