import test from 'node:test'
import assert from 'node:assert/strict'
import { createOrder, finalizePayment, cancelOrder } from '../legacy-api/_lib/orders.ts'
import { handleDeleteVariant } from '../legacy-api/admin-variants.ts'
import { HttpError } from '../legacy-api/_lib/http.ts'
import type { Order } from '../shared/store.ts'

test('Phase 7 — Checkout and Order Lifecycle (TD-14)', async (t) => {
  const mockProduct = {
    id: 'prod-001',
    slug: 'silk-banarasi-saree',
    name: 'Silk Banarasi Saree',
    price: 4999, // Canonical server price
    images: ['/images/saree-red.jpg'],
    is_active: true,
    hsn: '5208',
  }

  const mockVariantRed = {
    id: 'var-red-001',
    product_id: 'prod-001',
    sku: 'SLK00001-RED-FS',
    is_active: true,
    color: { id: 'col-red', name: 'Crimson Red', code: 'RED' },
    size: { id: 'siz-fs', name: 'Free Size', code: 'FS' },
    inventory: [{ variant_id: 'var-red-001', quantity: 5 }],
  }

  const mockVariantBlue = {
    id: 'var-blue-001',
    product_id: 'prod-001',
    sku: 'SLK00001-BLU-FS',
    is_active: true,
    color: { id: 'col-blu', name: 'Royal Blue', code: 'BLU' },
    size: { id: 'siz-fs', name: 'Free Size', code: 'FS' },
    inventory: [{ variant_id: 'var-blue-001', quantity: 0 }], // Out of stock
  }

  const mockCustomer = {
    name: 'Priya Sharma',
    email: 'priya@example.com',
    phone: '9876543210',
    address: {
      line1: '123 MG Road',
      line2: 'Apt 4B',
      city: 'Bengaluru',
      state: 'Karnataka',
      pincode: '560001',
    },
  }

  await t.test('14.2 & 14.3: Order creation resolves pricing, SKUs, and snapshots from database', async () => {
    const insertedOrders: any[] = []
    const insertedOrderItems: any[] = []

    const mockDb = {
      from: (table: string) => ({
        select: (cols?: string) => ({
          in: (col: string, vals: any[]) => ({
            maybeSingle: async () => ({ data: null, error: null }),
            then: (resolve: any) =>
              resolve({
                data: table === 'products' ? [mockProduct] : [mockVariantRed],
                error: null,
              }),
          }),
          or: (expr: string) => ({
            then: (resolve: any) =>
              resolve({
                data: [mockVariantRed],
                error: null,
              }),
          }),
          eq: (col: string, val: any) => ({
            maybeSingle: async () => ({ data: null, error: null }),
            then: (resolve: any) => resolve({ data: [], error: null }),
          }),
        }),
        insert: (data: any) => {
          if (table === 'orders') {
            const row = { id: 'ord-123', order_number: 'SL1001', ...data }
            insertedOrders.push(row)
            return {
              select: () => ({
                single: async () => ({ data: row, error: null }),
              }),
            }
          }
          if (table === 'order_items') {
            insertedOrderItems.push(...(Array.isArray(data) ? data : [data]))
            return { error: null }
          }
          return { error: null }
        },
        update: (data: any) => ({
          eq: (col: string, val: any) => ({ error: null }),
        }),
      }),
    }

    let razorpayCreated = false
    const mockRazorpay = async (amount: number, receipt: string) => {
      razorpayCreated = true
      assert.equal(amount, 499900, 'Amount in paise matches 4999 * 100 (free shipping)')
      assert.equal(receipt, 'SL1001')
      return 'order_rzp_123'
    }

    // Client attempts to pass a cheated price (e.g. 100 instead of 4999)
    const result = await createOrder(
      {
        userId: 'user-priya',
        customer: mockCustomer,
        items: [
          {
            slug: 'silk-banarasi-saree',
            variantId: 'var-red-001',
            quantity: 1,
            // Client price ignored
          },
        ],
      },
      { db: mockDb, createRazorpayOrder: mockRazorpay }
    )

    assert.ok(razorpayCreated, 'Razorpay order was created')
    assert.equal(result.subtotal, 4999, 'Resolved server price 4999')
    assert.equal(result.total, 4999, 'Total is 4999')
    assert.equal(result.lines[0].price, 4999, 'Item price is server price')
    assert.equal(result.lines[0].variant_id, 'var-red-001', 'Variant ID preserved')
    assert.equal(result.lines[0].sku, 'SLK00001-RED-FS', 'SKU snapshot preserved')
    assert.equal(result.lines[0].color, 'Crimson Red', 'Color snapshot preserved')
    assert.equal(result.lines[0].size, 'Free Size', 'Size snapshot preserved')

    // Verify order_items snapshot table was populated
    assert.equal(insertedOrderItems.length, 1)
    assert.equal(insertedOrderItems[0].variant_id, 'var-red-001')
    assert.equal(insertedOrderItems[0].sku, 'SLK00001-RED-FS')
    assert.equal(insertedOrderItems[0].product_name, 'Silk Banarasi Saree')
    assert.equal(insertedOrderItems[0].color_name, 'Crimson Red')
    assert.equal(insertedOrderItems[0].size_name, 'Free Size')
    assert.equal(insertedOrderItems[0].quantity, 1)
    assert.equal(insertedOrderItems[0].unit_price, 4999)
  })

  await t.test('14.3: Order creation rejects out-of-stock variants', async () => {
    const mockDb = {
      from: (table: string) => ({
        select: (cols?: string) => ({
          in: (col: string, vals: any[]) => ({
            then: (resolve: any) =>
              resolve({
                data: table === 'products' ? [mockProduct] : [mockVariantBlue],
                error: null,
              }),
          }),
          or: () => ({
            then: (resolve: any) =>
              resolve({
                data: [mockVariantBlue],
                error: null,
              }),
          }),
        }),
      }),
    }

    await assert.rejects(
      async () => {
        await createOrder(
          {
            userId: 'user-priya',
            customer: mockCustomer,
            items: [
              {
                slug: 'silk-banarasi-saree',
                variantId: 'var-blue-001',
                quantity: 1,
              },
            ],
          },
          { db: mockDb }
        )
      },
      (err: any) => {
        assert.ok(err instanceof HttpError)
        assert.equal(err.status, 409)
        assert.match(err.message, /sold out/i)
        return true
      }
    )
  })

  await t.test('14.4 & 18.4: Payment confirmation deducts variant stock and prevents duplicate deduction', async () => {
    let stockQuantity = 5
    let orderStatus = 'pending_payment'
    let deductionCount = 0
    let emailsSent = 0

    const mockOrder: Order = {
      id: 'ord-123',
      order_number: 'SL1001',
      status: 'paid',
      customer_name: mockCustomer.name,
      customer_email: mockCustomer.email,
      customer_phone: mockCustomer.phone,
      address: mockCustomer.address,
      items: [
        {
          product_id: 'prod-001',
          variant_id: 'var-red-001',
          sku: 'SLK00001-RED-FS',
          slug: 'silk-banarasi-saree',
          name: 'Silk Banarasi Saree',
          image: '/images/saree-red.jpg',
          size: 'Free Size',
          color: 'Crimson Red',
          price: 4999,
          quantity: 2,
        },
      ],
      subtotal: 4999 * 2,
      discount: 0,
      coupon_code: null,
      shipping: 0,
      total: 4999 * 2,
      refunded_amount: 0,
    }

    const mockDb = {
      rpc: async (fn: string, params: any) => {
        if (fn === 'mark_order_paid') {
          assert.equal(params.p_razorpay_order_id, 'order_rzp_123')
          assert.equal(params.p_payment_id, 'pay_123')

          if (orderStatus === 'pending_payment') {
            orderStatus = 'paid'
            stockQuantity -= 2 // Deduct variant stock
            deductionCount += 1
            return {
              data: {
                order: { ...mockOrder, status: 'paid' },
                newly_paid: true,
              },
              error: null,
            }
          } else {
            // Already paid: idempotent call
            return {
              data: {
                order: { ...mockOrder, status: 'paid' },
                newly_paid: false,
              },
              error: null,
            }
          }
        }
        return { data: null, error: null }
      },
      from: (table: string) => ({
        update: () => ({
          eq: () => ({
            is: () => Promise.resolve({ error: null }),
          }),
        }),
      }),
    }

    // First call: customer completes payment verification
    const order1 = await finalizePayment('order_rzp_123', 'pay_123', {
      db: mockDb,
      sendEmails: false,
    })
    assert.ok(order1)
    assert.equal(orderStatus, 'paid')
    assert.equal(stockQuantity, 3, 'Variant stock deducted from 5 to 3')
    assert.equal(deductionCount, 1)

    // Second call: duplicate webhook delivered minutes later
    const order2 = await finalizePayment('order_rzp_123', 'pay_123', {
      db: mockDb,
      sendEmails: false,
    })
    assert.ok(order2)
    assert.equal(stockQuantity, 3, 'Variant stock remains 3 (NO duplicate deduction)')
    assert.equal(deductionCount, 1, 'Deduction happened only once')
  })

  await t.test('14.5 & 18.4: Order cancellation restores variant stock idempotently', async () => {
    let stockQuantity = 3
    let orderStatus = 'paid'
    let restorationCount = 0

    const mockCancelledOrder: Order = {
      id: 'ord-123',
      order_number: 'SL1001',
      status: 'cancelled',
      customer_name: mockCustomer.name,
      customer_email: mockCustomer.email,
      customer_phone: mockCustomer.phone,
      address: mockCustomer.address,
      items: [
        {
          product_id: 'prod-001',
          variant_id: 'var-red-001',
          sku: 'SLK00001-RED-FS',
          slug: 'silk-banarasi-saree',
          name: 'Silk Banarasi Saree',
          image: '/images/saree-red.jpg',
          size: 'Free Size',
          color: 'Crimson Red',
          price: 4999,
          quantity: 2,
        },
      ],
      subtotal: 9998,
      discount: 0,
      coupon_code: null,
      shipping: 0,
      total: 9998,
      refunded_amount: 0,
    }

    const mockDb = {
      rpc: async (fn: string, params: any) => {
        if (fn === 'cancel_order') {
          assert.equal(params.p_order_id, 'ord-123')

          if (orderStatus === 'paid' || orderStatus === 'shipped') {
            orderStatus = 'cancelled'
            stockQuantity += 2 // Restore variant stock
            restorationCount += 1
            return {
              data: mockCancelledOrder,
              error: null,
            }
          } else {
            // Already cancelled or pending_payment
            return {
              data: null,
              error: { message: 'Only paid or shipped orders can be cancelled' },
            }
          }
        }
        return { data: null, error: null }
      },
    }

    // 1. Cancel paid order -> stock restored
    const cancelled = await cancelOrder('ord-123', { db: mockDb })
    assert.equal(cancelled.status, 'cancelled')
    assert.equal(stockQuantity, 5, 'Variant stock restored from 3 to 5')
    assert.equal(restorationCount, 1)

    // 2. Second cancellation call on already cancelled order -> rejected, no duplicate restoration
    await assert.rejects(
      async () => {
        await cancelOrder('ord-123', { db: mockDb })
      },
      (err: any) => {
        assert.ok(err instanceof HttpError)
        assert.match(err.message, /only paid or shipped orders can be cancelled/i)
        return true
      }
    )
    assert.equal(stockQuantity, 5, 'Stock remains 5 (NO duplicate restoration)')
    assert.equal(restorationCount, 1)
  })

  await t.test('6.5 & 14.2: Referential integrity protects variants with order items from deletion', async () => {
    const mockDb = {
      from: (table: string) => ({
        select: (cols: string, opts?: any) => ({
          eq: (col: string, val: string) => {
            if (table === 'order_items') {
              // Variant has historical order items
              return Promise.resolve({ count: 1, error: null })
            }
            if (table === 'variant_inventory') {
              return { maybeSingle: async () => ({ data: { quantity: 0 }, error: null }) }
            }
            return Promise.resolve({ data: null, error: null })
          },
        }),
      }),
    }

    const testVariantId = 'a0000000-0000-0000-0000-000000000001'
    const req = new Request(`https://example.com/api/admin-variants?id=${testVariantId}`, {
      method: 'DELETE',
    })

    await assert.rejects(
      async () => {
        await handleDeleteVariant(req, {
          db: mockDb,
          authenticateAdmin: async () => ({ id: 'admin-1', email: 'admin@shreem.com' }),
        })
      },
      (err: any) => {
        assert.ok(err instanceof HttpError)
        assert.equal(err.status, 409)
        assert.match(err.message, /cannot delete variant with historical order items/i)
        return true
      }
    )
  })
})
