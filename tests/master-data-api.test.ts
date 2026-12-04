import test from 'node:test'
import assert from 'node:assert/strict'
import {
  handleGetColors,
  handleCreateColor,
  handleUpdateColor,
  handleDeleteColor,
} from '../legacy-api/admin-colors.ts'
import {
  handleGetSizes,
  handleCreateSize,
  handleUpdateSize,
  handleDeleteSize,
} from '../legacy-api/admin-sizes.ts'
import { HttpError } from '../legacy-api/_lib/http.ts'
import { toColor, toSize, type ColorRow, type SizeRow } from '../src/lib/supabase.ts'

// Helpers
const mockAdminAuth = async () => 'admin-user-id'
const mockFailingAuth = async () => {
  throw new HttpError(401, 'Please sign in again.')
}

test('admin-colors: authentication enforcement', async (t) => {
  await t.test('rejects unauthenticated requests on GET', async () => {
    const req = new Request('http://localhost/api/admin-colors')
    await assert.rejects(
      () => handleGetColors(req, { authenticateAdmin: mockFailingAuth }),
      (err: unknown) => err instanceof HttpError && err.status === 401
    )
  })

  await t.test('rejects unauthenticated requests on POST', async () => {
    const req = new Request('http://localhost/api/admin-colors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Ivory', code: 'IVO', hex_code: '#FFFFF0' }),
    })
    await assert.rejects(
      () => handleCreateColor(req, { authenticateAdmin: mockFailingAuth }),
      (err: unknown) => err instanceof HttpError && err.status === 401
    )
  })
})

test('admin-colors: GET listing and search', async (t) => {
  const sampleColors = [
    { id: '1', name: 'Black', code: 'BLK', hex_code: '#000000', is_active: true },
    { id: '2', name: 'Navy Blue', code: 'NBL', hex_code: '#000080', is_active: true },
    { id: '3', name: 'Old Rose', code: 'ORS', hex_code: '#C08081', is_active: false },
  ]

  const mockDb = {
    from: (_table: string) => {
      let activeFilter: boolean | null = null
      let orFilter: string | null = null
      const builder = {
        select: () => builder,
        order: () => builder,
        eq: (_col: string, val: boolean) => {
          activeFilter = val
          return builder
        },
        or: (expr: string) => {
          orFilter = expr
          return builder
        },
        then: (resolve: (val: unknown) => void) => {
          let data = [...sampleColors]
          if (activeFilter !== null) {
            data = data.filter((c) => c.is_active === activeFilter)
          }
          if (orFilter) {
            const term = orFilter.split('%')[1]?.toLowerCase() ?? ''
            data = data.filter(
              (c) => c.name.toLowerCase().includes(term) || c.code.toLowerCase().includes(term)
            )
          }
          resolve({ data, error: null })
        },
      }
      return builder
    },
  }

  await t.test('returns full list of colors', async () => {
    const req = new Request('http://localhost/api/admin-colors')
    const res = await handleGetColors(req, {
      authenticateAdmin: mockAdminAuth,
      db: mockDb as any,
    })
    assert.equal(res.status, 200)
    const json = (await res.json()) as { colors: typeof sampleColors }
    assert.equal(json.colors.length, 3)
  })

  await t.test('supports active_only filter', async () => {
    const req = new Request('http://localhost/api/admin-colors?active_only=true')
    const res = await handleGetColors(req, {
      authenticateAdmin: mockAdminAuth,
      db: mockDb as any,
    })
    const json = (await res.json()) as { colors: typeof sampleColors }
    assert.equal(json.colors.length, 2)
    assert.ok(json.colors.every((c) => c.is_active))
  })

  await t.test('supports searching by name or code', async () => {
    const req = new Request('http://localhost/api/admin-colors?search=nbl')
    const res = await handleGetColors(req, {
      authenticateAdmin: mockAdminAuth,
      db: mockDb as any,
    })
    const json = (await res.json()) as { colors: typeof sampleColors }
    assert.equal(json.colors.length, 1)
    assert.equal(json.colors[0].code, 'NBL')
  })
})

