import { requireAdmin } from './_lib/auth.js'
import { handle, HttpError, json } from './_lib/http.js'
import {
  deductVariantInventory,
  deductVariantsInventory,
  getVariantInventory,
  getVariantsInventory,
  restoreVariantInventory,
  restoreVariantsInventory,
  setVariantInventory,
  UUID_REGEX,
  validateStockAvailability,
  type InventoryDeps,
} from './_lib/inventory.js'
import { adminDb } from './_lib/supabase.js'

export interface AdminInventoryHandlerDeps extends InventoryDeps {
  authenticateAdmin?: (req: Request) => Promise<string>
}

/**
 * GET /api/admin-inventory
 * Query parameters:
 * - variantId: UUID
 * - productId: UUID (fetches inventories for all variants belonging to the product)
 * - variantIds: comma-separated UUIDs
 */
export async function handleGetInventory(
  req: Request,
  deps: AdminInventoryHandlerDeps = {}
): Promise<Response> {
  const authenticate = deps.authenticateAdmin ?? requireAdmin
  await authenticate(req)

  const url = new URL(req.url)
  const variantId = url.searchParams.get('variantId') ?? url.searchParams.get('variant_id')
  const productId = url.searchParams.get('productId') ?? url.searchParams.get('product_id')
  const variantIdsParam = url.searchParams.get('variantIds') ?? url.searchParams.get('variant_ids')
  const summaryParam = url.searchParams.get('summary')

  if (summaryParam === 'true') {
    const db = deps.db ?? adminDb()
    const { data: variants, error } = await db
      .from('product_variants')
      .select('id, product_id, is_active, sku, color:colors(code, name), size:sizes(code, name), inventory:variant_inventory(quantity)')
    if (error) throw error

    const list = (variants || []) as any[]
    let totalVariants = list.length
    let activeVariants = 0
    let totalStock = 0
    let lowStockCount = 0
    let outOfStockCount = 0
    const lowStockItems: any[] = []

    for (const v of list) {
      if (v.is_active) {
        activeVariants++
        const inv = Array.isArray(v.inventory) ? v.inventory[0] : v.inventory
        const qty = Number(inv?.quantity ?? 0)
        totalStock += qty
        if (qty === 0) {
          outOfStockCount++
        }
        if (qty <= 3) {
          lowStockCount++
          const sObj = Array.isArray(v.size) ? v.size[0] : v.size
          const cObj = Array.isArray(v.color) ? v.color[0] : v.color
          lowStockItems.push({
            id: v.id,
            productId: v.product_id,
            sku: v.sku,
            quantity: qty,
            size: sObj?.code || sObj?.name,
            color: cObj?.code || cObj?.name,
          })
        }
      }
    }

    return json({
      summary: {
        totalVariants,
        activeVariants,
        totalStock,
        lowStockCount,
        outOfStockCount,
        lowStockItems,
      },
    })
  }

  if (variantId) {
    const inventory = await getVariantInventory(variantId, deps)
    if (!inventory) {
      throw new HttpError(404, 'Variant inventory not found.')
    }
    return json({ inventory })
  }

  if (productId) {
    if (!UUID_REGEX.test(productId.trim())) {
      throw new HttpError(400, 'A valid product ID (UUID) is required.')
    }
    const db = deps.db ?? adminDb()
    const { data: variants, error } = await db
      .from('product_variants')
      .select('id')
      .eq('product_id', productId.trim())

    if (error) throw error
    const variantIds = (variants ?? []).map((v: { id: string }) => v.id)
    const inventories = await getVariantsInventory(variantIds, deps)
    return json({ inventories })
  }

  if (variantIdsParam) {
    const ids = variantIdsParam.split(',').map((id) => id.trim()).filter(Boolean)
    const inventories = await getVariantsInventory(ids, deps)
    return json({ inventories })
  }

  throw new HttpError(400, 'variantId, productId, or variantIds parameter is required.')
}

/**
 * PATCH or PUT /api/admin-inventory
 * Body: { variantId: string, quantity: number }
 * Sets stock quantity directly (administrative stock update).
 */
