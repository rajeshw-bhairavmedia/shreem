import { str } from './_lib/cart.js'
import { emailEnabled, otpEmailHtml, sendEmail } from './_lib/email.js'
import { HttpError, handle, json } from './_lib/http.js'
import { adminDb } from './_lib/supabase.js'

// Customer sign-in, step 1: email a 6-digit code.
//
// Supabase Auth generates the code (it stores only a hash, enforces expiry and
// single use, and issues the session when the browser verifies it with
// supabase.auth.verifyOtp). This function only creates the account if needed
// and delivers the code through Resend. The reply is the same whether or not an
// account already existed, so emails can't be probed.

/** Must match Authentication → Email → "Email OTP Expiration" in Supabase (600 s). */
const CODE_MINUTES = 10
/** Must match Authentication → Email → "Email OTP Length" in Supabase (6 digits). */
const EXPECTED_OTP_LENGTH = 6
const RESEND_AFTER_SECONDS = 60
const MAX_PER_EMAIL_PER_HOUR = 5
const MAX_PER_IP_PER_HOUR = 30

const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)

function clientIp(req: Request) {
  return (req.headers.get('x-forwarded-for')?.split(',')[0] || req.headers.get('x-real-ip') || '').trim().slice(0, 64) || null
}

export const POST = handle(async (req) => {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const email = str(body?.email, 200).toLowerCase()
  if (!isEmail(email)) throw new HttpError(400, 'Please enter a valid email address.')
  if (!emailEnabled()) throw new HttpError(503, 'Sign-in by email is not available right now. Please try again later.')

  const db = adminDb()
  const ip = clientIp(req)

  // Rate limits: one code a minute per email, a few an hour per email and per network.
  const hourAgo = new Date(Date.now() - 3600_000).toISOString()
  const [{ data: recent, error: recentError }, { count: ipCount, error: ipError }] = await Promise.all([
    db.from('otp_requests').select('created_at').eq('email', email).gte('created_at', hourAgo).order('created_at', { ascending: false }),
    ip
      ? db.from('otp_requests').select('id', { count: 'exact', head: true }).eq('ip', ip).gte('created_at', hourAgo)
      : Promise.resolve({ count: 0, error: null }),
  ])
  if (recentError) throw recentError
  if (ipError) throw ipError
  const last = recent?.[0]?.created_at
  if (last) {
    const wait = RESEND_AFTER_SECONDS - Math.floor((Date.now() - Date.parse(last)) / 1000)
    if (wait > 0) throw new HttpError(429, `Please wait ${wait} seconds before requesting another code.`)
  }
  if ((recent?.length ?? 0) >= MAX_PER_EMAIL_PER_HOUR || (ipCount ?? 0) >= MAX_PER_IP_PER_HOUR) {
    throw new HttpError(429, 'Too many codes requested. Please try again in an hour.')
  }

  // New customers get an account; its email is confirmed when they enter the code.
  const { error: createError } = await db.auth.admin.createUser({ email, email_confirm: false, user_metadata: { source: 'storefront' } })
  if (createError && createError.code !== 'email_exists' && !/already (been )?registered/i.test(createError.message)) throw createError

  const { data, error } = await db.auth.admin.generateLink({ type: 'magiclink', email })
  const code = typeof data?.properties?.email_otp === 'string' ? data.properties.email_otp : ''
  if (error || !code) throw error ?? new Error('Supabase did not return a sign-in code')

  if (code.length !== EXPECTED_OTP_LENGTH) {
    console.error('OTP length mismatch:', {
      expectedLength: EXPECTED_OTP_LENGTH,
      actualLength: code.length,
    })
    throw new HttpError(500, 'Sign-in by email is temporarily unavailable due to a configuration error. Please try again later.')
  }

  // Admin accounts sign in with their password at /admin only, never with a shop code
  // (a code session would carry admin rights).
  const { data: admin } = await db.from('admins').select('user_id').eq('user_id', data.user.id).maybeSingle()
  if (admin) throw new HttpError(403, 'This email is used for the store admin. Please shop with a different email.')

  await db.from('otp_requests').insert({ email, ip })
  try {
    await sendEmail(email, `${code} is your Shreem Lifestyle sign-in code`, otpEmailHtml(code, CODE_MINUTES))
  } catch (err) {
    console.error('OTP email failed:', err)
    throw new HttpError(502, "We couldn't send the email. Please check the address and try again.")
  }

  return json({ ok: true, resendAfter: RESEND_AFTER_SECONDS })
})
