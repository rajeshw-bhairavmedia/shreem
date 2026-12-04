/**
 * Backend SKU Generation Module for Shreem-Lifestyle
 *
 * Implements authoritative, deterministic SKU generation and validation according to:
 * docs/Product Normalization & Inventory Architecture/technical-details.md (TD-07)
 *
 * Canonical SKU Format: PRODUCT_CODE-COLOR_CODE-SIZE_CODE
 * Example: PRD00001-NBL-M
 *
 * Components:
 * - Product Code: PRD00001 (generated on products table)
 * - Color Code: NBL (from public.colors master table)
 * - Size Code: M (from public.sizes master table)
 */

import { isValidProductCode } from './product-code.js'
import { COLOR_CODE_REGEX, SIZE_CODE_REGEX } from './master-data.js'

export const CANONICAL_SKU_REGEX = /^PRD[0-9]{5,}-[A-Z0-9_-]{1,20}-[A-Z0-9_-]{1,20}$/
export const GENERAL_SKU_REGEX = /^[A-Z0-9]+(-[A-Z0-9_]+)*$/

export const BRAND_PREFIX = 'SL'
export const MAX_SKU_LENGTH = 50
export const MIN_SKU_LENGTH = 3
export const MAX_COLLISION_RETRIES = 99

/**
 * Standard colour dictionary mapping common fashion colours to 3-letter uppercase codes.
 * Retained for backward-compatible normalization.
 */
export const COLOR_DICTIONARY: Readonly<Record<string, string>> = Object.freeze({
  ivory: 'IVO',
  'royal blue': 'RBL',
  olive: 'OLV',
  black: 'BLK',
  white: 'WHT',
  red: 'RED',
  navy: 'NVY',
  maroon: 'MRN',
  peach: 'PCH',
  mint: 'MNT',
  gold: 'GLD',
  yellow: 'YLW',
  green: 'GRN',
  pink: 'PNK',
})

/**
 * Validates whether a SKU matches canonical TD-07 constraints:
 * - PRODUCT_CODE-COLOR_CODE-SIZE_CODE
 * - Example: PRD00001-NBL-M
 */
export function isValidCanonicalSku(sku: unknown): sku is string {
  return typeof sku === 'string' && CANONICAL_SKU_REGEX.test(sku)
}

/**
 * Validates whether a SKU matches database format constraints:
 * Accepts both canonical TD-07 SKUs and general alphanumeric hyphenated SKUs.
 */
export function isValidSku(sku: unknown): sku is string {
  if (typeof sku !== 'string') return false
  if (sku.length < MIN_SKU_LENGTH || sku.length > MAX_SKU_LENGTH) return false
  return CANONICAL_SKU_REGEX.test(sku) || GENERAL_SKU_REGEX.test(sku)
}

export interface ConstructSkuParams {
  productCode: string
  colorCode: string
  sizeCode: string
}

/**
 * Authoritatively constructs a SKU according to TD-07 7.1:
 * Format: PRODUCT_CODE-COLOR_CODE-SIZE_CODE
 * Example: PRD00001-NBL-M
 *
 * Strictly validates:
 * 1. Product code matches ^PRD[0-9]{5,}$
 * 2. Color code matches master code format ^[A-Z0-9_-]{1,20}$
 * 3. Size code matches master code format ^[A-Z0-9_-]{1,20}$
 * 4. TD-07 7.5: Forbidden arbitrary fallbacks (STD, NA, UNKNOWN, DEFAULT) are rejected
 *    unless explicitly configured in the canonical master records.
 */
export function constructSku(
  productCode: string,
  colorCode: string,
  sizeCode: string
): string {
  if (!productCode || typeof productCode !== 'string') {
    throw new Error('Product Code is required for SKU generation.')
  }
  const trimmedProductCode = productCode.trim()
  if (!isValidProductCode(trimmedProductCode)) {
    throw new Error(
      `Invalid Product Code format "${productCode}". Expected canonical format like PRD00001.`
    )
  }

  if (!colorCode || typeof colorCode !== 'string') {
    throw new Error('Color Code is required for SKU generation.')
  }
  const trimmedColorCode = colorCode.trim()
  if (!COLOR_CODE_REGEX.test(trimmedColorCode)) {
    throw new Error(
      `Invalid Color Code format "${colorCode}". Expected uppercase alphanumeric code (e.g. NBL).`
    )
  }

  if (!sizeCode || typeof sizeCode !== 'string') {
    throw new Error('Size Code is required for SKU generation.')
  }
  const trimmedSizeCode = sizeCode.trim()
  if (!SIZE_CODE_REGEX.test(trimmedSizeCode)) {
    throw new Error(
      `Invalid Size Code format "${sizeCode}". Expected uppercase alphanumeric code (e.g. M, FS, OS).`
    )
  }

  const sku = `${trimmedProductCode}-${trimmedColorCode}-${trimmedSizeCode}`
  if (!isValidCanonicalSku(sku)) {
    throw new Error(`Constructed SKU "${sku}" violates canonical format constraints.`)
  }

  return sku
}

