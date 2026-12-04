import { HttpError } from './http.js'

export const COLOR_CODE_REGEX = /^[A-Z0-9_-]{1,20}$/
export const SIZE_CODE_REGEX = /^[A-Z0-9_-]{1,20}$/
export const HEX_CODE_REGEX = /^#[0-9A-Fa-f]{6}$/

export interface ColorInput {
  name: unknown
  code: unknown
  hex_code?: unknown
  hexCode?: unknown
  is_active?: unknown
  isActive?: unknown
}

export interface ValidatedColor {
  name: string
  code: string
  hex_code: string
  is_active: boolean
}

export interface SizeInput {
  name: unknown
  code: unknown
  is_active?: unknown
  isActive?: unknown
}

export interface ValidatedSize {
  name: string
  code: string
  is_active: boolean
}

/**
 * Validates and normalizes color creation/update payload according to TD-04.
 */
export function validateColorPayload(
  body: unknown,
  isUpdate = false
): ValidatedColor {
  if (!body || typeof body !== 'object') {
    throw new HttpError(400, 'Invalid request body. JSON object expected.')
  }

  const payload = body as ColorInput

  // Validate Name
  if (!isUpdate || payload.name !== undefined) {
    if (typeof payload.name !== 'string' || payload.name.trim().length === 0) {
      throw new HttpError(400, 'Color name is required and cannot be empty.')
    }
  }
  const name = typeof payload.name === 'string' ? payload.name.trim() : ''

  // Validate Code
  if (!isUpdate || payload.code !== undefined) {
    if (typeof payload.code !== 'string' || payload.code.trim().length === 0) {
      throw new HttpError(400, 'Color code is required and cannot be empty.')
    }
    const trimmedCode = payload.code.trim().toUpperCase()
    if (!COLOR_CODE_REGEX.test(trimmedCode)) {
      throw new HttpError(
        400,
        'Color code must be 1-20 alphanumeric characters (uppercase letters, numbers, underscores, or hyphens).'
      )
    }
  }
  const code = typeof payload.code === 'string' ? payload.code.trim().toUpperCase() : ''

  // Validate HEX
  const rawHex = payload.hex_code ?? payload.hexCode
  if (!isUpdate || rawHex !== undefined) {
    if (typeof rawHex !== 'string' || rawHex.trim().length === 0) {
      throw new HttpError(400, 'Color HEX value is required (format: #RRGGBB).')
    }
    const trimmedHex = rawHex.trim().toUpperCase()
    if (!HEX_CODE_REGEX.test(trimmedHex)) {
      throw new HttpError(
        400,
        `Invalid HEX value "${rawHex}". Format must be #RRGGBB with 6 hexadecimal characters.`
      )
    }
  }
  const hex_code = typeof rawHex === 'string' ? rawHex.trim().toUpperCase() : ''

  // Validate is_active
  const rawActive = payload.is_active ?? payload.isActive
  let is_active = true
  if (rawActive !== undefined) {
    if (typeof rawActive !== 'boolean') {
      throw new HttpError(400, 'is_active must be a boolean.')
    }
    is_active = rawActive
  }

  return { name, code, hex_code, is_active }
}

/**
 * Validates and normalizes size creation/update payload according to TD-05.
 */
export function validateSizePayload(
  body: unknown,
  isUpdate = false
): ValidatedSize {
  if (!body || typeof body !== 'object') {
    throw new HttpError(400, 'Invalid request body. JSON object expected.')
  }

  const payload = body as SizeInput

  // Validate Name
  if (!isUpdate || payload.name !== undefined) {
    if (typeof payload.name !== 'string' || payload.name.trim().length === 0) {
      throw new HttpError(400, 'Size name is required and cannot be empty.')
    }
  }
  const name = typeof payload.name === 'string' ? payload.name.trim() : ''

  // Validate Code
  if (!isUpdate || payload.code !== undefined) {
    if (typeof payload.code !== 'string' || payload.code.trim().length === 0) {
      throw new HttpError(400, 'Size code is required and cannot be empty.')
    }
    const trimmedCode = payload.code.trim().toUpperCase()
    if (!SIZE_CODE_REGEX.test(trimmedCode)) {
      throw new HttpError(
        400,
        'Size code must be 1-20 alphanumeric characters (uppercase letters, numbers, underscores, or hyphens).'
      )
    }
  }
  const code = typeof payload.code === 'string' ? payload.code.trim().toUpperCase() : ''

  // Validate is_active
  const rawActive = payload.is_active ?? payload.isActive
  let is_active = true
  if (rawActive !== undefined) {
    if (typeof rawActive !== 'boolean') {
      throw new HttpError(400, 'is_active must be a boolean.')
    }
    is_active = rawActive
  }

  return { name, code, is_active }
}

