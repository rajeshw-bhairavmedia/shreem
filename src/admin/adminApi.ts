import { apiRawFetch } from '../lib/api.js'
import { supabase, toColor, toSize, toVariant, type ColorRow, type SizeRow, type VariantRow } from '../lib/supabase.js'
import type { ColorMaster, ProductVariant, SizeMaster } from '../types.js'

async function getAuthHeaders(): Promise<HeadersInit> {
  let token: string | undefined
  if (supabase?.auth) {
    try {
      const { data } = await supabase.auth.getSession()
      token = data.session?.access_token
    } catch {
      // Ignore if session not available
    }
  }
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

// ---------------------------------------------------------------------------
// Color Master API
// ---------------------------------------------------------------------------

export async function fetchAdminColors(options: { search?: string; activeOnly?: boolean } = {}): Promise<ColorMaster[]> {
  try {
    const params = new URLSearchParams()
    if (options.search) params.set('search', options.search)
    if (options.activeOnly) params.set('active_only', 'true')
    const query = params.toString() ? `?${params.toString()}` : ''

    const headers = await getAuthHeaders()
    const res = await apiRawFetch(`/api/admin-colors${query}`, { headers })
    if (res.ok) {
      const data = await res.json()
      return (data.colors as ColorRow[]).map(toColor)
    }
  } catch {
    // Fall back to direct supabase query
  }

  let query = supabase?.from('colors')?.select('*')?.order('name')
  if (!query) return []
  if (options.activeOnly) query = query.eq('is_active', true)
  if (options.search) query = query.or(`name.ilike.%${options.search}%,code.ilike.%${options.search}%`)
  const { data, error } = await query
  if (error) throw error
  return (data as ColorRow[]).map(toColor)
}

export async function createAdminColor(payload: {
  name: string
  code: string
  hexCode: string
  isActive?: boolean
}): Promise<ColorMaster> {
  const headers = await getAuthHeaders()
  const res = await apiRawFetch('/api/admin-colors', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  })

  if (res.ok) {
    const data = await res.json()
    return toColor(data.color)
  }

  const errData = await res.json().catch(() => ({}))
  if (errData.error) throw new Error(errData.error)

  // Direct Supabase fallback
  const { data, error } = await supabase
    .from('colors')
    .insert({
      name: payload.name.trim(),
      code: payload.code.trim().toUpperCase(),
      hex_code: payload.hexCode.trim(),
      is_active: payload.isActive ?? true,
    })
    .select()
    .single()
  if (error) throw error
  return toColor(data as ColorRow)
}

export async function updateAdminColor(
  id: string,
  payload: { name?: string; hexCode?: string; isActive?: boolean }
): Promise<ColorMaster> {
  const headers = await getAuthHeaders()
  const res = await apiRawFetch('/api/admin-colors', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ id, ...payload }),
  })

  if (res.ok) {
    const data = await res.json()
    return toColor(data.color)
  }

  const errData = await res.json().catch(() => ({}))
  if (errData.error) throw new Error(errData.error)

  const patch: Record<string, unknown> = {}
  if (payload.name !== undefined) patch.name = payload.name.trim()
  if (payload.hexCode !== undefined) patch.hex_code = payload.hexCode.trim()
  if (payload.isActive !== undefined) patch.is_active = payload.isActive

  const { data, error } = await supabase.from('colors').update(patch).eq('id', id).select().single()
  if (error) throw error
  return toColor(data as ColorRow)
}

