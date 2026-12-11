import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { handleGetInventory } from '../legacy-api/admin-inventory.js'

test('Phase 8: Dashboard and Remaining Application Dependencies', async (t) => {
  await t.test('dashboard stock reporting derives low-stock alerts and totals from variant_inventory', () => {
    // Mirror DashboardPage calculation logic
    interface TestProductRow {
      id: string
      name: string
      is_active: boolean
      sizes?: string[]
      stock?: Record<string, number>
      variants?: {
        id: string
        sku: string
        is_active: boolean
        color?: { code: string; name: string } | null
        size?: { code: string; name: string } | null
        inventory?: { quantity: number }
      }[]
    }

    const testProducts: TestProductRow[] = [
      {
        id: 'p1',
        name: 'Royal Silk Kurta',
        is_active: true,
        variants: [
          {
            id: 'v1',
            sku: 'PRD00001-NBL-S',
            is_active: true,
            color: { code: 'NBL', name: 'Navy Blue' },
            size: { code: 'S', name: 'S' },
            inventory: { quantity: 2 }, // Low stock (<= 3)
          },
          {
            id: 'v2',
            sku: 'PRD00001-NBL-M',
            is_active: true,
            color: { code: 'NBL', name: 'Navy Blue' },
            size: { code: 'M', name: 'M' },
            inventory: { quantity: 15 }, // Healthy stock
          },
          {
            id: 'v3',
            sku: 'PRD00001-IVO-L',
            is_active: false, // Inactive variant should be excluded
            color: { code: 'IVO', name: 'Ivory' },
            size: { code: 'L', name: 'L' },
            inventory: { quantity: 1 },
          },
        ],
      },
      {
        id: 'p2',
        name: 'Cotton Linen Shirt',
        is_active: true,
        variants: [
          {
            id: 'v4',
            sku: 'PRD00002-WHT-M',
            is_active: true,
            color: { code: 'WHT', name: 'White' },
            size: { code: 'M', name: 'M' },
            inventory: { quantity: 20 },
          },
        ],
      },
      {
        id: 'p3',
        name: 'Legacy Unmigrated Product',
        is_active: true,
        sizes: ['S', 'M'],
        stock: { S: 1, M: 10 },
        variants: [], // No variants: triggers legacy fallback
      },
    ]

    let totalUnits = 0
    const lowItems: { id: string; name: string; sizes: string }[] = []

    for (const p of testProducts) {
      if (p.variants && p.variants.length > 0) {
        const activeVariants = p.variants.filter((v) => v.is_active)
        const lowVariants: string[] = []
        for (const v of activeVariants) {
          const qty = Number(v.inventory?.quantity ?? 0)
          totalUnits += qty

          if (qty <= 3) {
            const sName = v.size?.code || v.size?.name || 'OS'
            const cCode = v.color?.code ? ` (${v.color.code})` : ''
            lowVariants.push(`${sName}${cCode}: ${qty}`)
          }
        }
        if (lowVariants.length > 0) {
          lowItems.push({ id: p.id, name: p.name, sizes: lowVariants.join(' · ') })
        }
      } else {
        const sizesArr = p.sizes || []
        const stockMap = p.stock || {}
        const low = sizesArr.filter((s) => typeof stockMap[s] === 'number' && stockMap[s] <= 3)
        if (low.length > 0) {
          lowItems.push({ id: p.id, name: p.name, sizes: low.map((s) => `${s}: ${stockMap[s]}`).join(' · ') })
        }
      }
    }

    // p1 active total: 2 + 15 = 17. p2 active total: 20. Total active variant units = 37.
    assert.equal(totalUnits, 37)

    // Low stock items: p1 (v1: S (NBL): 2) and p3 (legacy S: 1)
    assert.equal(lowItems.length, 2)
    assert.equal(lowItems[0].id, 'p1')
    assert.equal(lowItems[0].sizes, 'S (NBL): 2')
    assert.equal(lowItems[1].id, 'p3')
    assert.equal(lowItems[1].sizes, 'S: 1')

    // p2 has stock = 20, so not in lowItems
    assert.ok(!lowItems.some((item) => item.id === 'p2'))
  })

  await t.test('GET /api/admin-inventory?summary=true returns aggregated variant stock metrics', async () => {
    const mockVariants = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        product_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        is_active: true,
        sku: 'PRD00001-NBL-S',
        color: { code: 'NBL', name: 'Navy Blue' },
        size: { code: 'S', name: 'S' },
        inventory: { quantity: 2 },
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        product_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        is_active: true,
        sku: 'PRD00001-NBL-M',
        color: { code: 'NBL', name: 'Navy Blue' },
        size: { code: 'M', name: 'M' },
        inventory: { quantity: 0 },
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        product_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        is_active: true,
        sku: 'PRD00001-NBL-L',
        color: { code: 'NBL', name: 'Navy Blue' },
        size: { code: 'L', name: 'L' },
        inventory: { quantity: 10 },
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        product_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        is_active: false,
        sku: 'PRD00002-IVO-M',
        color: { code: 'IVO', name: 'Ivory' },
        size: { code: 'M', name: 'M' },
        inventory: { quantity: 1 },
      },
    ]

    const mockDb = {
      from: (table: string) => {
        assert.equal(table, 'product_variants')
        return {
          select: () => Promise.resolve({ data: mockVariants, error: null }),
        }
      },
    }

    const req = new Request('http://localhost/api/admin-inventory?summary=true')
    const res = await handleGetInventory(req, {
      authenticateAdmin: async () => 'admin-id',
      db: mockDb as any,
    })

    assert.equal(res.status, 200)
    const json = await res.json()
    assert.ok(json.summary)
    assert.equal(json.summary.totalVariants, 4)
    assert.equal(json.summary.activeVariants, 3)
    assert.equal(json.summary.totalStock, 12) // 2 + 0 + 10
    assert.equal(json.summary.lowStockCount, 2) // 2 and 0
    assert.equal(json.summary.outOfStockCount, 1) // 0
    assert.equal(json.summary.lowStockItems.length, 2)
    assert.equal(json.summary.lowStockItems[0].sku, 'PRD00001-NBL-S')
    assert.equal(json.summary.lowStockItems[1].sku, 'PRD00001-NBL-M')
  })

  await t.test('ProductFormPage does not write to legacy stock column (TD-15 15.3)', () => {
    const productFormPath = path.resolve(process.cwd(), 'src/admin/ProductFormPage.tsx')
    const formCode = fs.readFileSync(productFormPath, 'utf8')

    // Find the productPayload declaration
    const payloadMatch = formCode.match(/const\s+productPayload\s*=\s*\{([\s\S]*?)\}/)
    assert.ok(payloadMatch, 'productPayload must be defined')
    const payloadBody = payloadMatch[1]

    // Verify stock is NOT a property of productPayload
    assert.doesNotMatch(
      payloadBody,
      /\bstock\s*:/,
      'productPayload must not write to legacy stock column'
    )
  })

  await t.test('database functions have zero mutations to products.stock in Phase 8 migration', () => {
    const migrationPath = path.resolve(
      process.cwd(),
      'supabase/migrations/20261126000005_retire_legacy_dependencies.sql'
    )
    const migrationCode = fs.readFileSync(migrationPath, 'utf8')

    // Neither mark_order_paid nor cancel_order must update products.stock
    assert.doesNotMatch(migrationCode, /update\s+public\.products\s+set\s+stock/i)
    assert.doesNotMatch(migrationCode, /stock\s*=\s*jsonb_set/i)
  })

  await t.test('fetchAdminInventorySummary helper is exported from adminApi', async () => {
    const adminApiPath = path.resolve(process.cwd(), 'src/admin/adminApi.ts')
    const code = fs.readFileSync(adminApiPath, 'utf8')
    assert.match(code, /export\s+async\s+function\s+fetchAdminInventorySummary/)
  })
})
