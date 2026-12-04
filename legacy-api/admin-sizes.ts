import { requireAdmin } from './_lib/auth.js'
import { HttpError, handle, json } from './_lib/http.js'
import { resolveSizeAlias, validateSizePayload } from './_lib/master-data.js'
import { adminDb } from './_lib/supabase.js'

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface SizeApiDeps {
  db?: ReturnType<typeof adminDb>
  authenticateAdmin?: typeof requireAdmin
}

export async function handleGetSizes(
  req: Request,
  deps: SizeApiDeps = {}
): Promise<Response> {
  const authenticate = deps.authenticateAdmin ?? requireAdmin
  await authenticate(req)

  const url = new URL(req.url)
  const search = url.searchParams.get('search')?.trim()
  const activeOnly = url.searchParams.get('active_only') === 'true'
  const resolveAliasParam = url.searchParams.get('resolve_alias')?.trim()

  if (resolveAliasParam) {
    const resolved = resolveSizeAlias(resolveAliasParam)
    return json({ resolved })
  }

  const db = deps.db ?? adminDb()
  let query = db
    .from('sizes')
    .select('id, name, code, is_active, created_at, updated_at')
    .order('name', { ascending: true })

  if (activeOnly) {
    query = query.eq('is_active', true)
  }

  if (search) {
    query = query.or(`name.ilike.%${search}%,code.ilike.%${search}%`)
  }

  const { data, error } = await query
  if (error) throw error

  return json({ sizes: data ?? [] })
}

export async function handleCreateSize(
  req: Request,
  deps: SizeApiDeps = {}
): Promise<Response> {
  const authenticate = deps.authenticateAdmin ?? requireAdmin
  await authenticate(req)

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const validated = validateSizePayload(body, false)

  const db = deps.db ?? adminDb()

  // Pre-check for duplicate size code (TD-05 5.2)
  const { data: existing } = await db
    .from('sizes')
    .select('id, code')
    .eq('code', validated.code)
    .maybeSingle()

  if (existing) {
    throw new HttpError(409, `Size with code "${validated.code}" already exists.`)
  }

  const { data, error } = await db
    .from('sizes')
    .insert({
      name: validated.name,
      code: validated.code,
      is_active: validated.is_active,
    })
    .select('id, name, code, is_active, created_at, updated_at')
    .single()

  if (error) {
    if (error.code === '23505') {
      throw new HttpError(409, `Size with code "${validated.code}" already exists.`)
    }
    throw error
  }

  return json({ size: data }, 201)
}

export async function handleUpdateSize(
  req: Request,
  deps: SizeApiDeps = {}
): Promise<Response> {
  const authenticate = deps.authenticateAdmin ?? requireAdmin
  await authenticate(req)

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') {
    throw new HttpError(400, 'Invalid request body. JSON object expected.')
  }

  const id = typeof body.id === 'string' ? body.id.trim() : ''
  if (!UUID_REGEX.test(id)) {
    throw new HttpError(400, 'A valid size id (UUID) is required.')
  }

  const db = deps.db ?? adminDb()

  const { data: current, error: fetchError } = await db
    .from('sizes')
    .select('id, code, is_active')
    .eq('id', id)
    .maybeSingle()

  if (fetchError) throw fetchError
  if (!current) {
    throw new HttpError(404, 'Size not found.')
  }

  const validated = validateSizePayload(body, true)
  const updates: Record<string, unknown> = {}

  if (body.name !== undefined) updates.name = validated.name
  if (body.is_active !== undefined || body.isActive !== undefined) {
    updates.is_active = validated.is_active
  }

  // Check code modification immutability (TD-05 5.5)
  if (body.code !== undefined && validated.code !== current.code) {
    const { data: referenced } = await db
      .from('product_variants')
      .select('id')
      .eq('size_id', id)
      .limit(1)

    if (referenced && referenced.length > 0) {
      throw new HttpError(
        409,
        `Size code "${current.code}" is in use by existing product variants and cannot be modified.`
      )
    }

    updates.code = validated.code
  }

  if (Object.keys(updates).length === 0) {
    throw new HttpError(400, 'No valid fields provided for update.')
  }

  const { data: updated, error: updateError } = await db
    .from('sizes')
    .update(updates)
    .eq('id', id)
    .select('id, name, code, is_active, created_at, updated_at')
    .single()

  if (updateError) {
    if (updateError.code === '23505') {
      throw new HttpError(409, `Size with code "${updates.code}" already exists.`)
    }
    throw updateError
  }

  return json({ size: updated })
}

export async function handleDeleteSize(
  req: Request,
  deps: SizeApiDeps = {}
): Promise<Response> {
  const authenticate = deps.authenticateAdmin ?? requireAdmin
  await authenticate(req)

  const url = new URL(req.url)
  const id = url.searchParams.get('id')?.trim()
  if (!id || !UUID_REGEX.test(id)) {
    throw new HttpError(400, 'A valid size id (UUID) is required.')
  }

  const db = deps.db ?? adminDb()

  // Guard: TD-05 5.6 Referenced sizes cannot be physically deleted
  const { data: referenced } = await db
    .from('product_variants')
    .select('id')
    .eq('size_id', id)
    .limit(1)

  if (referenced && referenced.length > 0) {
    throw new HttpError(
      409,
      'Referenced sizes cannot be physically deleted. Deactivate the size instead.'
    )
  }

  const { error } = await db.from('sizes').delete().eq('id', id)
  if (error) {
    if (error.code === '23503') {
      throw new HttpError(
        409,
        'Referenced sizes cannot be physically deleted. Deactivate the size instead.'
      )
    }
    throw error
  }

  return json({ success: true })
}

export const GET = handle(handleGetSizes)
export const POST = handle(handleCreateSize)
export const PATCH = handle(handleUpdateSize)
export const DELETE = handle(handleDeleteSize)
