import test from 'node:test'
import assert from 'node:assert/strict'
import {
  handleCreateVariant,
  handleGetVariants,
  handleUpdateVariant,
  handleDeleteVariant,
  type CreateVariantDeps,
} from '../legacy-api/admin-variants.ts'
import { HttpError } from '../legacy-api/_lib/http.ts'
import { toVariant, type VariantRow } from '../src/lib/supabase.ts'

function makeRequest(
  method: string,
  url = 'http://localhost/api/admin-variants',
  body?: unknown,
  token = 'admin-token'
): Request {
  const init: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }
  return new Request(url, init)
}

interface MockRelationalOptions {
  product?: Record<string, unknown> | null
  colors?: Array<Record<string, unknown>>
  sizes?: Array<Record<string, unknown>>
  variants?: Array<Record<string, unknown>>
  inventory?: Array<Record<string, unknown>>
  orderItems?: Array<Record<string, unknown>>
  insertError?: { code?: string; message?: string; details?: string } | null
}

function createMockRelationalDb(options: MockRelationalOptions = {}) {
  const colors = options.colors ?? [
    {
      id: '11111111-1111-1111-1111-111111111111',
      code: 'NBL',
      name: 'Navy Blue',
      hex_code: '#000080',
      is_active: true,
    },
    {
      id: '11111111-1111-1111-1111-111111111112',
      code: 'INA',
      name: 'Inactive Color',
      hex_code: '#123456',
      is_active: false,
    },
  ]

  const sizes = options.sizes ?? [
    {
      id: '22222222-2222-2222-2222-222222222221',
      code: 'M',
      name: 'Medium',
      is_active: true,
    },
    {
      id: '22222222-2222-2222-2222-222222222222',
      code: 'INS',
      name: 'Inactive Size',
      is_active: false,
    },
  ]

  const product = options.product !== undefined
    ? options.product
    : {
        id: '00000000-0000-0000-0000-000000000001',
        product_code: 'PRD00001',
        slug: 'silk-kurti',
        name: 'Silk Kurti',
        is_active: true,
      }

  const variants = options.variants ? [...options.variants] : []
  const inventory = options.inventory ? [...options.inventory] : []
  const orderItems = options.orderItems ? [...options.orderItems] : []
  const insertAttempts: Array<Record<string, unknown>> = []

  const db = {
    insertAttempts,
    from: (table: string) => {
      if (table === 'products') {
        return {
          select: () => ({
            eq: (_col: string, val: unknown) => ({
              maybeSingle: async () => {
                if (product && product.id === val) {
                  return { data: product, error: null }
                }
                return { data: null, error: null }
              },
            }),
          }),
        }
      }

      if (table === 'colors') {
        const queryState: { eqVal?: unknown; orVal?: unknown } = {}
        const builder = {
          select: () => builder,
          eq: (_col: string, val: unknown) => {
            queryState.eqVal = val
            return builder
          },
          or: (val: unknown) => {
            queryState.orVal = val
            return builder
          },
          maybeSingle: async () => {
            if (queryState.eqVal) {
              const found = colors.find((c) => c.id === queryState.eqVal)
              return { data: found ?? null, error: null }
            }
            if (typeof queryState.orVal === 'string') {
              const term = queryState.orVal.split(',')[0].replace('code.ilike.', '').toLowerCase()
              const found = colors.find(
                (c) => (c.code as string).toLowerCase() === term || (c.name as string).toLowerCase() === term
              )
              return { data: found ?? null, error: null }
            }
            return { data: null, error: null }
          },
        }
        return builder
      }

      if (table === 'sizes') {
        const queryState: { eqVal?: unknown; orVal?: unknown } = {}
        const builder = {
          select: () => builder,
          eq: (_col: string, val: unknown) => {
            queryState.eqVal = val
            return builder
          },
          or: (val: unknown) => {
            queryState.orVal = val
            return builder
          },
          maybeSingle: async () => {
            if (queryState.eqVal) {
              const found = sizes.find((s) => s.id === queryState.eqVal)
              return { data: found ?? null, error: null }
            }
            if (typeof queryState.orVal === 'string') {
              const term = queryState.orVal.split(',')[0].replace('code.ilike.', '').toLowerCase()
              const found = sizes.find(
                (s) => (s.code as string).toLowerCase() === term || (s.name as string).toLowerCase() === term
              )
              return { data: found ?? null, error: null }
            }
            return { data: null, error: null }
          },
        }
        return builder
      }

      if (table === 'product_variants') {
        const queryState: {
          filters: Record<string, unknown>
          updatePayload?: Record<string, unknown>
        } = { filters: {} }

        const builder = {
          select: () => builder,
          eq: (col: string, val: unknown) => {
            queryState.filters[col] = val
            return builder
          },
          is: (col: string, val: unknown) => {
            queryState.filters[col] = val
            return builder
          },
          ilike: (col: string, val: unknown) => {
            queryState.filters[col] = val
            return builder
          },
          order: () => builder,
          maybeSingle: async () => {
            const found = variants.find((v) => {
              return Object.entries(queryState.filters).every(([k, val]) => v[k] === val)
            })
            return { data: found ?? null, error: null }
          },
          single: async () => {
            const found = variants.find((v) => {
              return Object.entries(queryState.filters).every(([k, val]) => v[k] === val)
            })
            if (!found) return { data: null, error: new Error('Not found') }
            return { data: found, error: null }
          },
          insert: (record: Record<string, unknown>) => {
            insertAttempts.push(record)
            return {
              select: () => ({
                single: async () => {
                  if (options.insertError) {
                    return { data: null, error: options.insertError }
                  }
                  const created = {
                    id: '33333333-3333-3333-3333-333333333331',
                    created_at: new Date().toISOString(),
                    updated_at: new Date().toISOString(),
                    ...record,
                  }
                  variants.push(created)
                  return { data: created, error: null }
                },
              }),
            }
          },
          update: (payload: Record<string, unknown>) => {
            queryState.updatePayload = payload
            return builder
          },
          delete: () => ({
            eq: (_col: string, val: unknown) => {
              const idx = variants.findIndex((v) => v.id === val)
              if (idx >= 0) variants.splice(idx, 1)
              return { error: null }
            },
          }),
        }
        return builder
      }

      if (table === 'order_items') {
        return {
          select: () => ({
            eq: (_col: string, val: unknown) => ({
              count: orderItems.filter((oi) => oi.variant_id === val).length,
            }),
          }),
        }
      }

      if (table === 'variant_inventory') {
        return {
          select: () => ({
            eq: (_col: string, val: unknown) => ({
              maybeSingle: async () => {
                const found = inventory.find((inv) => inv.variant_id === val)
                return { data: found ?? null, error: null }
              },
            }),
          }),
        }
      }

      throw new Error(`Unexpected mock table: ${table}`)
    },
  }

  return db
}