export interface CanonicalSizeRecord {
  name: string
  code: string
}

/**
 * Standard Canonical Size Convention (TD-05 5.3)
 */
export const CANONICAL_SIZES: ReadonlyArray<CanonicalSizeRecord> = Object.freeze([
  { name: 'XS', code: 'XS' },
  { name: 'S', code: 'S' },
  { name: 'M', code: 'M' },
  { name: 'L', code: 'L' },
  { name: 'XL', code: 'XL' },
  { name: 'XXL', code: 'XXL' },
  { name: '3XL', code: '3XL' },
  { name: 'Free Size', code: 'FS' },
  { name: 'One Size', code: 'OS' },
])

/**
 * Explicit Alias Resolution Mapping (TD-05 5.4).
 *
 * Rules:
 * - Free Size and One Size are distinct canonical sizes and NEVER interchangeable.
 * - Unknown or invalid sizes throw an error rather than silently defaulting.
 */
export const SIZE_ALIAS_MAP: Readonly<Record<string, CanonicalSizeRecord>> = Object.freeze({
  // Free Size aliases -> Free Size (FS)
  free: { name: 'Free Size', code: 'FS' },
  'free size': { name: 'Free Size', code: 'FS' },
  freesize: { name: 'Free Size', code: 'FS' },
  fs: { name: 'Free Size', code: 'FS' },

  // One Size aliases -> One Size (OS)
  'one size': { name: 'One Size', code: 'OS' },
  onesize: { name: 'One Size', code: 'OS' },
  os: { name: 'One Size', code: 'OS' },

  // Standard clothing sizes
  xs: { name: 'XS', code: 'XS' },
  'extra small': { name: 'XS', code: 'XS' },
  s: { name: 'S', code: 'S' },
  small: { name: 'S', code: 'S' },
  m: { name: 'M', code: 'M' },
  medium: { name: 'M', code: 'M' },
  l: { name: 'L', code: 'L' },
  large: { name: 'L', code: 'L' },
  xl: { name: 'XL', code: 'XL' },
  'extra large': { name: 'XL', code: 'XL' },
  xxl: { name: 'XXL', code: 'XXL' },
  '2xl': { name: 'XXL', code: 'XXL' },
  '3xl': { name: '3XL', code: '3XL' },
  xxxl: { name: '3XL', code: '3XL' },
})

/**
 * Resolves an arbitrary or alias size string into its authoritative canonical size record.
 * Throws HttpError(400) if the size input cannot be resolved.
 *
 * TD-05 5.4: "FS and OS represent different canonical sizes and must never be treated
 * as interchangeable. Alias resolution must be explicit and deterministic. Unknown or
 * invalid sizes must produce validation errors. Never silently default a missing or
 * invalid size to another size."
 */
export function resolveSizeAlias(rawInput: unknown): CanonicalSizeRecord {
  if (typeof rawInput !== 'string') {
    throw new HttpError(400, 'Size input must be a non-empty string.')
  }

  const cleaned = rawInput.trim().toLowerCase().replace(/\s+/g, ' ')
  if (cleaned.length === 0) {
    throw new HttpError(400, 'Size input cannot be empty.')
  }

  const resolved = SIZE_ALIAS_MAP[cleaned]
  if (!resolved) {
    throw new HttpError(
      400,
      `Unrecognized size "${rawInput}". Valid sizes include: XS, S, M, L, XL, XXL, 3XL, Free Size (FS), and One Size (OS).`
    )
  }

  return resolved
}