export async function deleteAdminColor(id: string): Promise<void> {
  const headers = await getAuthHeaders()
  const res = await apiRawFetch(`/api/admin-colors?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers,
  })

  if (res.ok) return

  const errData = await res.json().catch(() => ({}))
  if (errData.error) throw new Error(errData.error)

  const { error } = await supabase.from('colors').delete().eq('id', id)
  if (error) throw error
}

// ---------------------------------------------------------------------------
// Size Master API
// ---------------------------------------------------------------------------

export async function fetchAdminSizes(options: { search?: string; activeOnly?: boolean } = {}): Promise<SizeMaster[]> {
  try {
    const params = new URLSearchParams()
    if (options.search) params.set('search', options.search)
    if (options.activeOnly) params.set('active_only', 'true')
    const query = params.toString() ? `?${params.toString()}` : ''

    const headers = await getAuthHeaders()
    const res = await apiRawFetch(`/api/admin-sizes${query}`, { headers })
    if (res.ok) {
      const data = await res.json()
      return (data.sizes as SizeRow[]).map(toSize)
    }
  } catch {
    // Fall back to direct supabase query
  }

  let query = supabase?.from('sizes')?.select('*')?.order('name')
  if (!query) return []
  if (options.activeOnly) query = query.eq('is_active', true)
  if (options.search) query = query.or(`name.ilike.%${options.search}%,code.ilike.%${options.search}%`)
  const { data, error } = await query
  if (error) throw error
  return (data as SizeRow[]).map(toSize)
}

export async function createAdminSize(payload: {
  name: string
  code: string
  isActive?: boolean
}): Promise<SizeMaster> {
  const headers = await getAuthHeaders()
  const res = await apiRawFetch('/api/admin-sizes', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  })

  if (res.ok) {
    const data = await res.json()
    return toSize(data.size)
  }

  const errData = await res.json().catch(() => ({}))
  if (errData.error) throw new Error(errData.error)

  const { data, error } = await supabase
    .from('sizes')
    .insert({
      name: payload.name.trim(),
      code: payload.code.trim().toUpperCase(),
      is_active: payload.isActive ?? true,
    })
    .select()
    .single()
  if (error) throw error
  return toSize(data as SizeRow)
}

export async function updateAdminSize(
  id: string,
  payload: { name?: string; isActive?: boolean }
): Promise<SizeMaster> {
  const headers = await getAuthHeaders()
  const res = await apiRawFetch('/api/admin-sizes', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ id, ...payload }),
  })

  if (res.ok) {
    const data = await res.json()
    return toSize(data.size)
  }

  const errData = await res.json().catch(() => ({}))
  if (errData.error) throw new Error(errData.error)

  const patch: Record<string, unknown> = {}
  if (payload.name !== undefined) patch.name = payload.name.trim()
  if (payload.isActive !== undefined) patch.is_active = payload.isActive

  const { data, error } = await supabase.from('sizes').update(patch).eq('id', id).select().single()
  if (error) throw error
  return toSize(data as SizeRow)
}

export async function deleteAdminSize(id: string): Promise<void> {
  const headers = await getAuthHeaders()
  const res = await apiRawFetch(`/api/admin-sizes?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers,
  })

  if (res.ok) return

  const errData = await res.json().catch(() => ({}))
  if (errData.error) throw new Error(errData.error)

  const { error } = await supabase.from('sizes').delete().eq('id', id)
  if (error) throw error
}

// ---------------------------------------------------------------------------
// Product Variants API
// ---------------------------------------------------------------------------

export async function fetchAdminVariants(productId: string): Promise<ProductVariant[]> {
  try {
    const headers = await getAuthHeaders()
    const res = await apiRawFetch(`/api/admin-variants?productId=${encodeURIComponent(productId)}`, { headers })
    if (res.ok) {
      const data = await res.json()
      return (data.variants as VariantRow[]).map(toVariant)
    }
  } catch {
    // Fall back to direct supabase query
  }

  const { data, error } = await supabase
    .from('product_variants')
    .select('*, color:colors(*), size:sizes(*), inventory:variant_inventory(*)')
    .eq('product_id', productId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })
  if (error) throw error
  return (data as VariantRow[]).map(toVariant)
}

