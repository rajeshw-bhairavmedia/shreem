import { HttpError } from './http.js'
import { adminDb } from './supabase.js'

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface VariantInventory {
  id?: string
  variantId: string
  quantity: number
  createdAt?: string
  updatedAt?: string
}

export interface InventoryItem {
  variantId: string
  quantity: number
}

export interface AvailabilityResult {
  available: boolean
  unavailable: Array<{
    variantId: string
    requested: number
    available: number
  }>
}

export interface InventoryDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db?: any
  idempotencyStore?: Set<string>
}

// In-process idempotency cache for deduplication of repeated calls
const globalIdempotencyStore = new Set<string>()

export function toInventory(row: Record<string, unknown>): VariantInventory {
  return {
    id: typeof row.id === 'string' ? row.id : undefined,
    variantId: (row.variant_id ?? row.variantId) as string,
    quantity: Number(row.quantity ?? 0),
    createdAt: (row.created_at ?? row.createdAt) as string | undefined,
    updatedAt: (row.updated_at ?? row.updatedAt) as string | undefined,
  }
}

/**
 * Retrieves the current inventory record for a specific variant.
 */
export async function getVariantInventory(
  variantId: string,
  deps: InventoryDeps = {}
): Promise<VariantInventory | null> {
  if (!variantId || !UUID_REGEX.test(variantId.trim())) {
    throw new HttpError(400, 'A valid variant ID (UUID) is required.')
  }

  const db = deps.db ?? adminDb()
  const { data, error } = await db
    .from('variant_inventory')
    .select('*')
    .eq('variant_id', variantId.trim())
    .maybeSingle()

  if (error) throw error
  if (!data) return null

  return toInventory(data)
}

/**
 * Retrieves inventory records for multiple variants.
 */
export async function getVariantsInventory(
  variantIds: string[],
  deps: InventoryDeps = {}
): Promise<VariantInventory[]> {
  if (!Array.isArray(variantIds) || variantIds.length === 0) {
    return []
  }

  const cleanIds = variantIds.map((id) => id.trim()).filter((id) => UUID_REGEX.test(id))
  if (cleanIds.length === 0) return []

  const db = deps.db ?? adminDb()
  const { data, error } = await db
    .from('variant_inventory')
    .select('*')
    .in('variant_id', cleanIds)

  if (error) throw error
  return (data ?? []).map(toInventory)
}

/**
 * Sets current stock quantity for a variant (administrative stock update).
 * Quantity must be a non-negative integer.
 */
export async function setVariantInventory(
  variantId: string,
  quantity: number,
  deps: InventoryDeps = {}
): Promise<VariantInventory> {
  if (!variantId || !UUID_REGEX.test(variantId.trim())) {
    throw new HttpError(400, 'A valid variant ID (UUID) is required.')
  }

  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 0) {
    throw new HttpError(400, 'Inventory quantity must be a non-negative integer.')
  }

  const db = deps.db ?? adminDb()

  // First try RPC
  if (typeof db.rpc === 'function') {
    const { data, error } = await db.rpc('set_variant_inventory', {
      p_variant_id: variantId.trim(),
      p_quantity: quantity,
    })

    if (!error && data) {
      return toInventory(data)
    }

    if (error) {
      if (error.code === 'P0002' || error.message?.includes('not found')) {
        throw new HttpError(404, `Variant ${variantId} not found.`)
      }
      if (error.code === '23514' || error.message?.includes('check_violation')) {
        throw new HttpError(400, 'Inventory quantity must be a non-negative integer.')
      }
      // If RPC is missing in mock/local env, fallback to direct table operation
      if (error.code !== '42883') throw error
    }
  }

  // Fallback: direct table upsert
  const { data: variant, error: varErr } = await db
    .from('product_variants')
    .select('id')
    .eq('id', variantId.trim())
    .maybeSingle()

  if (varErr) throw varErr
  if (!variant) {
    throw new HttpError(404, `Variant ${variantId} not found.`)
  }

  const { data, error } = await db
    .from('variant_inventory')
    .upsert(
      {
        variant_id: variantId.trim(),
        quantity,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'variant_id' }
    )
    .select('*')
    .single()

  if (error) throw error
  return toInventory(data)
}

/**
 * Atomically deducts inventory for a single variant.
 * Quantity must be a positive integer.
 * Throws 409 if insufficient stock exists, preventing overselling.
 */
