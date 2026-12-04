import test from 'node:test'
import assert from 'node:assert/strict'
import { handleCreateVariant, type CreateVariantDeps } from '../legacy-api/admin-variants.ts'
import { HttpError } from '../legacy-api/_lib/http.ts'

// Helpers to create mock db and requests
function makeRequest(body: unknown, token = 'admin-token'): Request {
  return new Request('http://localhost/api/admin-variants', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  })
}

interface MockDbOptions {
  product?: Record<string, unknown> | null
  productError?: Error | null
  existingVariant?: Record<string, unknown> | null
  insertErrorQueue?: Array<{ code?: string; message?: string; details?: string } | null>
}

function createMockDb(options: MockDbOptions = {}) {
  const insertAttempts: Array<Record<string, unknown>> = []
  let insertCallIndex = 0

  const db = {
    insertAttempts,
    from: (table: string) => {
      if (table === 'products') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => {
                if (options.productError) throw options.productError
                return { data: options.product ?? null, error: null }
              },
            }),
          }),
        }
      }

      if (table === 'product_variants') {
        const queryState: Record<string, unknown> = {}
        const builder = {
          select: () => builder,
          eq: (_col: string, val: unknown) => {
            queryState.eq = val
            return builder
          },
          ilike: (_col: string, val: unknown) => {
            queryState.ilike = val
            return builder
          },
          is: (_col: string, val: unknown) => {
            queryState.is = val
            return builder
          },
          maybeSingle: async () => {
            return { data: options.existingVariant ?? null, error: null }
          },
          insert: (record: Record<string, unknown>) => {
            insertAttempts.push(record)
            return {
              select: () => ({
                single: async () => {
                  const errorToThrow = options.insertErrorQueue
                    ? options.insertErrorQueue[insertCallIndex++]
                    : null

                  if (errorToThrow) {
                    return { data: null, error: errorToThrow }
                  }

                  return {
                    data: {
                      id: '00000000-0000-0000-0000-000000000099',
                      created_at: new Date().toISOString(),
                      updated_at: new Date().toISOString(),
                      ...record,
                    },
                    error: null,
                  }
                },
              }),
            }
          },
        }
        return builder
      }

      throw new Error(`Unexpected table: ${table}`)
    },
  }

  return db
}

test('admin-variants: authentication', async (t) => {
  await t.test('enforces admin authentication', async () => {
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => {
        throw new HttpError(401, 'Please sign in again.')
      },
    }

    const req = makeRequest({ productId: '00000000-0000-0000-0000-000000000001' }, '')
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) => err instanceof HttpError && err.status === 401
    )
  })

  await t.test('rejects non-admin users with 403', async () => {
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => {
        throw new HttpError(403, 'Only admins can do this.')
      },
    }

    const req = makeRequest({ productId: '00000000-0000-0000-0000-000000000001' })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) => err instanceof HttpError && err.status === 403
    )
  })
})

test('admin-variants: request validation', async (t) => {
  const deps: CreateVariantDeps = {
    authenticateAdmin: async () => 'admin-id',
    // @ts-expect-error mock db
    db: createMockDb(),
  }

  await t.test('rejects client-provided SKU', async () => {
    const req = makeRequest({
      productId: '00000000-0000-0000-0000-000000000001',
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

  await t.test('rejects initial inventory / stock in request', async () => {
    const req = makeRequest({
      productId: '00000000-0000-0000-0000-000000000001',
      quantity: 10,
    })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 400 &&
        err.message.includes('Initial inventory cannot be set')
    )
  })

  await t.test('rejects invalid or non-UUID productId', async () => {
    const req = makeRequest({ productId: 'not-a-uuid' })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 400 &&
        err.message.includes('valid productId (UUID)')
    )
  })
})

test('admin-variants: product attributes validation', async (t) => {
  const product = {
    id: '00000000-0000-0000-0000-000000000001',
    slug: 'silk-kurti',
    name: 'Silk Kurti',
    sizes: ['S', 'M', 'L'],
    colors: ['Red', 'Navy'],
    is_active: true,
  }

  await t.test('returns 404 if product not found', async () => {
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: createMockDb({ product: null }),
    }
    const req = makeRequest({ productId: product.id, size: 'M', color: 'Red' })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) => err instanceof HttpError && err.status === 404
    )
  })

  await t.test('rejects missing size for sized product', async () => {
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: createMockDb({ product }),
    }
    const req = makeRequest({ productId: product.id, color: 'Red' })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 400 &&
        err.message.includes('Product requires a size attribute')
    )
  })

  await t.test('rejects unsupported size', async () => {
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: createMockDb({ product }),
    }
    const req = makeRequest({ productId: product.id, size: 'XXL', color: 'Red' })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 400 &&
        err.message.includes('Size "XXL" is not supported')
    )
  })

  await t.test('rejects missing color for colored product', async () => {
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: createMockDb({ product }),
    }
    const req = makeRequest({ productId: product.id, size: 'M' })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 400 &&
        err.message.includes('Product requires a color attribute')
    )
  })

  await t.test('rejects unsupported color', async () => {
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: createMockDb({ product }),
    }
    const req = makeRequest({ productId: product.id, size: 'M', color: 'Gold' })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 400 &&
        err.message.includes('Color "Gold" is not supported')
    )
  })
})