export async function handleUpdateInventory(
  req: Request,
  deps: AdminInventoryHandlerDeps = {}
): Promise<Response> {
  const authenticate = deps.authenticateAdmin ?? requireAdmin
  await authenticate(req)

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') {
    throw new HttpError(400, 'Invalid request body. JSON object expected.')
  }

  const url = new URL(req.url)
  const variantId =
    ((body.variantId ?? body.variant_id) as string) ??
    url.searchParams.get('variantId') ??
    url.searchParams.get('variant_id')

  if (!variantId || typeof variantId !== 'string' || !UUID_REGEX.test(variantId.trim())) {
    throw new HttpError(400, 'A valid variant ID (UUID) is required.')
  }

  const quantityRaw = body.quantity ?? body.stock
  if (
    quantityRaw === undefined ||
    typeof quantityRaw !== 'number' ||
    !Number.isInteger(quantityRaw) ||
    quantityRaw < 0
  ) {
    throw new HttpError(400, 'Inventory quantity must be a non-negative integer.')
  }

  const inventory = await setVariantInventory(variantId.trim(), quantityRaw, deps)
  return json({ inventory })
}

/**
 * POST /api/admin-inventory
 * Dispatches action:
 * - 'set': { variantId, quantity }
 * - 'deduct': { variantId, quantity }
 * - 'restore': { variantId, quantity, idempotencyKey? }
 * - 'batch_deduct': { items: [{ variantId, quantity }] }
 * - 'batch_restore': { items: [{ variantId, quantity }], idempotencyKey? }
 * - 'validate': { items: [{ variantId, quantity }] }
 */
export async function handleInventoryAction(
  req: Request,
  deps: AdminInventoryHandlerDeps = {}
): Promise<Response> {
  const authenticate = deps.authenticateAdmin ?? requireAdmin
  await authenticate(req)

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') {
    throw new HttpError(400, 'Invalid request body. JSON object expected.')
  }

  const action = body.action as string | undefined
  if (!action || typeof action !== 'string') {
    throw new HttpError(400, 'Field "action" is required.')
  }

  switch (action) {
    case 'set': {
      const variantId = (body.variantId ?? body.variant_id) as string
      const quantity = (body.quantity ?? body.stock) as number
      const inventory = await setVariantInventory(variantId, quantity, deps)
      return json({ inventory })
    }

    case 'deduct': {
      const variantId = (body.variantId ?? body.variant_id) as string
      const quantity = body.quantity as number
      const inventory = await deductVariantInventory(variantId, quantity, deps)
      return json({ inventory })
    }

    case 'restore': {
      const variantId = (body.variantId ?? body.variant_id) as string
      const quantity = body.quantity as number
      const idempotencyKey = (body.idempotencyKey ?? body.idempotency_key) as string | undefined
      const inventory = await restoreVariantInventory(variantId, quantity, { idempotencyKey }, deps)
      return json({ inventory })
    }

    case 'batch_deduct': {
      const items = (body.items as Array<{ variantId?: string; variant_id?: string; quantity: number }>) ?? []
      const normalizedItems = items.map((i) => ({
        variantId: (i.variantId ?? i.variant_id) as string,
        quantity: i.quantity,
      }))
      const inventories = await deductVariantsInventory(normalizedItems, deps)
      return json({ inventories })
    }

    case 'batch_restore': {
      const items = (body.items as Array<{ variantId?: string; variant_id?: string; quantity: number }>) ?? []
      const idempotencyKey = (body.idempotencyKey ?? body.idempotency_key) as string | undefined
      const normalizedItems = items.map((i) => ({
        variantId: (i.variantId ?? i.variant_id) as string,
        quantity: i.quantity,
      }))
      const inventories = await restoreVariantsInventory(normalizedItems, { idempotencyKey }, deps)
      return json({ inventories })
    }

    case 'validate': {
      const items = (body.items as Array<{ variantId?: string; variant_id?: string; quantity: number }>) ?? []
      const normalizedItems = items.map((i) => ({
        variantId: (i.variantId ?? i.variant_id) as string,
        quantity: i.quantity,
      }))
      const result = await validateStockAvailability(normalizedItems, deps)
      return json(result)
    }

    default:
      throw new HttpError(
        400,
        `Unknown action "${action}". Supported actions: set, deduct, restore, batch_deduct, batch_restore, validate.`
      )
  }
}

export const GET = handle(handleGetInventory)
export const PUT = handle(handleUpdateInventory)
export const PATCH = handle(handleUpdateInventory)
export const POST = handle(handleInventoryAction)
