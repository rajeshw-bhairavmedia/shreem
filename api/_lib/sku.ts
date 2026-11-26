/**
 * Backend SKU Generation Module for Shreem-Lifestyle
 *
 * Implements authoritative, deterministic SKU generation according to:
 * docs/architecture/ph-02-02/TECH_PLAN.md (Sections 5 & 6)
 *
 * SKU Format: SL-<PRODUCT_PREFIX>-<COLOR_CODE>-<SIZE_CODE>[-<COLLISION_SUFFIX>]
 * Example: SL-IVORYCHI-IVO-M or SL-IVORYCHI-IVO-M-01
 */

export const BRAND_PREFIX = 'SL'
export const MAX_SKU_LENGTH = 50
export const MIN_SKU_LENGTH = 3
export const MAX_COLLISION_RETRIES = 99
export const SKU_REGEX = /^[A-Z0-9]+(-[A-Z0-9]+)*$/

/**
 * Standard colour dictionary mapping common fashion colours to 3-letter uppercase codes.
 * Keys are normalized to lowercase trimmed strings with single spaces.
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
 * Normalizes an authoritative product slug into an uppercase alphanumeric prefix
 * of up to 8 characters. Defaults to 'PROD' if no alphanumeric characters exist.
 *
 * Examples:
 * - 'ivory-chiffon-saree' -> 'IVORYCHI'
 * - 'royal-blue-silk-anarkali' -> 'ROYALBLU'
 * - 'kurti' -> 'KURTI'
 * - '---' -> 'PROD'
 */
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

/**
 * Normalizes a colour attribute to an uppercase 3-character code.
 *
 * If colour is null, undefined, or explicitly absent (product has no colour), returns 'STD'.
 * If colour is provided as a non-empty string, matches against COLOR_DICTIONARY or falls
 * back to the first 3 alphanumeric characters.
 *
 * Empty strings or strings with no alphanumeric characters throw an error.
 */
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

  // Normalize separators and whitespace for dictionary lookup
  const normalizedKey = trimmed
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')

  if (COLOR_DICTIONARY[normalizedKey]) {
    return COLOR_DICTIONARY[normalizedKey]
  }

  // Fallback: first 3 uppercase alphanumeric characters
  const cleaned = trimmed.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (cleaned.length === 0) {
    throw new Error(`Color attribute "${color}" contains no valid alphanumeric characters.`)
  }

  return cleaned.slice(0, 3)
}

/**
 * Normalizes a size attribute to an uppercase alphanumeric code (up to 6 characters).
 *
 * If size is null, undefined, or explicitly absent (unsized product), returns 'OS'.
 * Handles aliases:
 * - 'Free Size', 'FREESIZE', 'FREE', 'FS' -> 'FS'
 * - 'One Size', 'ONESIZE', 'ONE', 'OS' -> 'OS'
 * - Standard sizes: 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', etc.
 *
 * Empty strings or strings with no alphanumeric characters throw an error.
 */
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

/**
 * Validates whether a SKU matches database constraints:
 * - Length between 3 and 50 characters
 * - Uppercase alphanumeric segments separated by single hyphens
 */
export function isValidSku(sku: string): boolean {
  return (
    typeof sku === 'string' &&
    sku.length >= MIN_SKU_LENGTH &&
    sku.length <= MAX_SKU_LENGTH &&
    SKU_REGEX.test(sku)
  )
}

export interface GenerateSkuParams {
  productSlug: string
  color?: string | null
  size?: string | null
}

/**
 * Deterministically generates a candidate SKU for a product variant.
 *
 * If collisionAttempt is 0, generates the base SKU:
 *   SL-<PRODUCT_PREFIX>-<COLOR_CODE>-<SIZE_CODE>
 *
 * If collisionAttempt > 0, appends a zero-padded 2-digit suffix:
 *   SL-<PRODUCT_PREFIX>-<COLOR_CODE>-<SIZE_CODE>-01
 *   SL-<PRODUCT_PREFIX>-<COLOR_CODE>-<SIZE_CODE>-02
 *
 * Throws if collisionAttempt exceeds MAX_COLLISION_RETRIES (99) or the SKU violates constraints.
 */
export function generateSku(params: GenerateSkuParams, collisionAttempt = 0): string {
  if (!Number.isInteger(collisionAttempt) || collisionAttempt < 0) {
    throw new Error('Collision attempt must be a non-negative integer.')
  }
  if (collisionAttempt > MAX_COLLISION_RETRIES) {
    throw new Error(`Collision retry limit of ${MAX_COLLISION_RETRIES} exceeded.`)
  }

  const prefix = normalizeProductPrefix(params.productSlug)
  const colorCode = normalizeColorCode(params.color)
  const sizeCode = normalizeSizeCode(params.size)

  const baseSku = `${BRAND_PREFIX}-${prefix}-${colorCode}-${sizeCode}`
  const sku =
    collisionAttempt === 0
      ? baseSku
      : `${baseSku}-${String(collisionAttempt).padStart(2, '0')}`

  if (!isValidSku(sku)) {
    throw new Error(
      `Generated SKU "${sku}" violates format or length constraints (length: ${sku.length}, allowed: ${MIN_SKU_LENGTH}-${MAX_SKU_LENGTH}).`
    )
  }

  return sku
}
