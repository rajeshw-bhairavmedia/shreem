import test from 'node:test'
import assert from 'node:assert/strict'
import { formatProductCode } from '../legacy-api/_lib/product-code.ts'
import { constructSku } from '../legacy-api/_lib/sku.ts'
import { setVariantInventory } from '../legacy-api/_lib/inventory.ts'
import { priceCart, type CartItemInput } from '../legacy-api/_lib/cart.ts'
import { createOrder, finalizePayment, cancelOrder } from '../legacy-api/_lib/orders.ts'
import { toProduct } from '../src/lib/supabase.ts'
import { HttpError } from '../legacy-api/_lib/http.ts'
import type { ProductRow } from '../shared/store.ts'

test('Phase 10 — End-to-End Customer Purchase Lifecycle (TD-19 19.8, TD-20)', async (t) => {
  const PRODUCT_ID = '11111111-1111-4111-8111-111111111111'
  const COLOR_ID = '22222222-2222-4222-8222-222222222222'
  const SIZE_ID = '33333333-3333-4333-8333-333333333333'
  const VARIANT_ID = '44444444-4444-4444-8444-444444444444'
  const INVENTORY_ID = '55555555-5555-4555-8555-555555555555'
  const USER_ID = '66666666-6666-4666-8666-666666666666'

  // Shared in-memory database state across the lifecycle simulation
  const state = {
    products: [] as any[],
    colors: [] as any[],
    sizes: [] as any[],
    product_variants: [] as any[],
    variant_inventory: [] as any[],
    orders: [] as any[],
    order_items: [] as any[],
  }

  // Database mock wired to state
  const mockDb = {
    from: (table: string) => {
      const getList = () => (state as any)[table] || []

      const queryObj: any = {
        _filters: [] as Array<(row: any) => boolean>,
        select: (cols?: string) => queryObj,
        eq: (col: string, val: any) => {
          queryObj._filters.push((row: any) => row[col] === val)
          return queryObj
        },
        in: (col: string, vals: any[]) => {
          queryObj._filters.push((row: any) => vals.includes(row[col]))
          return queryObj
        },
        or: (expr: string) => {
          return queryObj
        },
        order: () => queryObj,
        limit: () => queryObj,
        maybeSingle: async () => {
          let list = getList()
          for (const f of queryObj._filters) list = list.filter(f)
          return { data: list[0] ?? null, error: null }
        },
        single: async () => {
          let list = getList()
          for (const f of queryObj._filters) list = list.filter(f)
          if (!list[0]) return { data: null, error: new Error('Not found') }
          return { data: list[0], error: null }
        },
        then: (resolve: any, reject?: any) => {
          let list = getList()
          for (const f of queryObj._filters) list = list.filter(f)
          // If querying product_variants, attach relational objects
          if (table === 'product_variants') {
            list = list.map((v: any) => ({
              ...v,
              color: state.colors.find((c) => c.id === v.color_id),
              size: state.sizes.find((s) => s.id === v.size_id),
              inventory: state.variant_inventory.filter((i) => i.variant_id === v.id),
            }))
          }
          return Promise.resolve({ data: list, error: null }).then(resolve, reject)
        },
        insert: (record: any) => {
          const rows = Array.isArray(record) ? record : [record]
          for (const r of rows) {
            const rowWithId = {
              id: r.id || `${table}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              created_at: new Date().toISOString(),
              ...r,
            }
            if (table === 'orders') {
              if (!rowWithId.order_number) rowWithId.order_number = 'SHR10001'
              if (!rowWithId.status) rowWithId.status = 'pending_payment'
            }
            ;((state as any)[table] = (state as any)[table] || []).push(rowWithId)
          }
          const lastRow = (state as any)[table][(state as any)[table].length - 1]
          return {
            select: () => ({
              single: async () => ({ data: lastRow, error: null }),
            }),
            then: (resolve: any) => resolve({ data: rows, error: null }),
          }
        },
        update: (patch: any) => ({
          eq: (col: string, val: any) => {
            const list = getList()
            const found = list.find((row: any) => row[col] === val)
            if (found) {
              Object.assign(found, patch, { updated_at: new Date().toISOString() })
            }
            return {
              select: () => ({
                single: async () => ({ data: found ?? null, error: found ? null : new Error('Not found') }),
              }),
              is: () => Promise.resolve({ error: null }),
              then: (resolve: any) => resolve({ data: found ? [found] : [], error: null }),
            }
          },
        }),
        delete: () => ({
          eq: (col: string, val: any) => {
            const list = getList()
            const idx = list.findIndex((row: any) => row[col] === val)
            if (idx !== -1) list.splice(idx, 1)
            return Promise.resolve({ error: null })
          },
        }),
      }

      return queryObj
    },
    rpc: async (func: string, params: any) => {
      if (func === 'set_variant_inventory') {
        let inv = state.variant_inventory.find((i) => i.variant_id === params.p_variant_id)
        if (params.p_quantity < 0) {
          return { data: null, error: { message: 'Quantity must be non-negative' } }
        }
        if (!inv) {
          inv = { id: INVENTORY_ID, variant_id: params.p_variant_id, quantity: params.p_quantity }
          state.variant_inventory.push(inv)
        } else {
          inv.quantity = params.p_quantity
        }
        return { data: inv, error: null }
      }
      if (func === 'deduct_variant_inventory') {
        const inv = state.variant_inventory.find((i) => i.variant_id === params.p_variant_id)
        if (!inv || inv.quantity < params.p_quantity) {
          return { data: null, error: { message: 'Insufficient stock' } }
        }
        inv.quantity -= params.p_quantity
        return { data: inv.quantity, error: null }
      }
      if (func === 'restore_variant_inventory') {
        const inv = state.variant_inventory.find((i) => i.variant_id === params.p_variant_id)
        if (!inv) {
          return { data: null, error: { message: 'Inventory record not found' } }
        }
        inv.quantity += params.p_quantity
        return { data: inv.quantity, error: null }
      }
      if (func === 'mark_order_paid') {
        const ord = state.orders.find((o) => o.razorpay_order_id === params.p_razorpay_order_id)
        if (!ord) return { data: null, error: null }
        if (ord.status !== 'pending_payment') {
          // Idempotent duplicate delivery: do not deduct again
          return { data: { order: ord, newly_paid: false }, error: null }
        }
        ord.status = 'paid'
        ord.paid_at = new Date().toISOString()
        ord.razorpay_payment_id = params.p_payment_id

        // Deduct variant stock
        for (const item of ord.items || []) {
          if (item.variant_id) {
            const inv = state.variant_inventory.find((i) => i.variant_id === item.variant_id)
            if (inv) inv.quantity -= item.quantity
          }
        }
        return { data: { order: ord, newly_paid: true }, error: null }
      }
      if (func === 'cancel_order') {
        const ord = state.orders.find((o) => o.id === params.p_order_id)
        if (!ord || !['paid', 'shipped'].includes(ord.status)) {
          return { data: null, error: { message: 'Only paid or shipped orders can be cancelled' } }
        }
        ord.status = 'cancelled'
        // Restore variant stock
        for (const item of ord.items || []) {
          if (item.variant_id) {
            const inv = state.variant_inventory.find((i) => i.variant_id === item.variant_id)
            if (inv) inv.quantity += item.quantity
          }
        }
        return { data: ord, error: null }
      }
      return { data: null, error: new Error(`Unknown RPC ${func}`) }
    },
  }

  // --- Step 1: Admin Product Creation & Product Code Generation ---
  let productCode: string
  await t.test('1. Admin Product Creation & Product Code Generation', async () => {
    productCode = formatProductCode(1)
    assert.equal(productCode, 'PRD00001')

    const productRow = {
      id: PRODUCT_ID,
      product_code: productCode,
      name: 'Chanderi Silk Saree',
      slug: 'chanderi-silk-saree',
      description: 'Handcrafted authentic Chanderi silk saree',
      price: 6499,
      original_price: 7999,
      category: 'sarees',
      style: 'traditional',
      images: ['/images/chanderi.jpg'],
      is_active: true,
      hsn: '5007',
    }
    state.products.push(productRow)
    assert.equal(productRow.product_code, 'PRD00001')
  })

  // --- Step 2: Color and Size Selection from Masters ---
  await t.test('2. Centralized Color & Size Master Data', async () => {
    const crimsonColor = {
      id: COLOR_ID,
      name: 'Crimson Red',
      code: 'CRM',
      hex_code: '#DC143C',
      is_active: true,
    }
    const freeSize = {
      id: SIZE_ID,
      name: 'Free Size',
      code: 'FS',
      category: 'apparel',
      sort_order: 1,
      is_active: true,
    }
    state.colors.push(crimsonColor)
    state.sizes.push(freeSize)

    assert.equal(crimsonColor.code, 'CRM')
    assert.equal(freeSize.code, 'FS')
  })

  // --- Step 3: Explicit Variant Creation & SKU Generation ---
  let generatedSku: string
  await t.test('3. Explicit Variant Creation & SKU Generation', async () => {
    generatedSku = constructSku(productCode, 'CRM', 'FS')
    assert.equal(generatedSku, 'PRD00001-CRM-FS')

    const variantRow = {
      id: VARIANT_ID,
      product_id: PRODUCT_ID,
      color_id: COLOR_ID,
      size_id: SIZE_ID,
      sku: generatedSku,
      is_active: true,
    }
    state.product_variants.push(variantRow)

    // Zero Inventory Initialization (TD-08 8.4)
    const inventoryRow = {
      id: INVENTORY_ID,
      variant_id: VARIANT_ID,
      quantity: 0,
    }
    state.variant_inventory.push(inventoryRow)

    assert.equal(inventoryRow.quantity, 0, 'New variant inventory must initialize at 0')
  })

  // --- Step 4: Admin Stock Management ---
  await t.test('4. Admin Stock Management updates authoritative stock', async () => {
    const updated = await setVariantInventory(VARIANT_ID, 10, { db: mockDb })
    assert.equal(updated.quantity, 10)
    assert.equal(state.variant_inventory[0].quantity, 10)

    // Negative stock rejected
    await assert.rejects(
      async () => setVariantInventory(VARIANT_ID, -5, { db: mockDb }),
      HttpError,
      'Negative stock must be rejected'
    )
  })

  // --- Step 5: Storefront Variant Selection & Stock Display ---
  await t.test('5. Storefront maps normalized variants and derives availability', async () => {
    const productRow: ProductRow = {
      ...state.products[0],
      variants: [
        {
          id: VARIANT_ID,
          sku: generatedSku,
          is_active: true,
          color: state.colors[0],
          size: state.sizes[0],
          inventory: [{ quantity: 10 }],
        },
      ],
    }

    const domainProduct = toProduct(productRow)
    assert.equal(domainProduct.available, true)
    assert.deepEqual(domainProduct.colors, ['Crimson Red'])
    assert.deepEqual(domainProduct.sizes, ['Free Size'])
    assert.equal(domainProduct.variants?.[0].sku, generatedSku)
  })

  // --- Step 6: Cart Validation, Pricing & Oversell Protection ---
  await t.test('6. Cart Validation resolves authoritative variant and stock', async () => {
    const cartInput: CartItemInput[] = [
      {
        slug: 'chanderi-silk-saree',
        variantId: VARIANT_ID,
        color: 'Crimson Red',
        size: 'Free Size',
        quantity: 2,
      },
    ]

    const priced = await priceCart(mockDb, cartInput)
    assert.equal(priced.subtotal, 6499 * 2)
    assert.equal(priced.lines.length, 1)
    assert.equal(priced.lines[0].variant_id, VARIANT_ID)
    assert.equal(priced.lines[0].sku, generatedSku)
    assert.equal(priced.lines[0].price, 6499)

    // Requesting more than available stock throws 409
    const oversellCart: CartItemInput[] = [
      {
        slug: 'chanderi-silk-saree',
        variantId: VARIANT_ID,
        color: 'Crimson Red',
        size: 'Free Size',
        quantity: 15, // Only 10 available
      },
    ]
    await assert.rejects(
      async () => priceCart(mockDb, oversellCart),
      (err: any) => err instanceof HttpError && err.status === 409
    )
  })

  // --- Step 7: Order Creation with Line Item Snapshots ---
  let createdOrderId: string
  let razorpayOrderId: string
  await t.test('7. Order Creation saves immutable variant snapshots', async () => {
    const customer = {
      name: 'Aditi Deshmukh',
      email: 'aditi@example.com',
      phone: '9876543210',
      address: {
        line1: 'Flat 402, Lotus Towers',
        city: 'Pune',
        state: 'Maharashtra',
        pincode: '411001',
      },
    }

    const result = await createOrder(
      {
        userId: USER_ID,
        customer,
        items: [
          {
            slug: 'chanderi-silk-saree',
            variantId: VARIANT_ID,
            color: 'Crimson Red',
            size: 'Free Size',
            quantity: 2,
          },
        ],
      },
      {
        db: mockDb,
        createRazorpayOrder: async () => 'order_rp_mock_9999',
      }
    )

    createdOrderId = result.order.id
    razorpayOrderId = result.razorpayOrderId
    assert.ok(createdOrderId)
    assert.equal(razorpayOrderId, 'order_rp_mock_9999')
    assert.equal(result.lines[0].variant_id, VARIANT_ID)
    assert.equal(result.lines[0].sku, generatedSku)
    assert.equal(state.orders[0].status, 'pending_payment')
  })

  // --- Step 8: Payment Confirmation & Authoritative Stock Deduction ---
  await t.test('8. Payment Confirmation deducts variant stock atomically', async () => {
    assert.equal(state.variant_inventory[0].quantity, 10)

    const paidOrder = await finalizePayment(razorpayOrderId, 'pay_mock_1111', {
      db: mockDb,
      sendEmails: false,
    })

    assert.ok(paidOrder)
    assert.equal(paidOrder.status, 'paid')
    assert.equal(state.variant_inventory[0].quantity, 8, 'Variant inventory must decrease from 10 to 8')
  })

  // --- Step 9: Duplicate Payment Webhook Idempotency ---
  await t.test('9. Duplicate Payment Callback does not deduct stock again', async () => {
    const secondCall = await finalizePayment(razorpayOrderId, 'pay_mock_1111', {
      db: mockDb,
      sendEmails: false,
    })

    assert.ok(secondCall)
    assert.equal(state.variant_inventory[0].quantity, 8, 'Variant inventory must remain 8 (no double deduction)')
  })

  // --- Step 10: Cancellation & Stock Restoration ---
  await t.test('10. Order Cancellation restores variant stock atomically', async () => {
    const cancelled = await cancelOrder(createdOrderId, { db: mockDb })
    assert.equal(cancelled.status, 'cancelled')
    assert.equal(state.variant_inventory[0].quantity, 10, 'Variant inventory must be restored back to 10')
  })

  // --- Step 11: Duplicate Cancellation Idempotency ---
  await t.test('11. Duplicate Cancellation is rejected and prevents stock over-restoration', async () => {
    await assert.rejects(
      async () => cancelOrder(createdOrderId, { db: mockDb }),
      (err: any) => err instanceof HttpError && err.status === 400
    )
    assert.equal(state.variant_inventory[0].quantity, 10, 'Variant inventory must strictly remain 10')
  })
})
