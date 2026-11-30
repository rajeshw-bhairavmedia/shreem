import { createClient } from '@supabase/supabase-js'
import type { SeoProduct } from '../../shared/seo.js'

/**
 * Read-only catalog access for SEO (page tags and sitemap). Uses the public anon
 * key, so row-level security limits it to what the website already shows:
 * active products and approved reviews.
 */
const publicDb = () => {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY
  if (!url || !key) return null
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

/** Gives up on slow database calls so a page is never held up for long. */
const TIMEOUT_MS = 3000

interface ProductSeoRow {
  id: string
  slug: string
  name: string
  description: string
  price: number
  category: string
  images: string[]
  sizes: string[]
  stock: Record<string, number> | null
}

/**
 * The product for a slug: SeoProduct if it's on sale, null if there's no such
 * active product, undefined if the catalog couldn't be checked (no config, timeout, error).
 */
export async function findProduct(slug: string): Promise<SeoProduct | null | undefined> {
  const db = publicDb()
  if (!db) return undefined
  try {
    const { data, error } = await db
      .from('products')
      .select('id, slug, name, description, price, category, images, sizes, stock')
      .eq('slug', slug)
      .eq('is_active', true)
      .abortSignal(AbortSignal.timeout(TIMEOUT_MS))
      .maybeSingle()
    if (error) throw error
    if (!data) return null
    const row = data as ProductSeoRow
    const stock = row.stock ?? {}

    const { data: reviews } = await db
      .from('reviews')
      .select('rating')
      .eq('product_id', row.id)
      .eq('status', 'approved')
      .abortSignal(AbortSignal.timeout(TIMEOUT_MS))
    const ratings = ((reviews as { rating: number }[] | null) ?? []).map((r) => r.rating)

    return {
      slug: row.slug,
      name: row.name,
      description: row.description,
      price: Number(row.price),
      category: row.category,
      // Same fallback image and stock rule as the storefront (src/lib/supabase.ts toProduct).
      images: row.images?.length ? row.images : ['/hero_fabric.jpg'],
      available: row.sizes.length === 0 || row.sizes.some((s) => (stock[s] ?? 1) > 0),
      reviewCount: ratings.length,
      ratingValue: ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : undefined,
    }
  } catch (err) {
    console.error('SEO product lookup failed:', err)
    return undefined
  }
}

/** Active products for the sitemap (newest change first). */
export async function sitemapProducts(): Promise<{ slug: string; name: string; images: string[]; updatedAt: string }[]> {
  const db = publicDb()
  if (!db) return []
  const { data, error } = await db
    .from('products')
    .select('slug, name, images, updated_at')
    .eq('is_active', true)
    .order('updated_at', { ascending: false })
    .abortSignal(AbortSignal.timeout(TIMEOUT_MS * 2))
  if (error) throw error
  return (data as { slug: string; name: string; images: string[] | null; updated_at: string }[]).map((r) => ({
    slug: r.slug,
    name: r.name,
    images: r.images ?? [],
    updatedAt: r.updated_at,
  }))
}
