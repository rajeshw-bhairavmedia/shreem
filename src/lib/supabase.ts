import { createClient } from '@supabase/supabase-js'
import type { Category, ColorMaster, LocalPrice, Product, ProductVariant, SizeMaster, Style, VariantInventory } from '../types'

const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
const url = env?.VITE_SUPABASE_URL
const anonKey = env?.VITE_SUPABASE_ANON_KEY

/** True once Supabase is configured: products come from the database and checkout takes payments. */
export const supabaseEnabled = Boolean(url && anonKey)

export const supabase = supabaseEnabled ? createClient(url!, anonKey!) : null!

/**
 * Storefront customer sessions (email-code sign-in). Kept under its own storage
 * key so a customer signing in or out never affects an admin signed in to /admin
 * in the same browser, and the reverse.
 */
export const customerDb = supabaseEnabled
  ? createClient(url!, anonKey!, { auth: { storageKey: 'shreem-customer-auth', persistSession: true, autoRefreshToken: true } })
  : null!

export interface ProductRow {
  id: string
  product_code?: string
  slug: string
  name: string
  description: string
  price: number
  original_price: number | null
  /** Currency the admin typed the price in (price/original_price are always rupees). Added by migration 20261120000000. */
  price_currency?: string
  entered_price?: number | null
  entered_original_price?: number | null
  category: Category
  style: Style | null
  images: string[]
  sizes?: string[]
  colors?: string[]
  stock?: Record<string, number>
  hsn: string | null
  is_new: boolean
  is_bestseller: boolean
  is_trending: boolean
  is_active: boolean
  sort_order: number
  created_at: string
  variants?: VariantRow[]
}

export function toProduct(row: ProductRow): Product {
  const onSale = !!row.original_price && row.original_price > row.price
  const variants = row.variants ? row.variants.map(toVariant).filter((v) => v.isActive) : undefined

  let available = false
  let sizes: string[] = []
  let colors: string[] = []

  if (variants && variants.length > 0) {
    const variantColors = [...new Set(variants.map((v) => v.color?.name).filter(Boolean) as string[])]
    const variantSizes = [...new Set(variants.map((v) => v.size?.name).filter(Boolean) as string[])]
    if (variantColors.length > 0) colors = variantColors
    if (variantSizes.length > 0) sizes = variantSizes
    // Availability derived from variant inventory: at least one active variant with positive stock
    available = variants.some((v) => (v.inventory?.quantity ?? v.quantity ?? 0) > 0)
  } else {
    sizes = row.sizes || []
    colors = row.colors || []
    available = sizes.length === 0 || sizes.some((s) => (row.stock?.[s] ?? 1) > 0)
  }

  return {
    id: row.slug,
    productCode: row.product_code,
    name: row.name,
    description: row.description,
    price: row.price,
    originalPrice: onSale ? row.original_price! : undefined,
    category: row.category,
    subcategory: row.category === 'occasion' ? '' : (row.style ?? ''),
    images: row.images.length ? row.images : ['/hero_fabric.jpg'],
    sizes,
    colors,
    isNew: row.is_new,
    isBestseller: row.is_bestseller,
    isTrending: row.is_trending,
    isSale: onSale,
    available,
    stock: row.stock,
    variants,
  }
}

export async function fetchProducts(): Promise<Product[]> {
  const { data, error } = await supabase
    .from('products')
    .select('*, variants:product_variants(*, color:colors(*), size:sizes(*), inventory:variant_inventory(*))')
    .eq('is_active', true)
    .order('sort_order')
    .order('created_at', { ascending: false })
  if (error) throw error
  const products = (data as ProductRow[]).map(toProduct)

  // Admin-set prices per currency. Loaded separately so the catalog still works
  // if this table is missing or unreachable (prices are then converted instead).
  const { data: prices, error: pricesError } = await supabase.from('product_prices').select('product_id, currency, price, original_price')
  if (pricesError) {
    console.warn('Localized prices unavailable, using converted prices:', pricesError.message)
    return products
  }
  const slugById = new Map((data as ProductRow[]).map((r) => [r.id, r.slug]))
  const bySlug = new Map<string, Record<string, LocalPrice>>()
  for (const row of prices as ProductPriceRow[]) {
    const slug = slugById.get(row.product_id)
    if (!slug) continue
    const entry = bySlug.get(slug) ?? {}
    entry[row.currency] = {
      price: Number(row.price),
      originalPrice: row.original_price != null ? Number(row.original_price) : undefined,
    }
    bySlug.set(slug, entry)
  }
  return products.map((p) => (bySlug.has(p.id) ? { ...p, localPrices: bySlug.get(p.id) } : p))
}

