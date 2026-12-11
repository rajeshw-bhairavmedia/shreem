import test from 'node:test'
import assert from 'node:assert/strict'
import {
  handleGetInventory,
  handleUpdateInventory,
  handleInventoryAction,
  type AdminInventoryHandlerDeps,
} from '../legacy-api/admin-inventory.js'
import { HttpError } from '../legacy-api/_lib/http.js'

function makeRequest(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Request {
  return new Request(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  })
}

function createMockAdminDb() {
  const v1 = '11111111-1111-1111-1111-111111111111'
  const v2 = '22222222-2222-2222-2222-222222222222'
  const p1 = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'

  const variants = [
    { id: v1, product_id: p1 },
    { id: v2, product_id: p1 },
  ]

  const inventory = [
    {
      id: 'inv-1',
      variant_id: v1,
      quantity: 15,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    {
      id: 'inv-2',
      variant_id: v2,
      quantity: 5,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  ]

  const db = {
    from(table: string) {
      if (table === 'product_variants') {
        return {
          select: (_cols?: string) => ({
            eq: (_col: string, val: string) => ({
              data: variants.filter((v) => v.product_id === val),
              error: null,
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
        }
      }

      throw new Error(`Unexpected table: ${table}`)
    },

    rpc(fn: string, params: Record<string, unknown>) {
      if (fn === 'set_variant_inventory') {
        const variantId = params.p_variant_id as string
        const qty = params.p_quantity as number
        const row = inventory.find((i) => i.variant_id === variantId)
        if (!row) {
          return Promise.resolve({
            data: null,
            error: { code: 'P0002', message: `Variant ${variantId} not found` },
          })
        }
        row.quantity = qty
        row.updated_at = new Date().toISOString()
        return Promise.resolve({ data: row, error: null })
      }

      if (fn === 'deduct_variant_inventory') {
        const variantId = params.p_variant_id as string
        const qty = params.p_quantity as number
        const row = inventory.find((i) => i.variant_id === variantId)
        if (!row || row.quantity < qty) {
          return Promise.resolve({
            data: null,
            error: {
              code: '23514',
              message: `Insufficient stock for variant ${variantId}`,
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
        let row = inventory.find((i) => i.variant_id === variantId)
        if (!row) {
          row = {
            id: `inv-${Date.now()}`,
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

      return Promise.reject(new Error(`Unknown RPC: ${fn}`))
    },
  }

  return { db, v1, v2, p1 }
}

test('admin inventory API: authentication', async (t) => {
  await t.test('enforces admin authentication on GET', async () => {
    let authCalled = false
    const deps: AdminInventoryHandlerDeps = {
      authenticateAdmin: async () => {
        authCalled = true
        return 'admin-id'
      },
      db: createMockAdminDb().db,
    }

    const req = makeRequest('GET', 'http://localhost/api/admin-inventory?variantId=11111111-1111-1111-1111-111111111111')
    await handleGetInventory(req, deps)
    assert.equal(authCalled, true)
  })

  await t.test('rejects unauthenticated requests (401)', async () => {
    const deps: AdminInventoryHandlerDeps = {
      authenticateAdmin: async () => {
        throw new HttpError(401, 'Please sign in again.')
      },
    }

    const req = makeRequest('GET', 'http://localhost/api/admin-inventory?variantId=11111111-1111-1111-1111-111111111111')
    await assert.rejects(
      () => handleGetInventory(req, deps),
      (err: unknown) => {
        assert.ok(err instanceof HttpError)
        assert.equal(err.status, 401)
        return true
      }
    )
  })
})

test('admin inventory API: GET operations', async (t) => {
  const { db, v1, v2, p1 } = createMockAdminDb()
  const deps: AdminInventoryHandlerDeps = {
    authenticateAdmin: async () => 'admin-id',
    db,
  }

  await t.test('retrieves single variant inventory', async () => {
    const req = makeRequest('GET', `http://localhost/api/admin-inventory?variantId=${v1}`)
    const res = await handleGetInventory(req, deps)
    assert.equal(res.status, 200)

    const body = await res.json()
    assert.equal(body.inventory.variantId, v1)
    assert.equal(body.inventory.quantity, 15)
  })

  await t.test('returns 404 for missing variant inventory', async () => {
    const missingId = '99999999-9999-9999-9999-999999999999'
    const req = makeRequest('GET', `http://localhost/api/admin-inventory?variantId=${missingId}`)
    await assert.rejects(
      () => handleGetInventory(req, deps),
      (err: unknown) => {
        assert.ok(err instanceof HttpError)
        assert.equal(err.status, 404)
        return true
      }
    )
  })

  await t.test('retrieves all inventories for a product', async () => {
    const req = makeRequest('GET', `http://localhost/api/admin-inventory?productId=${p1}`)
    const res = await handleGetInventory(req, deps)
    assert.equal(res.status, 200)

    const body = await res.json()
    assert.equal(body.inventories.length, 2)
  })

  await t.test('retrieves multiple inventories by variantIds list', async () => {
    const req = makeRequest('GET', `http://localhost/api/admin-inventory?variantIds=${v1},${v2}`)
    const res = await handleGetInventory(req, deps)
    assert.equal(res.status, 200)

    const body = await res.json()
    assert.equal(body.inventories.length, 2)
  })

  await t.test('returns 400 when missing query parameters', async () => {
    const req = makeRequest('GET', 'http://localhost/api/admin-inventory')
    await assert.rejects(
      () => handleGetInventory(req, deps),
      (err: unknown) => {
        assert.ok(err instanceof HttpError)
        assert.equal(err.status, 400)
        return true
      }
    )
  })
})

test('admin inventory API: PATCH / PUT stock updates', async (t) => {
  const { db, v1 } = createMockAdminDb()
  const deps: AdminInventoryHandlerDeps = {
    authenticateAdmin: async () => 'admin-id',
    db,
  }

  await t.test('successfully updates stock quantity', async () => {
    const req = makeRequest('PATCH', 'http://localhost/api/admin-inventory', {
      variantId: v1,
      quantity: 42,
    })
    const res = await handleUpdateInventory(req, deps)
    assert.equal(res.status, 200)

    const body = await res.json()
    assert.equal(body.inventory.quantity, 42)
  })

  await t.test('rejects negative stock update with 400', async () => {
    const req = makeRequest('PATCH', 'http://localhost/api/admin-inventory', {
      variantId: v1,
      quantity: -5,
    })
    await assert.rejects(
      () => handleUpdateInventory(req, deps),
      (err: unknown) => {
        assert.ok(err instanceof HttpError)
        assert.equal(err.status, 400)
        return true
      }
    )
  })

  await t.test('rejects non-integer stock with 400', async () => {
    const req = makeRequest('PATCH', 'http://localhost/api/admin-inventory', {
      variantId: v1,
      quantity: 12.5,
    })
    await assert.rejects(
      () => handleUpdateInventory(req, deps),
      (err: unknown) => {
        assert.ok(err instanceof HttpError)
        assert.equal(err.status, 400)
        return true
      }
    )
  })
})

test('admin inventory API: POST actions (deduct, restore, validate)', async (t) => {
  const { db, v1, v2 } = createMockAdminDb()
  const idempotencyStore = new Set<string>()
  const deps: AdminInventoryHandlerDeps = {
    authenticateAdmin: async () => 'admin-id',
    db,
    idempotencyStore,
  }

  await t.test('action "deduct": successfully deducts stock', async () => {
    const req = makeRequest('POST', 'http://localhost/api/admin-inventory', {
      action: 'deduct',
      variantId: v1,
      quantity: 5,
    })
    const res = await handleInventoryAction(req, deps)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.inventory.quantity, 10)
  })

  await t.test('action "deduct": rejects when stock insufficient with 409', async () => {
    const req = makeRequest('POST', 'http://localhost/api/admin-inventory', {
      action: 'deduct',
      variantId: v1,
      quantity: 50, // exceeds 10
    })
    await assert.rejects(
      () => handleInventoryAction(req, deps),
      (err: unknown) => {
        assert.ok(err instanceof HttpError)
        assert.equal(err.status, 409)
        return true
      }
    )
  })

  await t.test('action "restore": idempotent restoration', async () => {
    const idempotencyKey = 'refund-tx-999'

    // First restoration: 10 + 3 = 13
    const req1 = makeRequest('POST', 'http://localhost/api/admin-inventory', {
      action: 'restore',
      variantId: v1,
      quantity: 3,
      idempotencyKey,
    })
    const res1 = await handleInventoryAction(req1, deps)
    assert.equal(res1.status, 200)
    const body1 = await res1.json()
    assert.equal(body1.inventory.quantity, 13)

    // Repeat restoration with same idempotencyKey: should remain 13!
    const req2 = makeRequest('POST', 'http://localhost/api/admin-inventory', {
      action: 'restore',
      variantId: v1,
      quantity: 3,
      idempotencyKey,
    })
    const res2 = await handleInventoryAction(req2, deps)
    assert.equal(res2.status, 200)
    const body2 = await res2.json()
    assert.equal(body2.inventory.quantity, 13, 'Stock must not be duplicated on repeated restoration')
  })

  await t.test('action "validate": validates stock availability', async () => {
    const req = makeRequest('POST', 'http://localhost/api/admin-inventory', {
      action: 'validate',
      items: [
        { variantId: v1, quantity: 5 },
        { variantId: v2, quantity: 2 },
      ],
    })
    const res = await handleInventoryAction(req, deps)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.available, true)
    assert.equal(body.unavailable.length, 0)
  })

  await t.test('action unknown: returns 400', async () => {
    const req = makeRequest('POST', 'http://localhost/api/admin-inventory', {
      action: 'invalid_action',
    })
    await assert.rejects(
      () => handleInventoryAction(req, deps),
      (err: unknown) => {
        assert.ok(err instanceof HttpError)
        assert.equal(err.status, 400)
        return true
      }
    )
  })
})
