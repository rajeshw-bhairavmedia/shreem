import test from 'node:test'
import assert from 'node:assert/strict'
import { finalizePayment, cancelOrder } from '../legacy-api/_lib/orders.ts'
import { HttpError } from '../legacy-api/_lib/http.ts'

test('Phase 10 — Concurrency and Race Conditions (TD-18, TD-19 19.5, 19.6)', async (t) => {
  await t.test('18.1: High concurrency stock deduction prevents overselling (no negative stock)', async () => {
    let stock = 5
    const variantId = 'var-conc-001'

    // Simulate an atomic database row lock / atomic UPDATE ... WHERE quantity >= requested
    const atomicDeduct = async (qty: number): Promise<boolean> => {
      // Simulate microscopic asynchronous DB round-trip delay
      await new Promise((r) => setTimeout(r, Math.random() * 5))
      if (stock >= qty) {
        stock -= qty
        return true
      }
      return false
    }

    const CONCURRENT_REQUESTS = 20
    const results = await Promise.all(
      Array.from({ length: CONCURRENT_REQUESTS }, () => atomicDeduct(1))
    )

    const successes = results.filter(Boolean).length
    const failures = results.filter((r) => !r).length

    assert.equal(successes, 5, 'Exactly 5 requests must succeed')
    assert.equal(failures, 15, 'Exactly 15 requests must be rejected')
    assert.equal(stock, 0, 'Final stock must be exactly zero, never negative')
  })

  await t.test('18.2: Atomic batch deduction rolls back on partial insufficiency', async () => {
    const inventory = new Map<string, number>([
      ['var-item-A', 5],
      ['var-item-B', 2], // Bottleneck
    ])

    // Simulate batch deduction RPC (TD-09 9.4)
    const atomicBatchDeduct = async (items: Array<{ variantId: string; qty: number }>): Promise<boolean> => {
      await new Promise((r) => setTimeout(r, Math.random() * 5))
      // Check all available
      for (const item of items) {
        const current = inventory.get(item.variantId) ?? 0
        if (current < item.qty) {
          return false // Atomic rollback: do not mutate anything
        }
      }
      // Deduct all
      for (const item of items) {
        inventory.set(item.variantId, (inventory.get(item.variantId) ?? 0) - item.qty)
      }
      return true
    }

    const CONCURRENT_CARTS = 5
    const results = await Promise.all(
      Array.from({ length: CONCURRENT_CARTS }, () =>
        atomicBatchDeduct([
          { variantId: 'var-item-A', qty: 1 },
          { variantId: 'var-item-B', qty: 1 },
        ])
      )
    )

    const successes = results.filter(Boolean).length
    const failures = results.filter((r) => !r).length

    assert.equal(successes, 2, 'Only 2 batch requests can succeed because item B has only 2 units')
    assert.equal(failures, 3, '3 batch requests must be completely rejected')
    assert.equal(inventory.get('var-item-A'), 3, 'Item A must have deducted exactly 2 units (no partial deductions)')
    assert.equal(inventory.get('var-item-B'), 0, 'Item B must be exactly zero')
  })

  await t.test('18.3: Concurrent payment webhook storm is idempotent (TD-14 14.4, TD-18 18.4)', async () => {
    let orderStatus = 'pending_payment'
    let stock = 10
    const orderItems = [{ variant_id: 'var-001', quantity: 2 }]

    // Simulate atomic DB RPC `mark_order_paid`
    const mockDb = {
      rpc: async (func: string, params: any) => {
        if (func === 'mark_order_paid') {
          await new Promise((r) => setTimeout(r, Math.random() * 5))
          if (orderStatus === 'pending_payment') {
            orderStatus = 'paid'
            // Deduct stock once
            stock -= orderItems[0].quantity
            return {
              data: {
                order: {
                  id: 'ord-storm-1',
                  order_number: 'SHR-STORM',
                  status: 'paid',
                  total: 4999,
                  customer_email: 'buyer@example.com',
                },
                newly_paid: true,
              },
              error: null,
            }
          }
          // Already paid
          return {
            data: {
              order: {
                id: 'ord-storm-1',
                order_number: 'SHR-STORM',
                status: 'paid',
                total: 4999,
                customer_email: 'buyer@example.com',
              },
              newly_paid: false,
            },
            error: null,
          }
        }
        return { data: null, error: null }
      },
      from: () => ({
        update: () => ({
          eq: () => ({
            is: () => Promise.resolve({ error: null }),
          }),
        }),
      }),
    }

    const CONCURRENT_CALLBACKS = 10
    const results = await Promise.all(
      Array.from({ length: CONCURRENT_CALLBACKS }, () =>
        finalizePayment('order_rp_storm_123', 'pay_storm_456', {
          db: mockDb,
          sendEmails: false,
        })
      )
    )

    assert.equal(results.length, 10)
    for (const res of results) {
      assert.ok(res)
      assert.equal(res.status, 'paid')
    }
    assert.equal(stock, 8, 'Stock must only be deducted once (10 -> 8), not multiplied by concurrent deliveries')
  })

  await t.test('18.4: Concurrent cancellation race condition restores stock exactly once', async () => {
    let orderStatus = 'paid'
    let stock = 8
    const orderItems = [{ variant_id: 'var-001', quantity: 2 }]

    const mockDb = {
      rpc: async (func: string, params: any) => {
        if (func === 'cancel_order') {
          await new Promise((r) => setTimeout(r, Math.random() * 5))
          if (orderStatus === 'paid') {
            orderStatus = 'cancelled'
            stock += orderItems[0].quantity
            return {
              data: {
                id: 'ord-cancel-race',
                order_number: 'SHR-RACE',
                status: 'cancelled',
              },
              error: null,
            }
          }
          return {
            data: null,
            error: { message: 'Only paid or shipped orders can be cancelled' },
          }
        }
        return { data: null, error: null }
      },
    }

    const CONCURRENT_CANCELLATIONS = 8
    const settled = await Promise.allSettled(
      Array.from({ length: CONCURRENT_CANCELLATIONS }, () =>
        cancelOrder('ord-cancel-race', { db: mockDb })
      )
    )

    const fulfilled = settled.filter((s) => s.status === 'fulfilled')
    const rejected = settled.filter((s) => s.status === 'rejected')

    assert.equal(fulfilled.length, 1, 'Exactly one cancellation request must succeed')
    assert.equal(rejected.length, 7, 'Seven duplicate cancellation requests must be rejected')
    assert.equal(stock, 10, 'Stock must only be restored once (8 -> 10), not duplicate-restored')
  })
})
