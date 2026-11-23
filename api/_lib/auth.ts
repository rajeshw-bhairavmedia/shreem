import { HttpError } from './http.js'
import { adminDb } from './supabase.js'

export interface Customer {
  id: string
  /** Verified, lower-case email. */
  email: string
}

/**
 * Checks the request comes from a signed-in customer (Supabase session token from
 * the email-code sign-in). Only accounts with a verified email are accepted.
 */
export async function requireCustomer(req: Request): Promise<Customer> {
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) throw new HttpError(401, 'Please sign in to continue.')
  const { data, error } = await adminDb().auth.getUser(token)
  const user = data?.user
  if (error || !user?.email || !user.email_confirmed_at) throw new HttpError(401, 'Your session has expired. Please sign in again.')
  return { id: user.id, email: user.email.toLowerCase() }
}

/** Checks the request comes from a signed-in admin (Supabase session token). Returns their user id. */
export async function requireAdmin(req: Request): Promise<string> {
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) throw new HttpError(401, 'Please sign in again.')
  const db = adminDb()
  const { data, error } = await db.auth.getUser(token)
  if (error || !data.user) throw new HttpError(401, 'Please sign in again.')
  const { data: admin } = await db.from('admins').select('user_id').eq('user_id', data.user.id).maybeSingle()
  if (!admin) throw new HttpError(403, 'Only admins can do this.')
  return data.user.id
}
