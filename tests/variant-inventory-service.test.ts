import test from 'node:test'
import assert from 'node:assert/strict'
import {
  toInventory,
  getVariantInventory,
  getVariantsInventory,
  setVariantInventory,
  deductVariantInventory,
  restoreVariantInventory,
  validateStockAvailability,
  deductVariantsInventory,
  restoreVariantsInventory,
  type InventoryDeps,
} from '../legacy-api/_lib/inventory.js'
import { HttpError } from '../legacy-api/_lib/http.js'

interface MockInventoryRow {
  id: string
  variant_id: string
  quantity: number
  created_at: string
  updated_at: string
}

function createMockInventoryDb(initialInventory: MockInventoryRow[] = []) {
  const inventory: MockInventoryRow[] = JSON.parse(JSON.stringify(initialInventory))
  const variants: Array<{ id: string }> = inventory.map((i) => ({ id: i.variant_id }))

  const db = {
    _inventory: inventory,
    _variants: variants,

    from(table: string) {
      if (table === 'product_variants') {
        return {
          select: () => ({
            eq: (_col: string, val: string) => ({
              maybeSingle: async () => {
                const found = variants.find((v) => v.id === val)
                return { data: found ?? null, error: null }
              },
            }),
          }),
        }
      }

      if (table === 'variant_inventory') {
        return {
          select: (_cols?: string) => ({
            eq: (_col: string, val: string) => ({
              maybeSingle: async () => {
                const found = inventory.find((i) => i.variant_id === val)
                return { data: found ?? null, error: null }
              },
            }),
            in: (_col: string, vals: string[]) => {
              const matches = inventory.filter((i) => vals.includes(i.variant_id))
              return { data: matches, error: null }
            },
          }),

          upsert: (record: { variant_id: string; quantity: number }, _opts?: unknown) => ({
            select: () => ({
              single: async () => {
                let row = inventory.find((i) => i.variant_id === record.variant_id)
                if (row) {
                  row.quantity = record.quantity
                  row.updated_at = new Date().toISOString()
                } else {
                  row = {
                    id: `inv-${Date.now()}`,
                    variant_id: record.variant_id,
                    quantity: record.quantity,
                    created_at: new Date().toISOString(),
                    updated_at: new Date().toISOString(),
                  }
                  inventory.push(row)
                }
                return { data: row, error: null }
              },
            }),
          }),

          update: (record: { quantity: number }) => ({
            eq: (_col: string, val: string) => ({
              select: () => ({
                single: async () => {
                  const row = inventory.find((i) => i.variant_id === val)
                  if (!row) return { data: null, error: new Error('Not found') }
                  row.quantity = record.quantity
                  row.updated_at = new Date().toISOString()
                  return { data: row, error: null }
                },
              }),
            }),
          }),

          insert: (record: { variant_id: string; quantity: number }) => ({
            select: () => ({
              single: async () => {
                const row = {
                  id: `inv-${Date.now()}`,
                  variant_id: record.variant_id,
                  quantity: record.quantity,
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                }
                inventory.push(row)
                return { data: row, error: null }
              },
            }),
          }),
        }
      }

      throw new Error(`Unexpected mock table: ${table}`)
    },

    rpc(fn: string, params: Record<string, unknown>) {
      if (fn === 'set_variant_inventory') {
        const variantId = params.p_variant_id as string
        const qty = params.p_quantity as number
        if (!variants.some((v) => v.id === variantId)) {
          return Promise.resolve({
            data: null,
            error: { code: 'P0002', message: `Variant ${variantId} not found` },
          })
        }
        if (qty < 0) {
          return Promise.resolve({
            data: null,
            error: { code: '23514', message: 'check_violation: quantity >= 0' },
          })
        }
        let row = inventory.find((i) => i.variant_id === variantId)
        if (row) {
          row.quantity = qty
          row.updated_at = new Date().toISOString()
        } else {
          row = {
            id: `inv-rpc-${Date.now()}`,
            variant_id: variantId,
            quantity: qty,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }
          inventory.push(row)
        }
        return Promise.resolve({ data: row, error: null })
      }

      if (fn === 'deduct_variant_inventory') {
        const variantId = params.p_variant_id as string
        const qty = params.p_quantity as number
        const row = inventory.find((i) => i.variant_id === variantId)
        if (!row) {
          return Promise.resolve({
            data: null,
            error: { code: 'P0002', message: `Variant ${variantId} not found in inventory` },
          })
        }
        if (row.quantity < qty) {
          return Promise.resolve({
            data: null,
            error: {
              code: '23514',
              message: `Insufficient stock for variant ${variantId}: requested ${qty}, available ${row.quantity}`,
            },
          })
        }
        row.quantity -= qty
        row.updated_at = new Date().toISOString()
        return Promise.resolve({ data: row, error: null })
      }

      if (fn === 'restore_variant_inventory') {
        const variantId = params.p_variant_id as string
        const qty = params.p_quantity as number
        if (!variants.some((v) => v.id === variantId)) {
          return Promise.resolve({
            data: null,
            error: { code: 'P0002', message: `Variant ${variantId} not found` },
          })
        }
        let row = inventory.find((i) => i.variant_id === variantId)
        if (!row) {
          row = {
            id: `inv-rpc-${Date.now()}`,
            variant_id: variantId,
            quantity: qty,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }
          inventory.push(row)
        } else {
          row.quantity += qty
          row.updated_at = new Date().toISOString()
        }
        return Promise.resolve({ data: row, error: null })
      }

      if (fn === 'deduct_variants_inventory') {
        const items = params.p_items as Array<{ variant_id: string; quantity: number }>
        for (const it of items) {
          const row = inventory.find((i) => i.variant_id === it.variant_id)
          if (!row || row.quantity < it.quantity) {
            return Promise.resolve({
              data: null,
              error: {
                code: '23514',
                message: `Insufficient stock for variant ${it.variant_id}`,
              },
            })
          }
        }
        // All available: perform deduction
        const updatedRows: MockInventoryRow[] = []
        for (const it of items) {
          const row = inventory.find((i) => i.variant_id === it.variant_id)!
          row.quantity -= it.quantity
          row.updated_at = new Date().toISOString()
          updatedRows.push({ ...row })
        }
        return Promise.resolve({ data: updatedRows, error: null })
      }

      if (fn === 'restore_variants_inventory') {
        const items = params.p_items as Array<{ variant_id: string; quantity: number }>
        const updatedRows: MockInventoryRow[] = []
        for (const it of items) {
          let row = inventory.find((i) => i.variant_id === it.variant_id)
          if (!row) {
            row = {
              id: `inv-rpc-${Date.now()}`,
              variant_id: it.variant_id,
              quantity: it.quantity,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            }
            inventory.push(row)
          } else {
            row.quantity += it.quantity
            row.updated_at = new Date().toISOString()
          }
          updatedRows.push({ ...row })
        }
        return Promise.resolve({ data: updatedRows, error: null })
      }

      return Promise.reject(new Error(`Unknown RPC: ${fn}`))
    },
  }

  return db
}

