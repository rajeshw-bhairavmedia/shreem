import { requireAdmin } from './_lib/auth.js'
import { HttpError, handle, json } from './_lib/http.js'
import { validateColorPayload } from './_lib/master-data.js'
import { adminDb } from './_lib/supabase.js'

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ColorApiDeps {
  db?: ReturnType<typeof adminDb>
  authenticateAdmin?: typeof requireAdmin
}

export async function handleGetColors(
  req: Request,
  deps: ColorApiDeps = {}
): Promise<Response> {
  const authenticate = deps.authenticateAdmin ?? requireAdmin
  await authenticate(req)

  const url = new URL(req.url)
  const search = url.searchParams.get('search')?.trim()
  const activeOnly = url.searchParams.get('active_only') === 'true'

  const db = deps.db ?? adminDb()
  let query = db
    .from('colors')
    .select('id, name, code, hex_code, is_active, created_at, updated_at')
    .order('name', { ascending: true })

  if (activeOnly) {
    query = query.eq('is_active', true)
  }

  if (search) {
    // Search across both name and code (TD-04 4.4)
    query = query.or(`name.ilike.%${search}%,code.ilike.%${search}%`)
  }

  const { data, error } = await query
  if (error) throw error

  return json({ colors: data ?? [] })
}

export async function handleCreateColor(
  req: Request,
  deps: ColorApiDeps = {}
): Promise<Response> {
  const authenticate = deps.authenticateAdmin ?? requireAdmin
  await authenticate(req)

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const validated = validateColorPayload(body, false)

  const db = deps.db ?? adminDb()

  // Pre-check for duplicate color code (TD-04 4.3)
  const { data: existing } = await db
    .from('colors')
    .select('id, code')
    .eq('code', validated.code)
    .maybeSingle()

  if (existing) {
    throw new HttpError(409, `Color with code "${validated.code}" already exists.`)
  }

  const { data, error } = await db
    .from('colors')
    .insert({
      name: validated.name,
      code: validated.code,
      hex_code: validated.hex_code,
      is_active: validated.is_active,
    })
    .select('id, name, code, hex_code, is_active, created_at, updated_at')
    .single()

  if (error) {
    if (error.code === '23505') {
      throw new HttpError(409, `Color with code "${validated.code}" already exists.`)
    }
    throw error
  }

  return json({ color: data }, 201)
}

export async function handleUpdateColor(
  req: Request,
  deps: ColorApiDeps = {}
): Promise<Response> {
  const authenticate = deps.authenticateAdmin ?? requireAdmin
  await authenticate(req)

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') {
    throw new HttpError(400, 'Invalid request body. JSON object expected.')
  }

  const id = typeof body.id === 'string' ? body.id.trim() : ''
  if (!UUID_REGEX.test(id)) {
    throw new HttpError(400, 'A valid color id (UUID) is required.')
  }

  const db = deps.db ?? adminDb()

  const { data: current, error: fetchError } = await db
    .from('colors')
    .select('id, code, is_active')
    .eq('id', id)
    .maybeSingle()

  if (fetchError) throw fetchError
  if (!current) {
    throw new HttpError(404, 'Color not found.')
  }

  const validated = validateColorPayload(body, true)
  const updates: Record<string, unknown> = {}

  if (body.name !== undefined) updates.name = validated.name
  if (body.hex_code !== undefined || body.hexCode !== undefined) {
    updates.hex_code = validated.hex_code
  }
  if (body.is_active !== undefined || body.isActive !== undefined) {
    updates.is_active = validated.is_active
  }

  // Check code modification immutability (TD-04 4.5)
  if (body.code !== undefined && validated.code !== current.code) {
    // Check if color is referenced in any product variants
    const { data: referenced } = await db
      .from('product_variants')
      .select('id')
      .eq('color_id', id)
      .limit(1)

    if (referenced && referenced.length > 0) {
      throw new HttpError(
        409,
        `Color code "${current.code}" is in use by existing product variants and cannot be modified.`
      )
    }

    updates.code = validated.code
  }

  if (Object.keys(updates).length === 0) {
    throw new HttpError(400, 'No valid fields provided for update.')
  }

  const { data: updated, error: updateError } = await db
    .from('colors')
    .update(updates)
    .eq('id', id)
    .select('id, name, code, hex_code, is_active, created_at, updated_at')
    .single()

  if (updateError) {
    if (updateError.code === '23505') {
      throw new HttpError(409, `Color with code "${updates.code}" already exists.`)
    }
    throw updateError
  }

  return json({ color: updated })
}

export async function handleDeleteColor(
  req: Request,
  deps: ColorApiDeps = {}
): Promise<Response> {
  const authenticate = deps.authenticateAdmin ?? requireAdmin
  await authenticate(req)

  const url = new URL(req.url)
  const id = url.searchParams.get('id')?.trim()
  if (!id || !UUID_REGEX.test(id)) {
    throw new HttpError(400, 'A valid color id (UUID) is required.')
  }

  const db = deps.db ?? adminDb()

  // Guard: TD-04 4.6 Referenced colors cannot be physically deleted
  const { data: referenced } = await db
    .from('product_variants')
    .select('id')
    .eq('color_id', id)
    .limit(1)

  if (referenced && referenced.length > 0) {
    throw new HttpError(
      409,
      'Referenced colors cannot be physically deleted. Deactivate the color instead.'
    )
  }

  const { error } = await db.from('colors').delete().eq('id', id)
  if (error) {
    if (error.code === '23503') {
      throw new HttpError(
        409,
        'Referenced colors cannot be physically deleted. Deactivate the color instead.'
      )
    }
    throw error
  }

  return json({ success: true })
}

export const GET = handle(handleGetColors)
export const POST = handle(handleCreateColor)
export const PATCH = handle(handleUpdateColor)
export const DELETE = handle(handleDeleteColor)
