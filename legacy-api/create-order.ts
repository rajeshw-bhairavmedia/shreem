import { INDIAN_STATES, type Address } from '../shared/store.js'
import { requireCustomer } from './_lib/auth.js'
import { parseItems, str } from './_lib/cart.js'
import { HttpError, env, handle, json } from './_lib/http.js'
import { createOrder } from './_lib/orders.js'

function parseCustomer(raw: unknown) {
  const c = (raw ?? {}) as Record<string, unknown>
  const name = str(c.name, 100)
  const email = str(c.email, 200).toLowerCase()
  const phone = str(c.phone, 20).replace(/[\s-]/g, '').replace(/^(\+91|91|0)(?=\d{10}$)/, '')
  const address: Address = {
    line1: str(c.line1),
    line2: str(c.line2),
    city: str(c.city, 100),
    state: str(c.state, 100),
    pincode: str(c.pincode, 6),
  }
  if (name.length < 2) throw new HttpError(400, 'Please enter your full name.')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Please enter a valid email address.')
  if (!/^[6-9]\d{9}$/.test(phone)) throw new HttpError(400, 'Please enter a valid 10-digit mobile number.')
  if (!address.line1) throw new HttpError(400, 'Please enter your address.')
  if (!address.city) throw new HttpError(400, 'Please enter your city.')
  if (!INDIAN_STATES.includes(address.state)) throw new HttpError(400, 'Please choose your state.')
  if (!/^\d{6}$/.test(address.pincode)) throw new HttpError(400, 'Please enter a valid 6-digit PIN code.')
  return { name, email, phone, address }
}

export const POST = handle(async (req) => {
  // Checkout needs a signed-in customer (email verified by code); the order is
  // linked to their account and uses their verified email.
  const account = await requireCustomer(req)
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const items = parseItems(body?.items)
  const customer = parseCustomer({ ...((body?.customer ?? {}) as object), email: account.email })
  const couponCode = str(body?.couponCode, 30)

  // Prices, stock and discounts always come from the database, never from the browser (TD-14 14.3)
  const result = await createOrder({
    userId: account.id,
    customer,
    items,
    couponCode: couponCode || null,
  })

  return json({
    orderNumber: result.order.order_number,
    razorpayOrderId: result.razorpayOrderId,
    amount: result.total * 100,
    currency: 'INR',
    keyId: env('RAZORPAY_KEY_ID'),
  })
})