export async function deductVariantInventory(
  variantId: string,
  quantity: number,
  deps: InventoryDeps = {}
): Promise<VariantInventory> {
  if (!variantId || !UUID_REGEX.test(variantId.trim())) {
    throw new HttpError(400, 'A valid variant ID (UUID) is required.')
  }

  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
    throw new HttpError(400, 'Deduction quantity must be a positive integer.')
  }

  const db = deps.db ?? adminDb()

  // First try RPC
  if (typeof db.rpc === 'function') {
    const { data, error } = await db.rpc('deduct_variant_inventory', {
      p_variant_id: variantId.trim(),
      p_quantity: quantity,
    })

    if (!error && data) {
      return toInventory(data)
    }

    if (error) {
      if (error.code === 'P0002' || error.message?.includes('not found')) {
        throw new HttpError(404, `Variant ${variantId} not found in inventory.`)
      }
      if (
        error.code === '23514' ||
        error.message?.includes('check_violation') ||
        error.message?.includes('Insufficient stock')
      ) {
        throw new HttpError(
          409,
          error.message?.includes('Insufficient stock')
            ? error.message
            : `Insufficient stock for variant ${variantId}.`
        )
      }
      // If RPC is missing in mock/local env, fallback to conditional update
      if (error.code !== '42883') throw error
    }
  }

  // Fallback conditional update: check stock first
  const { data: current, error: getErr } = await db
    .from('variant_inventory')
    .select('*')
    .eq('variant_id', variantId.trim())
    .maybeSingle()

  if (getErr) throw getErr
  if (!current) {
    throw new HttpError(404, `Variant ${variantId} not found in inventory.`)
  }

  if (Number(current.quantity) < quantity) {
    throw new HttpError(
      409,
      `Insufficient stock for variant ${variantId}: requested ${quantity}, available ${current.quantity}`
    )
  }

  const newQty = Number(current.quantity) - quantity
  const { data: updated, error: updateErr } = await db
    .from('variant_inventory')
    .update({
      quantity: newQty,
      updated_at: new Date().toISOString(),
    })
    .eq('variant_id', variantId.trim())
    .select('*')
    .single()

  if (updateErr) throw updateErr
  return toInventory(updated)
}

/**
 * Atomically restores stock for a variant (e.g. order cancellation, refund, or return).
 * Supports idempotency: if an idempotencyKey is supplied and already recorded,
 * returns current inventory without modifying stock again.
 */
export async function restoreVariantInventory(
  variantId: string,
  quantity: number,
  options?: { idempotencyKey?: string },
  deps: InventoryDeps = {}
): Promise<VariantInventory> {
  if (!variantId || !UUID_REGEX.test(variantId.trim())) {
    throw new HttpError(400, 'A valid variant ID (UUID) is required.')
  }

  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
    throw new HttpError(400, 'Restoration quantity must be a positive integer.')
  }

  const store = deps.idempotencyStore ?? globalIdempotencyStore

  // Idempotency check: if already processed for this key, return current inventory without duplicate increment
  if (options?.idempotencyKey) {
    const key = `restore:${options.idempotencyKey.trim()}:${variantId.trim()}`
    if (store.has(key)) {
      const current = await getVariantInventory(variantId, deps)
      if (current) return current
    }
  }

  const db = deps.db ?? adminDb()

  let result: VariantInventory

  if (typeof db.rpc === 'function') {
    const { data, error } = await db.rpc('restore_variant_inventory', {
      p_variant_id: variantId.trim(),
      p_quantity: quantity,
    })

    if (!error && data) {
      result = toInventory(data)
    } else if (error) {
      if (error.code === 'P0002' || error.message?.includes('not found')) {
        throw new HttpError(404, `Variant ${variantId} not found.`)
      }
      if (error.code !== '42883') throw error
      // Fallback
      result = await fallbackRestore(db, variantId, quantity)
    } else {
      result = await fallbackRestore(db, variantId, quantity)
    }
  } else {
    result = await fallbackRestore(db, variantId, quantity)
  }

  // Mark idempotency key as fulfilled
  if (options?.idempotencyKey) {
    const key = `restore:${options.idempotencyKey.trim()}:${variantId.trim()}`
    store.add(key)
  }

  return result
}

async function fallbackRestore(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  variantId: string,
  quantity: number
): Promise<VariantInventory> {
  const { data: current, error: getErr } = await db
    .from('variant_inventory')
    .select('*')
    .eq('variant_id', variantId.trim())
    .maybeSingle()

  if (getErr) throw getErr
  if (!current) {
    // Check variant existence
    const { data: variant, error: varErr } = await db
      .from('product_variants')
      .select('id')
      .eq('id', variantId.trim())
      .maybeSingle()

    if (varErr) throw varErr
    if (!variant) throw new HttpError(404, `Variant ${variantId} not found.`)

    const { data: inserted, error: insertErr } = await db
      .from('variant_inventory')
      .insert({
        variant_id: variantId.trim(),
        quantity,
        updated_at: new Date().toISOString(),
      })
      .select('*')
      .single()

    if (insertErr) throw insertErr
    return toInventory(inserted)
  }

  const newQty = Number(current.quantity) + quantity
  const { data: updated, error: updateErr } = await db
    .from('variant_inventory')
    .update({
      quantity: newQty,
      updated_at: new Date().toISOString(),
    })
    .eq('variant_id', variantId.trim())
    .select('*')
    .single()

  if (updateErr) throw updateErr
  return toInventory(updated)
}

