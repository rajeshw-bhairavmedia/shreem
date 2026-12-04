import type { SupabaseClient } from '@supabase/supabase-js'
import { MAX_QUANTITY_PER_ITEM, discountFor, type Coupon, type OrderItem } from '../../shared/store.js'
import { HttpError } from './http.js'

export interface CartItemInput {
  slug: string
  size: string
  color: string
  quantity: number
  variantId?: string
}

export const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

export function parseItems(raw: unknown): CartItemInput[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new HttpError(400, 'Your cart is empty.')
  if (raw.length > 30) throw new HttpError(400, 'Too many items in one order.')
  return raw.map((r) => {
    const i = (r ?? {}) as Record<string, unknown>
    const quantity = Number(i.quantity)
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY_PER_ITEM) {
      throw new HttpError(400, `Quantity must be between 1 and ${MAX_QUANTITY_PER_ITEM}.`)
    }
    const variantId = str(i.variantId || i.variant_id, 50)
    return {
      slug: str(i.slug),
      size: str(i.size, 50),
      color: str(i.color, 50),
      quantity,
      variantId: variantId || undefined,
    }
  })
}

interface ProductRow {
  id: string
  slug: string
  name: string
  price: number
  images: string[]
  sizes: string[]
  colors: string[]
  stock: Record<string, number>
  hsn: string | null
  is_active: boolean
}

interface VariantWithRelations {
  id: string
  product_id: string
  sku: string
  is_active: boolean
  color?: { id: string; name: string; code: string } | { id: string; name: string; code: string }[]
  size?: { id: string; name: string; code: string } | { id: string; name: string; code: string }[]
  inventory?: { quantity: number } | { quantity: number }[]
}

/**
 * Prices the cart from the database (never from the browser) and validates variant-level inventory.
 * Conforms to TD-13 13.3 (Cart Validation) and TD-12 12.4 (Variant Inventory Availability).
 */