test('admin-variants: duplicate combination handling', async (t) => {
  const product = {
    id: '00000000-0000-0000-0000-000000000001',
    slug: 'silk-kurti',
    name: 'Silk Kurti',
    sizes: ['S', 'M', 'L'],
    colors: ['Red', 'Navy'],
    is_active: true,
  }

  await t.test('returns 409 when preflight check detects existing combination', async () => {
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: createMockDb({
        product,
        existingVariant: { id: '00000000-0000-0000-0000-000000000088' },
      }),
    }
    const req = makeRequest({ productId: product.id, size: 'M', color: 'Red' })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 409 &&
        err.message.includes('already exists')
    )
  })

  await t.test('returns 409 when database returns 23505 combination violation on insert', async () => {
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: createMockDb({
        product,
        existingVariant: null,
        insertErrorQueue: [
          {
            code: '23505',
            message: 'duplicate key value violates unique constraint "product_variants_unique_combination"',
          },
        ],
      }),
    }
    const req = makeRequest({ productId: product.id, size: 'M', color: 'Red' })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 409 &&
        err.message.includes('already exists')
    )
  })
})

test('admin-variants: successful variant creation and SKU collision retry', async (t) => {
  const product = {
    id: '00000000-0000-0000-0000-000000000001',
    slug: 'ivory-chiffon-saree',
    name: 'Ivory Chiffon Saree',
    sizes: ['M', 'L'],
    colors: ['Ivory', 'Gold'],
    is_active: true,
  }

  await t.test('creates variant with backend-generated base SKU', async () => {
    const mockDb = createMockDb({ product })
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: mockDb,
    }

    const req = makeRequest({ productId: product.id, size: 'M', color: 'Ivory' })
    const res = await handleCreateVariant(req, deps)
    assert.strictEqual(res.status, 201)

    const json = (await res.json()) as { variant: { sku: string; size: string; color: string } }
    assert.strictEqual(json.variant.sku, 'SL-IVORYCHI-IVO-M')
    assert.strictEqual(json.variant.size, 'M')
    assert.strictEqual(json.variant.color, 'Ivory')

    assert.strictEqual(mockDb.insertAttempts.length, 1)
    assert.strictEqual(mockDb.insertAttempts[0].sku, 'SL-IVORYCHI-IVO-M')
  })

  await t.test('retries with collision suffix on SKU conflict and succeeds', async () => {
    const mockDb = createMockDb({
      product,
      insertErrorQueue: [
        {
          code: '23505',
          message: 'duplicate key value violates unique constraint "product_variants_sku_key"',
          details: 'Key (sku)=(SL-IVORYCHI-IVO-M) already exists.',
        },
        null, // second attempt succeeds
      ],
    })

    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: mockDb,
    }

    const req = makeRequest({ productId: product.id, size: 'M', color: 'Ivory' })
    const res = await handleCreateVariant(req, deps)
    assert.strictEqual(res.status, 201)

    const json = (await res.json()) as { variant: { sku: string } }
    assert.strictEqual(json.variant.sku, 'SL-IVORYCHI-IVO-M-01')
    assert.strictEqual(mockDb.insertAttempts.length, 2)
    assert.strictEqual(mockDb.insertAttempts[0].sku, 'SL-IVORYCHI-IVO-M')
    assert.strictEqual(mockDb.insertAttempts[1].sku, 'SL-IVORYCHI-IVO-M-01')
  })

  await t.test('returns 500 when collision attempts are exhausted', async () => {
    const continuousCollisions = Array.from({ length: 15 }, () => ({
      code: '23505',
      message: 'duplicate key value violates unique constraint "product_variants_sku_key"',
    }))

    const mockDb = createMockDb({
      product,
      insertErrorQueue: continuousCollisions,
    })

    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: mockDb,
    }

    const req = makeRequest({ productId: product.id, size: 'M', color: 'Ivory' })
    await assert.rejects(
      () => handleCreateVariant(req, deps),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 500 &&
        err.message.includes('collision retries')
    )
  })

  await t.test('supports unsized and uncolored products with STD and OS', async () => {
    const unsizedProduct = {
      id: '00000000-0000-0000-0000-000000000002',
      slug: 'cashmere-shawl',
      name: 'Cashmere Shawl',
      sizes: [],
      colors: [],
      is_active: true,
    }

    const mockDb = createMockDb({ product: unsizedProduct })
    const deps: CreateVariantDeps = {
      authenticateAdmin: async () => 'admin-id',
      // @ts-expect-error mock db
      db: mockDb,
    }

    const req = makeRequest({ productId: unsizedProduct.id })
    const res = await handleCreateVariant(req, deps)
    assert.strictEqual(res.status, 201)

    const json = (await res.json()) as { variant: { sku: string; size: string | null; color: string | null } }
    assert.strictEqual(json.variant.sku, 'SL-CASHMERE-STD-OS')
    assert.strictEqual(json.variant.size, null)
    assert.strictEqual(json.variant.color, null)
  })
})