/** A price an admin set for one product in one currency (table product_prices). */
export interface ProductPriceRow {
  id: string
  product_id: string
  currency: string
  price: number
  original_price: number | null
  updated_at: string
}

export interface ColorRow {
  id: string
  name: string
  code: string
  hex_code: string
  is_active: boolean
  created_at: string
  updated_at: string
}

export function toColor(row: ColorRow): ColorMaster {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    hexCode: row.hex_code,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export interface SizeRow {
  id: string
  name: string
  code: string
  is_active: boolean
  created_at: string
  updated_at: string
}

export function toSize(row: SizeRow): SizeMaster {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function fetchColors(activeOnly = true): Promise<ColorMaster[]> {
  let query = supabase.from('colors').select('*').order('name')
  if (activeOnly) {
    query = query.eq('is_active', true)
  }
  const { data, error } = await query
  if (error) throw error
  return (data as ColorRow[]).map(toColor)
}

export async function fetchSizes(activeOnly = true): Promise<SizeMaster[]> {
  let query = supabase.from('sizes').select('*').order('name')
  if (activeOnly) {
    query = query.eq('is_active', true)
  }
  const { data, error } = await query
  if (error) throw error
  return (data as SizeRow[]).map(toSize)
}

export interface VariantInventoryRow {
  id?: string
  variant_id: string
  quantity: number
  created_at?: string
  updated_at?: string
}

export function toVariantInventory(row: VariantInventoryRow): VariantInventory {
  return {
    id: row.id,
    variantId: row.variant_id,
    quantity: Number(row.quantity ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export interface VariantRow {
  id: string
  product_id: string
  color_id: string
  size_id: string
  sku: string
  is_active: boolean
  sort_order: number
  color?: ColorRow
  size?: SizeRow
  inventory?: VariantInventoryRow | VariantInventoryRow[]
  variant_inventory?: VariantInventoryRow | VariantInventoryRow[]
  created_at: string
  updated_at: string
}

export function toVariant(row: VariantRow): ProductVariant {
  const invRow = Array.isArray(row.inventory)
    ? row.inventory[0]
    : row.inventory ??
      (Array.isArray(row.variant_inventory) ? row.variant_inventory[0] : row.variant_inventory)
  const inventory = invRow ? toVariantInventory(invRow) : undefined
  const colorRow = Array.isArray(row.color) ? row.color[0] : row.color
  const sizeRow = Array.isArray(row.size) ? row.size[0] : row.size

  return {
    id: row.id,
    productId: row.product_id,
    colorId: row.color_id,
    sizeId: row.size_id,
    sku: row.sku,
    isActive: row.is_active,
    sortOrder: row.sort_order,
    color: colorRow ? toColor(colorRow) : undefined,
    size: sizeRow ? toSize(sizeRow) : undefined,
    inventory,
    quantity: inventory?.quantity ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function fetchVariantsByProductId(
  productId: string,
  activeOnly = false
): Promise<ProductVariant[]> {
  let query = supabase
    .from('product_variants')
    .select('*, color:colors(*), size:sizes(*), inventory:variant_inventory(*)')
    .eq('product_id', productId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })

  if (activeOnly) {
    query = query.eq('is_active', true)
  }

  const { data, error } = await query
  if (error) throw error
  return (data as VariantRow[]).map(toVariant)
}

export async function fetchVariantInventory(
  variantId: string
): Promise<VariantInventory | null> {
  const { data, error } = await supabase
    .from('variant_inventory')
    .select('*')
    .eq('variant_id', variantId)
    .maybeSingle()

  if (error) throw error
  return data ? toVariantInventory(data as VariantInventoryRow) : null
}