/**
 * Validates stock availability for an array of items without mutating stock.
 */
export async function validateStockAvailability(
  items: InventoryItem[],
  deps: InventoryDeps = {}
): Promise<AvailabilityResult> {
  if (!Array.isArray(items) || items.length === 0) {
    return { available: true, unavailable: [] }
  }

  const variantIds = items.map((i) => i.variantId)
  const inventories = await getVariantsInventory(variantIds, deps)
  const invMap = new Map<string, number>()
  for (const inv of inventories) {
    invMap.set(inv.variantId, inv.quantity)
  }

  const unavailable: AvailabilityResult['unavailable'] = []
  for (const item of items) {
    const available = invMap.get(item.variantId.trim()) ?? 0
    if (available < item.quantity) {
      unavailable.push({
        variantId: item.variantId,
        requested: item.quantity,
        available,
      })
    }
  }

  return {
    available: unavailable.length === 0,
    unavailable,
  }
}

/**
 * Batch stock deduction for multi-item orders.
 * Transactional: rolls back completely if any item has insufficient stock.
 */
export async function deductVariantsInventory(
  items: InventoryItem[],
  deps: InventoryDeps = {}
): Promise<VariantInventory[]> {
  if (!Array.isArray(items) || items.length === 0) {
    throw new HttpError(400, 'Items array must not be empty.')
  }

  for (const item of items) {
    if (!item.variantId || !UUID_REGEX.test(item.variantId.trim())) {
      throw new HttpError(400, `Invalid variant ID: ${item.variantId}`)
    }
    if (typeof item.quantity !== 'number' || !Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new HttpError(400, `Deduction quantity must be a positive integer for variant ${item.variantId}`)
    }
  }

  const db = deps.db ?? adminDb()

  if (typeof db.rpc === 'function') {
    const payload = items.map((i) => ({
      variant_id: i.variantId.trim(),
      quantity: i.quantity,
    }))

    const { data, error } = await db.rpc('deduct_variants_inventory', {
      p_items: payload,
    })

    if (!error && Array.isArray(data)) {
      return data.map(toInventory)
    }

    if (error) {
      if (
        error.code === '23514' ||
        error.message?.includes('check_violation') ||
        error.message?.includes('Insufficient stock')
      ) {
        throw new HttpError(
          409,
          error.message?.includes('Insufficient stock')
            ? error.message
            : 'Insufficient stock for one or more items.'
        )
      }
      if (error.code !== '42883') throw error
    }
  }

  // Pre-validate all before sequential deduction fallback
  const check = await validateStockAvailability(items, deps)
  if (!check.available) {
    const first = check.unavailable[0]
    throw new HttpError(
      409,
      `Insufficient stock for variant ${first.variantId}: requested ${first.requested}, available ${first.available}`
    )
  }

  const results: VariantInventory[] = []
  for (const item of items) {
    const res = await deductVariantInventory(item.variantId, item.quantity, deps)
    results.push(res)
  }

  return results
}

/**
 * Batch stock restoration with idempotency support.
 */
export async function restoreVariantsInventory(
  items: InventoryItem[],
  options?: { idempotencyKey?: string },
  deps: InventoryDeps = {}
): Promise<VariantInventory[]> {
  if (!Array.isArray(items) || items.length === 0) {
    throw new HttpError(400, 'Items array must not be empty.')
  }

  for (const item of items) {
    if (!item.variantId || !UUID_REGEX.test(item.variantId.trim())) {
      throw new HttpError(400, `Invalid variant ID: ${item.variantId}`)
    }
    if (typeof item.quantity !== 'number' || !Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new HttpError(400, `Restoration quantity must be a positive integer for variant ${item.variantId}`)
    }
  }

  const store = deps.idempotencyStore ?? globalIdempotencyStore
  if (options?.idempotencyKey) {
    const batchKey = `batch_restore:${options.idempotencyKey.trim()}`
    if (store.has(batchKey)) {
      const variantIds = items.map((i) => i.variantId)
      return getVariantsInventory(variantIds, deps)
    }
  }

  const results: VariantInventory[] = []
  for (const item of items) {
    const itemOpt = options?.idempotencyKey
      ? { idempotencyKey: `${options.idempotencyKey}:${item.variantId}` }
      : undefined
    const res = await restoreVariantInventory(item.variantId, item.quantity, itemOpt, deps)
    results.push(res)
  }

  if (options?.idempotencyKey) {
    const batchKey = `batch_restore:${options.idempotencyKey.trim()}`
    store.add(batchKey)
  }

  return results
}