test('relational-variants: authentication', async (t) => {
  await t.test('enforces admin authentication', async () => {
    let authCalled = false
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => {
        authCalled = true
        return 'admin-id'
      },
      // @ts-expect-error mock db
      db: createMockRelationalDb(),
    }
    const req = makeRequest('POST', 'http://localhost/api/admin-variants', {
      productId: '00000000-0000-0000-0000-000000000001',
      colorId: '11111111-1111-1111-1111-111111111111',
      sizeId: '22222222-2222-2222-2222-222222222221',
    })
    await handleCreateVariant(req, deps)
    assert.strictEqual(authCalled, true)
  })

  await t.test('rejects non-admin requests with 403', async () => {
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => {
        throw new HttpError(403, 'Forbidden. Administrator privileges required.')
      },
    }
    const req = makeRequest('POST', 'http://localhost/api/admin-variants', {})
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) => err instanceof HttpError && err.status === 403
    )
  })
})

test('relational-variants: creation and master-record validation', async (t) => {
  const deps: CreateVariantDeps = {
    authenticateAdmin: async () => 'admin-id',
    // @ts-expect-error mock db
    db: createMockRelationalDb(),
  }

  await t.test('rejects client-provided SKU (TD-07 7.2)', async () => {
    const req = makeRequest('POST', 'http://localhost/api/admin-variants', {
      productId: '00000000-0000-0000-0000-000000000001',
      colorId: '11111111-1111-1111-1111-111111111111',
      sizeId: '22222222-2222-2222-2222-222222222221',
      sku: 'CUSTOM-SKU-123',
    })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 400 &&
        err.message.includes('Client-provided SKUs are not accepted')
    )
  })

  await t.test('rejects initial inventory quantity on creation (TD-09 9.2)', async () => {
    const req = makeRequest('POST', 'http://localhost/api/admin-variants', {
      productId: '00000000-0000-0000-0000-000000000001',
      colorId: '11111111-1111-1111-1111-111111111111',
      sizeId: '22222222-2222-2222-2222-222222222221',
      quantity: 50,
    })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 400 &&
        err.message.includes('Initial inventory cannot be set')
    )
  })

  await t.test('rejects inactive color with descriptive error (TD-07 7.4)', async () => {
    const req = makeRequest('POST', 'http://localhost/api/admin-variants', {
      productId: '00000000-0000-0000-0000-000000000001',
      colorId: '11111111-1111-1111-1111-111111111112', // Inactive color (INA)
      sizeId: '22222222-2222-2222-2222-222222222221',
    })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 400 &&
        err.message.includes('Cannot assign inactive color')
    )
  })

  await t.test('rejects inactive size with descriptive error (TD-07 7.4)', async () => {
    const req = makeRequest('POST', 'http://localhost/api/admin-variants', {
      productId: '00000000-0000-0000-0000-000000000001',
      colorId: '11111111-1111-1111-1111-111111111111',
      sizeId: '22222222-2222-2222-2222-222222222222', // Inactive size (INS)
    })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 400 &&
        err.message.includes('Cannot assign inactive size')
    )
  })

  await t.test('creates variant with canonical SKU PRD00001-NBL-M', async () => {
    const req = makeRequest('POST', 'http://localhost/api/admin-variants', {
      productId: '00000000-0000-0000-0000-000000000001',
      colorId: '11111111-1111-1111-1111-111111111111',
      sizeId: '22222222-2222-2222-2222-222222222221',
    })
    const res = await handleCreateVariant(req, deps)
    assert.strictEqual(res.status, 201)
    const json = (await res.json()) as { variant: { sku: string; color_id: string; size_id: string } }
    assert.strictEqual(json.variant.sku, 'PRD00001-NBL-M')
    assert.strictEqual(json.variant.color_id, '11111111-1111-1111-1111-111111111111')
    assert.strictEqual(json.variant.size_id, '22222222-2222-2222-2222-222222222221')
  })

  await t.test('rejects duplicate combination with 409 Conflict (TD-06 6.3)', async () => {
    const mockDb = createMockRelationalDb({
      variants: [
        {
          id: 'existing-id',
          product_id: '00000000-0000-0000-0000-000000000001',
          color_id: '11111111-1111-1111-1111-111111111111',
          size_id: '22222222-2222-2222-2222-222222222221',
          sku: 'PRD00001-NBL-M',
        },
      ],
    })
    const localDeps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: mockDb,
    }
    const req = makeRequest('POST', 'http://localhost/api/admin-variants', {
      productId: '00000000-0000-0000-0000-000000000001',
      colorId: '11111111-1111-1111-1111-111111111111',
      sizeId: '22222222-2222-2222-2222-222222222221',
    })
    await assert.rejects(
      () => handleCreateVariant(req, localDeps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 409 &&
        err.message.includes('combination already exists')
    )
  })

  await t.test('rejects duplicate SKU collision on database insert (TD-07 7.7)', async () => {
    const mockDb = createMockRelationalDb({
      insertError: {
        code: '23505',
        message: 'duplicate key value violates unique constraint "product_variants_sku_key"',
      },
    })
    const localDeps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: mockDb,
    }
    const req = makeRequest('POST', 'http://localhost/api/admin-variants', {
      productId: '00000000-0000-0000-0000-000000000001',
      colorId: '11111111-1111-1111-1111-111111111111',
      sizeId: '22222222-2222-2222-2222-222222222221',
    })
    await assert.rejects(
      () => handleCreateVariant(req, localDeps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 409 &&
        err.message.includes('SKU already exists')
    )
  })
})

