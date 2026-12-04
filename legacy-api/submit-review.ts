import type { OrderItem } from '../shared/store.js'
import { requireCustomer } from './_lib/auth.js'
import { str } from './_lib/cart.js'
import { HttpError, handle, json } from './_lib/http.js'
import { adminDb } from './_lib/supabase.js'

// Product page → "Write a review". The customer must be signed in, and only
// customers with a paid order for the product (placed with their account or
// their verified email) can review it. Reviews appear after admin approval.
export const POST = handle(async (req) => {
  const customer = await requireCustomer(req)
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const slug = str(body?.slug, 200)
  const name = str(body?.name, 60)
  const title = str(body?.title, 100)
  const text = str(body?.body, 2000)
  const rating = Number(body?.rating)

  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new HttpError(400, 'Please choose a star rating.')
  if (name.length < 2) throw new HttpError(400, 'Please enter your name.')
  if (text.length < 10) throw new HttpError(400, 'Please write at least a sentence (10+ characters).')

  const db = adminDb()
  const { data: product } = await db.from('products').select('id').eq('slug', slug).maybeSingle()
  if (!product) throw new HttpError(404, 'Product not found.')

  // Orders placed with this account, plus guest orders with the same verified email
  // (order emails are stored lower-case). Exact matches only.
  const paidOrders = () =>
    db.from('orders').select('id, items, created_at').in('status', ['paid', 'shipped', 'delivered'])
  const [byUser, byEmail] = await Promise.all([
    paidOrders().eq('user_id', customer.id),
    paidOrders().eq('customer_email', customer.email),
  ])
  if (byUser.error) throw byUser.error
  if (byEmail.error) throw byEmail.error
  const orders = [...new Map([...(byUser.data ?? []), ...(byEmail.data ?? [])].map((o) => [o.id, o])).values()].sort(
    (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
  )
  const withProduct = orders.filter((o) => (o.items as OrderItem[]).some((i) => i.product_id === product.id))
  if (!withProduct.length) {
    throw new HttpError(403, 'Only customers who bought this piece can review it. We couldn\'t find a paid order for it on your account.')
  }

  // One review per product per order: use the most recent order not yet reviewed.
  const { data: reviewed } = await db
    .from('reviews')
    .select('order_id')
    .eq('product_id', product.id)
    .in('order_id', withProduct.map((o) => o.id))
  const done = new Set((reviewed ?? []).map((r) => r.order_id))
  const order = withProduct.find((o) => !done.has(o.id))
  if (!order) throw new HttpError(409, "You've already reviewed this product. Thank you!")

  const { error } = await db.from('reviews').insert({
    product_id: product.id,
    order_id: order.id,
    user_id: customer.id,
    name,
    rating,
    title: title || null,
    body: text,
  })
  if (error?.code === '23505') throw new HttpError(409, "You've already reviewed this product. Thank you!")
  if (error) throw error
  return json({ ok: true })
})
