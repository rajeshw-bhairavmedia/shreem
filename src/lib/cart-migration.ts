import type { CartLine, Product, ProductVariant } from '../types'

/**
 * Migrates legacy cart lines to use variant identity (TD-13 13.4).
 * Only migrates lines where there is an unambiguous, exact single variant match.
 * Never silently converts ambiguous cart combinations into arbitrary variants.
 */
export function migrateCartLines(
  lines: CartLine[],
  products: Product[],
): { lines: CartLine[]; migrated: boolean } {
  let changed = false
  const updated = lines.map((line) => {
    // If already has variantId, verify key matches
    if (line.variantId) {
      if (!line.key || line.key !== line.variantId) {
        changed = true
        return { ...line, key: line.variantId }
      }
      return line
    }

    const prod = products.find((p) => p.id === line.productId)
    if (!prod?.variants || prod.variants.length === 0) return line

    const matches = prod.variants.filter((v) => {
      if (!v.isActive) return false
      const cName = v.color?.name?.toLowerCase()
      const cCode = v.color?.code?.toLowerCase()
      const sName = v.size?.name?.toLowerCase()
      const sCode = v.size?.code?.toLowerCase()
      const colorMatch =
        !line.color ||
        cName === line.color.toLowerCase() ||
        cCode === line.color.toLowerCase()
      const sizeMatch =
        !line.size ||
        sName === line.size.toLowerCase() ||
        sCode === line.size.toLowerCase()
      return colorMatch && sizeMatch
    })

    if (matches.length === 1) {
      changed = true
      const v = matches[0]
      return {
        ...line,
        key: v.id,
        variantId: v.id,
        sku: v.sku,
        size: v.size?.name ?? line.size,
        color: v.color?.name ?? line.color,
      }
    }

    // If ambiguous (multiple matches) or no match, do not arbitrarily convert
    return line
  })

  return { lines: changed ? updated : lines, migrated: changed }
}

/**
 * Resolves the exact active variant matching a chosen color and size (TD-12 12.3).
 * Never assumes combination exists merely because color and size appear on the product.
 */
export function resolveSelectedVariant(
  variants: ProductVariant[] | undefined,
  color?: string,
  size?: string,
): ProductVariant | undefined {
  if (!variants || variants.length === 0) return undefined
  return variants.find((v) => {
    if (!v.isActive) return false
    const colorMatch = !color || v.color?.name === color || v.color?.code === color || v.colorId === color
    const sizeMatch = !size || v.size?.name === size || v.size?.code === size || v.sizeId === size
    return colorMatch && sizeMatch
  })
}

/**
 * Checks whether a given color and size combination is offered in configured active variants.
 */
export function isCombinationOffered(
  variants: ProductVariant[] | undefined,
  color?: string,
  size?: string,
): boolean {
  return !!resolveSelectedVariant(variants, color, size)
}

/**
 * Gets authoritative available stock for a variant from its inventory record (TD-12 12.4).
 */
export function getVariantStock(variant: ProductVariant | undefined): number {
  if (!variant) return 0
  return Number(variant.inventory?.quantity ?? variant.quantity ?? 0)
}

/**
 * Checks if a variant is offered and has positive inventory.
 */
export function isVariantInStock(variant: ProductVariant | undefined): boolean {
  return !!variant && getVariantStock(variant) > 0
}