test('relational-variants: PATCH identity immutability and metadata updates', async (t) => {
  const mockDb = createMockRelationalDb({
    variants: [
      {
        id: '33333333-3333-3333-3333-333333333331',
        product_id: '00000000-0000-0000-0000-000000000001',
        color_id: '11111111-1111-1111-1111-111111111111',
        size_id: '22222222-2222-2222-2222-222222222221',
        sku: 'PRD00001-NBL-M',
        is_active: true,
        sort_order: 0,
      },
    ],
  })
  const deps: CreateVariantDeps = {
    authenticateAdmin: async () => 'admin-id',
    // @ts-expect-error mock db
    db: mockDb,
  }

  await t.test('strictly rejects changing SKU or relational identity (TD-06 6.5 & TD-17 17.3)', async () => {
    const req = makeRequest('PATCH', 'http://localhost/api/admin-variants', {
      id: '33333333-3333-3333-3333-333333333331',
      sku: 'PRD00001-NEW-SKU',
    })
    await assert.rejects(
      () => handleUpdateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 400 &&
        err.message.includes('Variant identity')
    )

    const reqColor = makeRequest('PATCH', 'http://localhost/api/admin-variants', {
      id: '33333333-3333-3333-3333-333333333331',
      colorId: '99999999-9999-9999-9999-999999999999',
    })
    await assert.rejects(
      () => handleUpdateVariant(reqColor, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 400 &&
        err.message.includes('Variant identity')
    )
  })
})

test('relational-variants: DELETE referential protection', async (t) => {
  await t.test('prevents deletion if variant has historical order items (TD-06 6.5)', async () => {
    const mockDb = createMockRelationalDb({
      variants: [{ id: '33333333-3333-3333-3333-333333333331' }],
      orderItems: [{ id: 'oi-1', variant_id: '33333333-3333-3333-3333-333333333331' }],
    })
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: mockDb,
    }
    const req = makeRequest(
      'DELETE',
      'http://localhost/api/admin-variants?id=33333333-3333-3333-3333-333333333331'
    )
    await assert.rejects(
      () => handleDeleteVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 409 &&
        err.message.includes('historical order items')
    )
  })

  await t.test('prevents deletion if variant has positive inventory (TD-06 6.5)', async () => {
    const mockDb = createMockRelationalDb({
      variants: [{ id: '33333333-3333-3333-3333-333333333331' }],
      inventory: [{ variant_id: '33333333-3333-3333-3333-333333333331', quantity: 15 }],
    })
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: mockDb,
    }
    const req = makeRequest(
      'DELETE',
      'http://localhost/api/admin-variants?id=33333333-3333-3333-3333-333333333331'
    )
    await assert.rejects(
      () => handleDeleteVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 409 &&
        err.message.includes('positive inventory')
    )
  })

  await t.test('allows deletion of unused variant with zero stock', async () => {
    const mockDb = createMockRelationalDb({
      variants: [{ id: '33333333-3333-3333-3333-333333333331' }],
      inventory: [{ variant_id: '33333333-3333-3333-3333-333333333331', quantity: 0 }],
    })
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: mockDb,
    }
    const req = makeRequest(
      'DELETE',
      'http://localhost/api/admin-variants?id=33333333-3333-3333-3333-333333333331'
    )
    const res = await handleDeleteVariant(req, deps)
    assert.strictEqual(res.status, 200)
    const json = (await res.json()) as { success: boolean }
    assert.strictEqual(json.success, true)
  })
})

