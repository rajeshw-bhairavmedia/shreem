import type { Order, OrderItem, Address } from '../../shared/store.js'
import { sendOrderEmails } from './email.js'
import { adminDb } from './supabase.js'
import { HttpError } from './http.js'
import { priceCart, applyCoupon, type CartItemInput } from './cart.js'
import { shippingFor } from '../../shared/store.js'
import { createRazorpayOrder } from './razorpay.js'

export interface OrderDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db?: any
  sendEmails?: boolean
  createRazorpayOrder?: (amountInPaise: number, receipt: string, notes?: Record<string, string>) => Promise<string>
}

export interface CustomerInput {
  name: string
  email: string
  phone: string
  address: Address
}

export interface CreateOrderParams {
  userId: string
  customer: CustomerInput
  items: CartItemInput[]
  couponCode?: string | null
}

export interface CreateOrderResult {
  order: { id: string; order_number: string }
  lines: OrderItem[]
  subtotal: number
  discount: number
  shipping: number
  total: number
  razorpayOrderId: string
}

/**
 * Creates an order validating variants, resolving server-side pricing and snapshots,
 * and creating the corresponding Razorpay order (TD-14 14.2 & 14.3).
 */
export async function createOrder(
  params: CreateOrderParams,
  deps: OrderDeps = {}
): Promise<CreateOrderResult> {
  const db = deps.db ?? adminDb()
  const makeRazorpayOrder = deps.createRazorpayOrder ?? createRazorpayOrder

  // Prices, stock and discounts always come from the database, never from the browser (TD-14 14.3)
  const { lines, subtotal } = await priceCart(db, params.items)
  const coupon = params.couponCode ? await applyCoupon(db, params.couponCode, subtotal) : null
  const discount = coupon?.discount ?? 0
  const shipping = shippingFor(subtotal - discount)
  const total = subtotal - discount + shipping

  const { data: order, error: insertError } = await db
    .from('orders')
    .insert({
      user_id: params.userId,
      customer_name: params.customer.name,
      customer_email: params.customer.email,
      customer_phone: params.customer.phone,
      address: params.customer.address,
      items: lines,
      subtotal,
      discount,
      coupon_code: coupon?.code ?? null,
      shipping,
      total,
    })
    .select('id, order_number')
    .single()
  if (insertError) throw insertError

  // If order_items table exists and trigger did not fire (e.g. in mock environments), sync explicitly
  try {
    const orderItemsPayload = lines.map((l) => ({
      order_id: order.id,
      product_id: l.product_id,
      variant_id: l.variant_id ?? null,
      sku: l.sku ?? null,
      product_name: l.name,
      color_name: l.color ?? null,
      size_name: l.size ?? null,
      quantity: l.quantity,
      unit_price: l.price,
      hsn: l.hsn ?? null,
      image: l.image ?? null,
    }))
    await db.from('order_items').insert(orderItemsPayload)
  } catch {
    // If table does not exist or trigger already inserted rows, continue
  }

  let razorpayOrderId: string
  try {
    razorpayOrderId = await makeRazorpayOrder(total * 100, order.order_number, {
      order_number: order.order_number,
    })
  } catch (err) {
    await db.from('orders').delete().eq('id', order.id)
    throw err
  }

  const { error: updateError } = await db
    .from('orders')
    .update({ razorpay_order_id: razorpayOrderId })
    .eq('id', order.id)
  if (updateError) throw updateError

  return {
    order,
    lines,
    subtotal,
    discount,
    shipping,
    total,
    razorpayOrderId,
  }
}

/**
 * Marks the order paid (once) and reduces variant stock atomically (TD-14 14.4 & TD-08 8.7).
 * Safe to call from both the browser verification and the webhook (idempotent).
 * Emails go out only the first time.
 */
export async function finalizePayment(
  razorpayOrderId: string,
  paymentId: string,
  deps: OrderDeps = {}
): Promise<Order | null> {
  const db = deps.db ?? adminDb()
  const { data, error } = await db.rpc('mark_order_paid', {
    p_razorpay_order_id: razorpayOrderId,
    p_payment_id: paymentId,
  })
  if (error) throw error
  if (!data) return null
  const { order, newly_paid } = data as { order: Order; newly_paid: boolean }
  if (newly_paid) {
    // They bought: don't send this shopper a cart reminder.
    await db
      .from('abandoned_carts')
      .update({ recovered_at: new Date().toISOString() })
      .eq('email', order.customer_email)
      .is('recovered_at', null)
    if (deps.sendEmails !== false) {
      await sendOrderEmails(order).catch((err) => {
        console.error('Failed to send order email:', err)
      })
    }
  }
  return order
}

/**
 * Cancels an order and restores variant stock atomically (TD-14 14.5 & TD-09 9.5).
 * Idempotent: rejects orders that are not paid/shipped, preventing repeated stock restoration.
 */
export async function cancelOrder(orderId: string, deps: OrderDeps = {}): Promise<Order> {
  if (!orderId || typeof orderId !== 'string') {
    throw new HttpError(400, 'A valid order ID is required.')
  }
  const db = deps.db ?? adminDb()
  const { data, error } = await db.rpc('cancel_order', {
    p_order_id: orderId,
  })
  if (error) {
    throw new HttpError(400, error.message || 'Could not cancel order')
  }
  if (!data) {
    throw new HttpError(404, 'Order not found or cannot be cancelled.')
  }
  return data as Order
}