export async function priceCart(db: SupabaseClient, items: CartItemInput[]) {
  const slugs = [...new Set(items.map((i) => i.slug).filter(Boolean))]
  const variantIds = [...new Set(items.map((i) => i.variantId).filter(Boolean) as string[])]

  // 1. Fetch products
  let productsQuery = db
    .from('products')
    .select('*')

  if (slugs.length > 0) {
    productsQuery = productsQuery.in('slug', slugs)
  }

  const { data: productsData, error: productsError } = await productsQuery
  if (productsError) throw productsError
  const products = (productsData || []) as ProductRow[]

  // 2. Fetch relational variants with joined color, size, and inventory
  const productIds = products.map((p) => p.id)
  let allVariants: VariantWithRelations[] = []

  if (productIds.length > 0 || variantIds.length > 0) {
    let variantsQuery = db
      .from('product_variants')
      .select('id, product_id, sku, is_active, color:colors(id, name, code), size:sizes(id, name, code), inventory:variant_inventory(quantity)')

    if (productIds.length > 0 && variantIds.length > 0) {
      variantsQuery = variantsQuery.or(`product_id.in.(${productIds.join(',')}),id.in.(${variantIds.join(',')})`)
    } else if (productIds.length > 0) {
      variantsQuery = variantsQuery.in('product_id', productIds)
    } else if (variantIds.length > 0) {
      variantsQuery = variantsQuery.in('id', variantIds)
    }

    const { data: variantsData, error: variantsError } = await variantsQuery
    if (variantsError) throw variantsError
    allVariants = (variantsData || []) as VariantWithRelations[]
  }

  // 3. Validate items against variants and stock
  const requested = new Map<string, number>()
  const lines: OrderItem[] = items.map((item) => {
    // If variantId provided, lookup variant first
    let v: VariantWithRelations | undefined
    let p: ProductRow | undefined

    if (item.variantId) {
      v = allVariants.find((x) => x.id === item.variantId)
      if (!v) {
        throw new HttpError(409, 'A selected variant is no longer available. Please remove it and try again.')
      }
      p = products.find((x) => x.id === v!.product_id && x.is_active)
    } else {
      p = products.find((x) => x.slug === item.slug && x.is_active)
    }

    if (!p) {
      throw new HttpError(409, 'An item in your cart is no longer available. Please remove it and try again.')
    }

    const prodVariants = allVariants.filter((x) => x.product_id === p!.id)

    // Product has normalized variants configured
    if (prodVariants.length > 0) {
      if (!v && item.variantId) {
        v = prodVariants.find((x) => x.id === item.variantId)
      }

      if (!v) {
        // Resolve legacy cart item without silent arbitrary assignment (TD-13 13.4)
        const matches = prodVariants.filter((candidate) => {
          if (!candidate.is_active) return false
          const c = Array.isArray(candidate.color) ? candidate.color[0] : candidate.color
          const s = Array.isArray(candidate.size) ? candidate.size[0] : candidate.size
          const cName = (c?.name ?? '').toLowerCase()
          const cCode = (c?.code ?? '').toLowerCase()
          const sName = (s?.name ?? '').toLowerCase()
          const sCode = (s?.code ?? '').toLowerCase()
          const colorMatch = !item.color || cName === item.color.toLowerCase() || cCode === item.color.toLowerCase()
          const sizeMatch = !item.size || sName === item.size.toLowerCase() || sCode === item.size.toLowerCase()
          return colorMatch && sizeMatch
        })

        if (matches.length === 1) {
          v = matches[0]
        } else if (matches.length === 0) {
          throw new HttpError(409, `The selected option for ${p.name} is not available. Please choose an available option.`)
        } else {
          throw new HttpError(409, `Please choose a specific size and colour for ${p.name}.`)
        }
      }

      if (!v.is_active) {
        throw new HttpError(409, `${p.name} (selected option) is no longer available. Please choose another option.`)
      }

      const colorObj = Array.isArray(v.color) ? v.color[0] : v.color
      const sizeObj = Array.isArray(v.size) ? v.size[0] : v.size
      const invObj = Array.isArray(v.inventory) ? v.inventory[0] : v.inventory
      const itemColor = colorObj?.name ?? item.color
      const itemSize = sizeObj?.name ?? item.size
      const availableStock = Number(invObj?.quantity ?? 0)

      // Aggregate requested quantity per variant to prevent overselling across multiple cart lines
      const total = (requested.get(v.id) ?? 0) + item.quantity
      requested.set(v.id, total)

      if (total > availableStock) {
        const optionLabel = [itemSize, itemColor].filter(Boolean).join(' / ')
        throw new HttpError(
          409,
          availableStock > 0
            ? `Only ${availableStock} left of ${p.name}${optionLabel ? ` (${optionLabel})` : ''}.`
            : `${p.name}${optionLabel ? ` (${optionLabel})` : ''} is sold out.`,
        )
      }

      return {
        product_id: p.id,
        variant_id: v.id,
        sku: v.sku,
        slug: p.slug,
        name: p.name,
        image: p.images[0] ?? '',
        size: itemSize,
        color: itemColor,
        price: p.price,
        quantity: item.quantity,
        hsn: p.hsn,
      }
    }

    // Fallback for unmigrated product catalogue records
    const pSizes: string[] = Array.isArray(p.sizes) ? p.sizes : []
    const pColors: string[] = Array.isArray(p.colors) ? p.colors : []
    if (pSizes.length && !pSizes.includes(item.size)) {
      throw new HttpError(409, `Please choose an available size for ${p.name}.`)
    }
    if (pColors.length && !pColors.includes(item.color)) {
      throw new HttpError(409, `Please choose an available colour for ${p.name}.`)
    }

    const key = `${p.id}|${item.size}`
    const total = (requested.get(key) ?? 0) + item.quantity
    requested.set(key, total)
    const available = p.stock?.[item.size]
    if (available !== undefined && total > available) {
      throw new HttpError(
        409,
        available > 0
          ? `Only ${available} left of ${p.name}${item.size ? ` (size ${item.size})` : ''}.`
          : `${p.name}${item.size ? ` (size ${item.size})` : ''} is sold out.`,
      )
    }

    return {
      product_id: p.id,
      slug: p.slug,
      name: p.name,
      image: p.images[0] ?? '',
      size: item.size,
      color: item.color,
      price: p.price,
      quantity: item.quantity,
      hsn: p.hsn,
    }
  })

  return { lines, subtotal: lines.reduce((sum, l) => sum + l.price * l.quantity, 0) }
}

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`

/** Validates a coupon code for this subtotal. Throws a customer-friendly error if it can't be used. */
export async function applyCoupon(db: SupabaseClient, rawCode: string, subtotal: number) {
  const code = rawCode.trim().toUpperCase()
  const { data, error } = await db.from('coupons').select('*').eq('code', code).maybeSingle()
  if (error) throw error
  const coupon = data as Coupon | null
  const now = Date.now()
  if (!coupon || !coupon.is_active) throw new HttpError(400, 'This coupon code is not valid.')
  if (coupon.starts_at && Date.parse(coupon.starts_at) > now) throw new HttpError(400, 'This coupon is not active yet.')
  if (coupon.ends_at && Date.parse(coupon.ends_at) < now) throw new HttpError(400, 'This coupon has expired.')
  if (coupon.max_uses !== null && coupon.used_count >= coupon.max_uses) {
    throw new HttpError(400, 'This coupon has reached its usage limit.')
  }
  if (subtotal < coupon.min_subtotal) {
    throw new HttpError(400, `Add ${rupees(coupon.min_subtotal - subtotal)} more to use ${coupon.code}.`)
  }
  return { code: coupon.code, discount: discountFor(coupon, subtotal) }
}