test('toVariant: client mapping helper', () => {
  const row: VariantRow = {
    id: '33333333-3333-3333-3333-333333333331',
    product_id: '00000000-0000-0000-0000-000000000001',
    color_id: '11111111-1111-1111-1111-111111111111',
    size_id: '22222222-2222-2222-2222-222222222221',
    sku: 'PRD00001-NBL-M',
    is_active: true,
    sort_order: 1,
    color: {
      id: '11111111-1111-1111-1111-111111111111',
      code: 'NBL',
      name: 'Navy Blue',
      hex_code: '#000080',
      is_active: true,
      created_at: '2026-11-26T00:00:00Z',
      updated_at: '2026-11-26T00:00:00Z',
    },
    size: {
      id: '22222222-2222-2222-2222-222222222221',
      code: 'M',
      name: 'Medium',
      is_active: true,
      created_at: '2026-11-26T00:00:00Z',
      updated_at: '2026-11-26T00:00:00Z',
    },
    created_at: '2026-11-26T00:00:00Z',
    updated_at: '2026-11-26T00:00:00Z',
  }

  const domain = toVariant(row)
  assert.strictEqual(domain.id, row.id)
  assert.strictEqual(domain.productId, row.product_id)
  assert.strictEqual(domain.colorId, row.color_id)
  assert.strictEqual(domain.sizeId, row.size_id)
  assert.strictEqual(domain.sku, 'PRD00001-NBL-M')
  assert.strictEqual(domain.color?.name, 'Navy Blue')
  assert.strictEqual(domain.size?.code, 'M')
})