test('admin-colors: POST creation and duplicate rejection', async (t) => {
  await t.test('creates color successfully', async () => {
    const mockDb = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
        insert: (row: Record<string, unknown>) => ({
          select: () => ({
            single: async () => ({
              data: { id: 'c-uuid-1', ...row, created_at: new Date().toISOString() },
              error: null,
            }),
          }),
        }),
      }),
    }

    const req = new Request('http://localhost/api/admin-colors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Emerald Green', code: 'EMG', hex_code: '#50C878' }),
    })

    const res = await handleCreateColor(req, {
      authenticateAdmin: mockAdminAuth,
      db: mockDb as any,
    })

    assert.equal(res.status, 201)
    const json = (await res.json()) as { color: Record<string, unknown> }
    assert.equal(json.color.code, 'EMG')
    assert.equal(json.color.hex_code, '#50C878')
  })

  await t.test('rejects duplicate color code with 409 Conflict', async () => {
    const mockDb = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { id: 'existing-id', code: 'BLK' }, error: null }),
          }),
        }),
      }),
    }

    const req = new Request('http://localhost/api/admin-colors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Deep Black', code: 'BLK', hex_code: '#000000' }),
    })

    await assert.rejects(
      () => handleCreateColor(req, { authenticateAdmin: mockAdminAuth, db: mockDb as any }),
      (err: unknown) => err instanceof HttpError && err.status === 409
    )
  })
})

test('admin-colors: PATCH immutability and DELETE referential protection', async (t) => {
  await t.test('prevents updating color code if color is in use by variants (TD-04 4.5)', async () => {
    const mockDb = {
      from: (table: string) => {
        if (table === 'colors') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: '11111111-1111-1111-1111-111111111111', code: 'NVY' }, error: null }),
              }),
            }),
          }
        }
        if (table === 'product_variants') {
          return {
            select: () => ({
              eq: () => ({
                limit: async () => ({ data: [{ id: 'variant-1' }], error: null }),
              }),
            }),
          }
        }
        throw new Error(`Unexpected table ${table}`)
      },
    }

    const req = new Request('http://localhost/api/admin-colors', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: '11111111-1111-1111-1111-111111111111', code: 'NEWNVY' }),
    })

    await assert.rejects(
      () => handleUpdateColor(req, { authenticateAdmin: mockAdminAuth, db: mockDb as any }),
      (err: unknown) => err instanceof HttpError && err.status === 409 && err.message.includes('in use')
    )
  })

  await t.test('prevents deleting color if referenced by variants (TD-04 4.6)', async () => {
    const mockDb = {
      from: (table: string) => {
        if (table === 'product_variants') {
          return {
            select: () => ({
              eq: () => ({
                limit: async () => ({ data: [{ id: 'variant-1' }], error: null }),
              }),
            }),
          }
        }
        throw new Error(`Unexpected table ${table}`)
      },
    }

    const req = new Request('http://localhost/api/admin-colors?id=11111111-1111-1111-1111-111111111111', {
      method: 'DELETE',
    })

    await assert.rejects(
      () => handleDeleteColor(req, { authenticateAdmin: mockAdminAuth, db: mockDb as any }),
      (err: unknown) => err instanceof HttpError && err.status === 409 && err.message.includes('Referenced')
    )
  })
})