test('variant inventory service: input validation', async (t) => {
  const deps: InventoryDeps = { db: createMockInventoryDb() }
  const validId = '11111111-1111-1111-1111-111111111111'

  await t.test('rejects malformed variant IDs', async () => {
    await assert.rejects(
      () => getVariantInventory('invalid-uuid', deps),
      /valid variant ID.*required/i
    )
    await assert.rejects(
      () => setVariantInventory('not-a-uuid', 5, deps),
      /valid variant ID.*required/i
    )
    await assert.rejects(
      () => deductVariantInventory('not-a-uuid', 1, deps),
      /valid variant ID.*required/i
    )
    await assert.rejects(
      () => restoreVariantInventory('not-a-uuid', 1, undefined, deps),
      /valid variant ID.*required/i
    )
  })

  await t.test('rejects negative stock in setVariantInventory', async () => {
    await assert.rejects(
      () => setVariantInventory(validId, -1, deps),
      /non-negative integer/i
    )
  })

  await t.test('rejects non-integer stock in setVariantInventory', async () => {
    await assert.rejects(
      () => setVariantInventory(validId, 3.5, deps),
      /non-negative integer/i
    )
  })

  await t.test('rejects zero or negative deduction quantities', async () => {
    await assert.rejects(
      () => deductVariantInventory(validId, 0, deps),
      /positive integer/i
    )
    await assert.rejects(
      () => deductVariantInventory(validId, -5, deps),
      /positive integer/i
    )
  })

  await t.test('rejects zero or negative restoration quantities', async () => {
    await assert.rejects(
      () => restoreVariantInventory(validId, 0, undefined, deps),
      /positive integer/i
    )
    await assert.rejects(
      () => restoreVariantInventory(validId, -3, undefined, deps),
      /positive integer/i
    )
  })
})