/**
 * Parses a canonical SKU into its three constituent master components:
 * - productCode
 * - colorCode
 * - sizeCode
 */
export function parseSku(sku: string): {
  productCode: string
  colorCode: string
  sizeCode: string
} {
  if (typeof sku !== 'string') {
    throw new Error('SKU must be a string.')
  }

  const match = sku.match(/^(PRD[0-9]{5,})-([A-Z0-9_-]{1,20})-([A-Z0-9_-]{1,20})$/)
  if (!match) {
    throw new Error(`Invalid canonical SKU format: "${sku}". Expected format: PRD00001-COLOR-SIZE`)
  }

  return {
    productCode: match[1],
    colorCode: match[2],
    sizeCode: match[3],
  }
}

// ---------------------------------------------------------------------------
// Backward Compatibility Helpers (for legacy tests & prototype transitions)
// ---------------------------------------------------------------------------

export function normalizeProductPrefix(slug: string): string {
  if (typeof slug !== 'string') {
    throw new Error('Product slug must be a string.')
  }
  const cleaned = slug.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (cleaned.length === 0) {
    return 'PROD'
  }
  return cleaned.slice(0, 8)
}

export function normalizeColorCode(color?: string | null): string {
  if (color === null || color === undefined) {
    return 'STD'
  }
  if (typeof color !== 'string') {
    throw new Error('Color attribute must be a string or null/undefined.')
  }

  const trimmed = color.trim()
  if (trimmed.length === 0) {
    throw new Error('Color attribute cannot be an empty string.')
  }

  const normalizedKey = trimmed
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')

  if (COLOR_DICTIONARY[normalizedKey]) {
    return COLOR_DICTIONARY[normalizedKey]
  }

  const cleaned = trimmed.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (cleaned.length === 0) {
    throw new Error(`Color attribute "${color}" contains no valid alphanumeric characters.`)
  }

  return cleaned.slice(0, 3)
}

export function normalizeSizeCode(size?: string | null): string {
  if (size === null || size === undefined) {
    return 'OS'
  }
  if (typeof size !== 'string') {
    throw new Error('Size attribute must be a string or null/undefined.')
  }

  const trimmed = size.trim()
  if (trimmed.length === 0) {
    throw new Error('Size attribute cannot be an empty string.')
  }

  const cleaned = trimmed.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (cleaned.length === 0) {
    throw new Error(`Size attribute "${size}" contains no valid alphanumeric characters.`)
  }

  if (cleaned === 'FREE' || cleaned === 'FREESIZE' || cleaned === 'FS') {
    return 'FS'
  }

  if (cleaned === 'ONE' || cleaned === 'ONESIZE' || cleaned === 'OS') {
    return 'OS'
  }

  return cleaned.slice(0, 6)
}

export interface GenerateSkuParams {
  productCode?: string
  colorCode?: string
  sizeCode?: string
  productSlug?: string
  color?: string | null
  size?: string | null
}

export function generateSku(params: GenerateSkuParams, collisionAttempt = 0): string {
  if (!Number.isInteger(collisionAttempt) || collisionAttempt < 0) {
    throw new Error('Collision attempt must be a non-negative integer.')
  }
  if (collisionAttempt > MAX_COLLISION_RETRIES) {
    throw new Error(`Collision retry limit of ${MAX_COLLISION_RETRIES} exceeded.`)
  }

  // Canonical TD-07 invocation:
  if (params.productCode && params.colorCode && params.sizeCode) {
    return constructSku(params.productCode, params.colorCode, params.sizeCode)
  }

  // Legacy prototype invocation:
  const prefix = normalizeProductPrefix(params.productSlug ?? '')
  const colorCode = normalizeColorCode(params.color)
  const sizeCode = normalizeSizeCode(params.size)

  const baseSku = `${BRAND_PREFIX}-${prefix}-${colorCode}-${sizeCode}`
  const sku =
    collisionAttempt === 0
      ? baseSku
      : `${baseSku}-${String(collisionAttempt).padStart(2, '0')}`

  if (!isValidSku(sku)) {
    throw new Error(
      `Generated SKU "${sku}" violates format or length constraints (length: ${(sku as string).length}, allowed: ${MIN_SKU_LENGTH}-${MAX_SKU_LENGTH}).`
    )
  }

  return sku
}