export async function createAdminVariant(
  productId: string,
  colorId: string,
  sizeId: string,
  sortOrder = 0
): Promise<ProductVariant> {
  const headers = await getAuthHeaders()
  const res = await apiRawFetch('/api/admin-variants', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      productId,
      colorId,
      sizeId,
      sortOrder,
    }),
  })

  if (res.ok) {
    const data = await res.json()
    return toVariant(data.variant)
  }

  const errData = await res.json().catch(() => ({}))
  if (errData.error) throw new Error(errData.error)

  // Direct Supabase RPC fallback
  const { data, error } = await supabase.rpc('create_product_variant', {
    p_product_id: productId,
    p_color_id: colorId,
    p_size_id: sizeId,
    p_sort_order: sortOrder,
  })
  if (error) throw error

  // Fetch created variant with joined relations
  const { data: variantData, error: fetchErr } = await supabase
    .from('product_variants')
    .select('*, color:colors(*), size:sizes(*), inventory:variant_inventory(*)')
    .eq('id', data)
    .single()
  if (fetchErr) throw fetchErr
  return toVariant(variantData as VariantRow)
}

export async function updateAdminVariant(
  variantId: string,
  payload: { isActive?: boolean; sortOrder?: number }
): Promise<ProductVariant> {
  const headers = await getAuthHeaders()
  const res = await apiRawFetch('/api/admin-variants', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ id: variantId, ...payload }),
  })

  if (res.ok) {
    const data = await res.json()
    return toVariant(data.variant)
  }

  const errData = await res.json().catch(() => ({}))
  if (errData.error) throw new Error(errData.error)

  const patch: Record<string, unknown> = {}
  if (payload.isActive !== undefined) patch.is_active = payload.isActive
  if (payload.sortOrder !== undefined) patch.sort_order = payload.sortOrder

  const { data, error } = await supabase
    .from('product_variants')
    .update(patch)
    .eq('id', variantId)
    .select('*, color:colors(*), size:sizes(*), inventory:variant_inventory(*)')
    .single()
  if (error) throw error
  return toVariant(data as VariantRow)
}

export async function deleteAdminVariant(variantId: string): Promise<void> {
  const headers = await getAuthHeaders()
  const res = await apiRawFetch(`/api/admin-variants?id=${encodeURIComponent(variantId)}`, {
    method: 'DELETE',
    headers,
  })

  if (res.ok) return

  const errData = await res.json().catch(() => ({}))
  if (errData.error) throw new Error(errData.error)

  const { error } = await supabase.from('product_variants').delete().eq('id', variantId)
  if (error) throw error
}

// ---------------------------------------------------------------------------
// Variant Inventory API
// ---------------------------------------------------------------------------

export async function setAdminVariantStock(variantId: string, quantity: number): Promise<number> {
  const headers = await getAuthHeaders()
  const res = await apiRawFetch('/api/admin-inventory', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ variantId, quantity }),
  })

  if (res.ok) {
    const data = await res.json()
    return Number(data.inventory.quantity)
  }

  const errData = await res.json().catch(() => ({}))
  if (errData.error) throw new Error(errData.error)

  // Direct Supabase RPC fallback
  const { data, error } = await supabase.rpc('set_variant_inventory', {
    p_variant_id: variantId,
    p_quantity: Math.max(0, Math.floor(quantity)),
  })
  if (error) throw error
  return Number(data?.quantity ?? quantity)
}

export async function batchSetAdminVariantStock(
  items: { variantId: string; quantity: number }[]
): Promise<void> {
  for (const item of items) {
    await setAdminVariantStock(item.variantId, item.quantity)
  }
}

export interface InventorySummary {
  totalVariants: number
  activeVariants: number
  totalStock: number
  lowStockCount: number
  outOfStockCount: number
  lowStockItems: {
    id: string
    productId: string
    sku: string
    quantity: number
    size?: string
    color?: string
  }[]
}

/**
 * Fetches authoritative inventory summaries aggregated across all normalized variants (TD-15 15.2, TD-08 8.1).
 */
export async function fetchAdminInventorySummary(token?: string): Promise<InventorySummary> {
  const headers: Record<string, string> = {}
  if (token) headers['Authorization'] = `Bearer ${token}`

  const res = await apiRawFetch('/api/admin-inventory?summary=true', { headers })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Failed to fetch inventory summary' }))
    throw new Error(err.error || 'Failed to fetch inventory summary')
  }
  const data = await res.json()
  return data.summary
}