test('admin-sizes: GET, POST, PATCH, DELETE and alias resolution', async (t) => {
  await t.test('supports resolving size alias via query parameter', async () => {
    const req = new Request('http://localhost/api/admin-sizes?resolve_alias=freesize')
    const res = await handleGetSizes(req, { authenticateAdmin: mockAdminAuth, db: {} as any })
    assert.equal(res.status, 200)
    const json = (await res.json()) as { resolved: { name: string; code: string } }
    assert.deepEqual(json.resolved, { name: 'Free Size', code: 'FS' })
  })

  await t.test('creates size successfully', async () => {
    const mockDb = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
        insert: (row: Record<string, unknown>) => ({
          select: () => ({
            single: async () => ({
              data: { id: 's-uuid-1', ...row, created_at: new Date().toISOString() },
              error: null,
            }),
          }),
        }),
      }),
    }

    const req = new Request('http://localhost/api/admin-sizes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Extra Large', code: 'XL' }),
    })

    const res = await handleCreateSize(req, {
      authenticateAdmin: mockAdminAuth,
      db: mockDb as any,
    })

    assert.equal(res.status, 201)
    const json = (await res.json()) as { size: Record<string, unknown> }
    assert.equal(json.size.code, 'XL')
  })

  await t.test('rejects duplicate size code with 409 Conflict', async () => {
    const mockDb = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { id: 's-1', code: 'M' }, error: null }),
          }),
        }),
      }),
    }

    const req = new Request('http://localhost/api/admin-sizes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Medium', code: 'M' }),
    })

    await assert.rejects(
      () => handleCreateSize(req, { authenticateAdmin: mockAdminAuth, db: mockDb as any }),
      (err: unknown) => err instanceof HttpError && err.status === 409
    )
  })

  await t.test('prevents updating size code if in use by variants (TD-05 5.5)', async () => {
    const mockDb = {
      from: (table: string) => {
        if (table === 'sizes') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: '22222222-2222-2222-2222-222222222222', code: 'M' }, error: null }),
              }),
            }),
          }
        }
        if (table === 'product_variants') {
          return {
            select: () => ({
              eq: () => ({
                limit: async () => ({ data: [{ id: 'variant-2' }], error: null }),
              }),
            }),
          }
        }
        throw new Error(`Unexpected table ${table}`)
      },
    }

    const req = new Request('http://localhost/api/admin-sizes', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: '22222222-2222-2222-2222-222222222222', code: 'MED' }),
    })

    await assert.rejects(
      () => handleUpdateSize(req, { authenticateAdmin: mockAdminAuth, db: mockDb as any }),
      (err: unknown) => err instanceof HttpError && err.status === 409 && err.message.includes('in use')
    )
  })

  await t.test('prevents deleting size if referenced by variants (TD-05 5.6)', async () => {
    const mockDb = {
      from: (table: string) => {
        if (table === 'product_variants') {
          return {
            select: () => ({
              eq: () => ({
                limit: async () => ({ data: [{ id: 'variant-2' }], error: null }),
              }),
            }),
          }
        }
        throw new Error(`Unexpected table ${table}`)
      },
    }

    const req = new Request('http://localhost/api/admin-sizes?id=22222222-2222-2222-2222-222222222222', {
      method: 'DELETE',
    })

    await assert.rejects(
      () => handleDeleteSize(req, { authenticateAdmin: mockAdminAuth, db: mockDb as any }),
      (err: unknown) => err instanceof HttpError && err.status === 409 && err.message.includes('Referenced')
    )
  })
})

test('toColor and toSize: client mapping helpers', () => {
  const colorRow: ColorRow = {
    id: 'c-1',
    name: 'Ivory',
    code: 'IVO',
    hex_code: '#FFFFF0',
    is_active: true,
    created_at: '2026-11-26T00:00:00Z',
    updated_at: '2026-11-26T00:00:00Z',
  }
  const color = toColor(colorRow)
  assert.equal(color.id, 'c-1')
  assert.equal(color.name, 'Ivory')
  assert.equal(color.code, 'IVO')
  assert.equal(color.hexCode, '#FFFFF0')
  assert.equal(color.isActive, true)

  const sizeRow: SizeRow = {
    id: 's-1',
    name: 'Free Size',
    code: 'FS',
    is_active: true,
    created_at: '2026-11-26T00:00:00Z',
    updated_at: '2026-11-26T00:00:00Z',
  }
  const size = toSize(sizeRow)
  assert.equal(size.id, 's-1')
  assert.equal(size.name, 'Free Size')
  assert.equal(size.code, 'FS')
  assert.equal(size.isActive, true)
})