test('variant inventory service: retrieve and set stock', async (t) => {
  const v1 = '11111111-1111-1111-1111-111111111111'
  const v2 = '22222222-2222-2222-2222-222222222222'
  const initial = [
    {
      id: 'inv-1',
      variant_id: v1,
      quantity: 10,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  ]
  const db = createMockInventoryDb(initial)
  const deps: InventoryDeps = { db }

  await t.test('retrieves existing variant inventory', async () => {
    const inv = await getVariantInventory(v1, deps)
    assert.ok(inv)
    assert.equal(inv.variantId, v1)
    assert.equal(inv.quantity, 10)
  })

  await t.test('returns null for non-existent variant inventory', async () => {
    const inv = await getVariantInventory(v2, deps)
    assert.equal(inv, null)
  })

  await t.test('updates stock quantity via setVariantInventory', async () => {
    const updated = await setVariantInventory(v1, 25, deps)
    assert.equal(updated.quantity, 25)
    assert.equal(updated.variantId, v1)

    const check = await getVariantInventory(v1, deps)
    assert.equal(check?.quantity, 25)
  })
})

test('variant inventory service: atomic deduction and oversell prevention', async (t) => {
  const v1 = '11111111-1111-1111-1111-111111111111'
  const initial = [
    {
      id: 'inv-1',
      variant_id: v1,
      quantity: 5,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  ]
  const db = createMockInventoryDb(initial)
  const deps: InventoryDeps = { db }

  await t.test('successfully deducts available stock', async () => {
    const res = await deductVariantInventory(v1, 2, deps)
    assert.equal(res.quantity, 3)

    const check = await getVariantInventory(v1, deps)
    assert.equal(check?.quantity, 3)
  })

  await t.test('rejects deduction when requested quantity exceeds available stock (oversell prevention)', async () => {
    // Current stock is 3; attempt to deduct 4
    await assert.rejects(
      async () => deductVariantInventory(v1, 4, deps),
      (err: unknown) => {
        assert.ok(err instanceof HttpError)
        assert.equal(err.status, 409)
        assert.match(err.message, /insufficient stock/i)
        return true
      }
    )

    // Verify stock was not changed
    const check = await getVariantInventory(v1, deps)
    assert.equal(check?.quantity, 3)
  })

  await t.test('allows deducting exactly remaining stock to reach zero', async () => {
    const res = await deductVariantInventory(v1, 3, deps)
    assert.equal(res.quantity, 0)

    const check = await getVariantInventory(v1, deps)
    assert.equal(check?.quantity, 0)
  })

  await t.test('rejects deduction from zero stock', async () => {
    await assert.rejects(
      async () => deductVariantInventory(v1, 1, deps),
      (err: unknown) => {
        assert.ok(err instanceof HttpError)
        assert.equal(err.status, 409)
        return true
      }
    )
  })
})

test('variant inventory service: atomic restoration and idempotency', async (t) => {
  const v1 = '11111111-1111-1111-1111-111111111111'
  const initial = [
    {
      id: 'inv-1',
      variant_id: v1,
      quantity: 2,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  ]
  const db = createMockInventoryDb(initial)
  const idempotencyStore = new Set<string>()
  const deps: InventoryDeps = { db, idempotencyStore }

  await t.test('restores stock quantity atomically', async () => {
    const res = await restoreVariantInventory(v1, 3, undefined, deps)
    assert.equal(res.quantity, 5)

    const check = await getVariantInventory(v1, deps)
    assert.equal(check?.quantity, 5)
  })

  await t.test('idempotent restoration: repeated calls with same key do not duplicate stock', async () => {
    const idempotencyKey = 'order-cancel-12345'

    // First restoration: 5 + 2 = 7
    const firstRes = await restoreVariantInventory(
      v1,
      2,
      { idempotencyKey },
      deps
    )
    assert.equal(firstRes.quantity, 7)

    // Second repeated restoration with same idempotencyKey: should NOT increment again!
    const secondRes = await restoreVariantInventory(
      v1,
      2,
      { idempotencyKey },
      deps
    )
    assert.equal(secondRes.quantity, 7, 'Stock must not be duplicated on repeated restoration')

    // Third retry: still 7
    const thirdRes = await restoreVariantInventory(
      v1,
      2,
      { idempotencyKey },
      deps
    )
    assert.equal(thirdRes.quantity, 7, 'Stock must remain 7')
  })
})

test('variant inventory service: batch deduction and atomic rollback', async (t) => {
  const v1 = '11111111-1111-1111-1111-111111111111'
  const v2 = '22222222-2222-2222-2222-222222222222'
  const initial = [
    {
      id: 'inv-1',
      variant_id: v1,
      quantity: 5,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    {
      id: 'inv-2',
      variant_id: v2,
      quantity: 1,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  ]
  const db = createMockInventoryDb(initial)
  const deps: InventoryDeps = { db }

  await t.test('fails entire batch if any item has insufficient stock', async () => {
    await assert.rejects(
      async () =>
        deductVariantsInventory(
          [
            { variantId: v1, quantity: 2 }, // available
            { variantId: v2, quantity: 3 }, // requested 3, available 1 -> FAIL!
          ],
          deps
        ),
      (err: unknown) => {
        assert.ok(err instanceof HttpError)
        assert.equal(err.status, 409)
        return true
      }
    )

    // Neither variant should have been deducted
    const check1 = await getVariantInventory(v1, deps)
    const check2 = await getVariantInventory(v2, deps)
    assert.equal(check1?.quantity, 5)
    assert.equal(check2?.quantity, 1)
  })

  await t.test('succeeds when all items have sufficient stock', async () => {
    const res = await deductVariantsInventory(
      [
        { variantId: v1, quantity: 2 },
        { variantId: v2, quantity: 1 },
      ],
      deps
    )
    assert.equal(res.length, 2)

    const check1 = await getVariantInventory(v1, deps)
    const check2 = await getVariantInventory(v2, deps)
    assert.equal(check1?.quantity, 3)
    assert.equal(check2?.quantity, 0)
  })
})

test('variant inventory service: stock availability validation', async (t) => {
  const v1 = '11111111-1111-1111-1111-111111111111'
  const v2 = '22222222-2222-2222-2222-222222222222'
  const initial = [
    {
      id: 'inv-1',
      variant_id: v1,
      quantity: 10,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    {
      id: 'inv-2',
      variant_id: v2,
      quantity: 2,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  ]
  const db = createMockInventoryDb(initial)
  const deps: InventoryDeps = { db }

  const check1 = await validateStockAvailability(
    [
      { variantId: v1, quantity: 5 },
      { variantId: v2, quantity: 2 },
    ],
    deps
  )
  assert.equal(check1.available, true)
  assert.equal(check1.unavailable.length, 0)

  const check2 = await validateStockAvailability(
    [
      { variantId: v1, quantity: 5 },
      { variantId: v2, quantity: 5 }, // exceeds 2
    ],
    deps
  )
  assert.equal(check2.available, false)
  assert.equal(check2.unavailable.length, 1)
  assert.equal(check2.unavailable[0].variantId, v2)
  assert.equal(check2.unavailable[0].requested, 5)
  assert.equal(check2.unavailable[0].available, 2)
})

test('variant inventory service: concurrent deduction simulation', async () => {
  // Simulate 10 concurrent deduction requests each requesting 1 unit from 3 units total
  const v1 = '11111111-1111-1111-1111-111111111111'
  let currentStock = 3
  const lock = { busy: false }

  const db = {
    rpc: async (fn: string, params: Record<string, unknown>) => {
      if (fn === 'deduct_variant_inventory') {
        const qty = params.p_quantity as number
        // Simulate atomic DB row-level lock
        while (lock.busy) {
          await new Promise((r) => setTimeout(r, 1))
        }
        lock.busy = true
        try {
          if (currentStock < qty) {
            return {
              data: null,
              error: {
                code: '23514',
                message: `Insufficient stock for variant ${v1}: requested ${qty}, available ${currentStock}`,
              },
            }
          }
          currentStock -= qty
          return {
            data: {
              id: 'inv-1',
              variant_id: v1,
              quantity: currentStock,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
            error: null,
          }
        } finally {
          lock.busy = false
        }
      }
      return { data: null, error: new Error('Unknown RPC') }
    },
  }

  const deps: InventoryDeps = { db }

  // Fire 10 concurrent deduction requests
  const promises = Array.from({ length: 10 }).map(() =>
    deductVariantInventory(v1, 1, deps)
      .then(() => ({ success: true }))
      .catch((err) => ({ success: false, error: err }))
  )

  const results = await Promise.all(promises)
  const successes = results.filter((r) => r.success).length
  const failures = results.filter((r) => !r.success).length

  assert.equal(successes, 3, 'Exactly 3 deductions must succeed')
  assert.equal(failures, 7, 'Remaining 7 requests must fail with insufficient stock')
  assert.equal(currentStock, 0, 'Final stock must be exactly 0 (no overselling)')
})
