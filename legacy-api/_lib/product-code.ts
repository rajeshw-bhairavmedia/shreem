/**
 * Backend Product Code Module for Shreem-Lifestyle
 *
 * Implements authoritative Product Code format and validation according to:
 * docs/Product Normalization & Inventory Architecture/technical-details.md (TD-03)
 *
 * Product Code Format: PRD00001, PRD00002, ...
 */

export const PRODUCT_CODE_PREFIX = 'PRD'
export const MIN_SEQUENCE_DIGITS = 5
export const PRODUCT_CODE_REGEX = /^PRD[0-9]{5,}$/

/**
 * Formats a sequential number into a canonical Product Code string.
 * Example: 1 -> 'PRD00001', 99999 -> 'PRD99999', 100000 -> 'PRD100000'
 */
export function formatProductCode(seqVal: number | bigint): string {
  const num = typeof seqVal === 'bigint' ? seqVal : Math.floor(seqVal)
  if (num <= 0 || !Number.isFinite(Number(num))) {
    throw new Error(`Invalid sequence value for product code: ${seqVal}. Must be a positive integer.`)
  }
  const str = num.toString()
  const padded = str.padStart(Math.max(MIN_SEQUENCE_DIGITS, str.length), '0')
  return `${PRODUCT_CODE_PREFIX}${padded}`
}

/**
 * Validates whether a given string is a valid canonical Product Code.
 */
export function isValidProductCode(code: unknown): code is string {
  return typeof code === 'string' && PRODUCT_CODE_REGEX.test(code)
}

/**
 * Parses the numeric sequence value from a Product Code.
 * Example: 'PRD00042' -> 42
 */
export function parseProductCode(code: string): number {
  if (!isValidProductCode(code)) {
    throw new Error(`Invalid product code format: "${code}". Expected format: PRD00001`)
  }
  const digits = code.slice(PRODUCT_CODE_PREFIX.length)
  return parseInt(digits, 10)
}

/**
 * Validates product creation payload to ensure client-side Product Code overrides are rejected.
 * According to TD-03 3.2 and TD-09 9.3: Frontend/clients must never supply or control Product Code.
 */
export function validateProductCreationPayload(payload: Record<string, unknown>): void {
  if ('product_code' in payload && payload.product_code !== undefined && payload.product_code !== null) {
    throw new Error('Client-provided Product Codes are not accepted. Product Code is backend-generated.')
  }
  if ('productCode' in payload && payload.productCode !== undefined && payload.productCode !== null) {
    throw new Error('Client-provided Product Codes are not accepted. Product Code is backend-generated.')
  }
}
