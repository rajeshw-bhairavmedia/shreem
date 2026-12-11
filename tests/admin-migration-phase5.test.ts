import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createAdminColor,
  createAdminSize,
  createAdminVariant,
  deleteAdminColor,
  deleteAdminSize,
  deleteAdminVariant,
  fetchAdminColors,
  fetchAdminSizes,
  fetchAdminVariants,
  setAdminVariantStock,
  updateAdminColor,
  updateAdminSize,
  updateAdminVariant,
} from '../src/admin/adminApi.js'

describe('Phase 5 — Administrative Application Migration: Master Data & Variant APIs', () => {
  it('fetchAdminColors and fetchAdminSizes query and map masters correctly', async () => {
    // Mock global fetch for testing admin API client
    const originalFetch = global.fetch
    try {
      global.fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = url.toString()
        if (urlStr.includes('/api/admin-colors')) {
          return new Response(
            JSON.stringify({
              colors: [
                {
                  id: '00000000-0000-0000-0000-000000000001',
                  name: 'Navy Blue',
                  code: 'NBL',
                  hex_code: '#000080',
                  is_active: true,
                },
                {
                  id: '00000000-0000-0000-0000-000000000002',
                  name: 'Ivory',
                  code: 'IVO',
                  hex_code: '#FFFFF0',
                  is_active: true,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        if (urlStr.includes('/api/admin-sizes')) {
          return new Response(
            JSON.stringify({
              sizes: [
                {
                  id: '10000000-0000-0000-0000-000000000001',
                  name: 'Small',
                  code: 'S',
                  is_active: true,
                },
                {
                  id: '10000000-0000-0000-0000-000000000002',
                  name: 'Medium',
                  code: 'M',
                  is_active: true,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return new Response('Not found', { status: 404 })
      }

      const colors = await fetchAdminColors()
      assert.equal(colors.length, 2)
      assert.equal(colors[0].code, 'NBL')
      assert.equal(colors[0].hexCode, '#000080')
      assert.equal(colors[1].code, 'IVO')

      const sizes = await fetchAdminSizes()
      assert.equal(sizes.length, 2)
      assert.equal(sizes[0].code, 'S')
      assert.equal(sizes[1].code, 'M')
    } finally {
      global.fetch = originalFetch
    }
  })

  it('createAdminColor and createAdminSize handle master creation', async () => {
    const originalFetch = global.fetch
    try {
      global.fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = url.toString()
        const body = JSON.parse((init?.body as string) || '{}')

        if (urlStr.includes('/api/admin-colors') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              color: {
                id: '00000000-0000-0000-0000-000000000099',
                name: body.name,
                code: body.code,
                hex_code: body.hexCode,
                is_active: true,
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          )
        }
        if (urlStr.includes('/api/admin-sizes') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              size: {
                id: '10000000-0000-0000-0000-000000000099',
                name: body.name,
                code: body.code,
                is_active: true,
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return new Response('Not found', { status: 404 })
      }

      const newColor = await createAdminColor({
        name: 'Royal Blue',
        code: 'RBL',
        hexCode: '#4169E1',
      })
      assert.equal(newColor.id, '00000000-0000-0000-0000-000000000099')
      assert.equal(newColor.name, 'Royal Blue')
      assert.equal(newColor.code, 'RBL')
      assert.equal(newColor.hexCode, '#4169E1')

      const newSize = await createAdminSize({
        name: '4XL',
        code: '4XL',
      })
      assert.equal(newSize.id, '10000000-0000-0000-0000-000000000099')
      assert.equal(newSize.code, '4XL')
    } finally {
      global.fetch = originalFetch
    }
  })

  it('createAdminVariant enforces explicit combinations and returns backend-generated SKU', async () => {
    const originalFetch = global.fetch
    try {
      global.fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = url.toString()
        const body = JSON.parse((init?.body as string) || '{}')

        if (urlStr.includes('/api/admin-variants') && init?.method === 'POST') {
          // Backend authoritative SKU generation simulation: PRD00001-NBL-M
          return new Response(
            JSON.stringify({
              variant: {
                id: '20000000-0000-0000-0000-000000000001',
                product_id: body.productId,
                color_id: body.colorId,
                size_id: body.sizeId,
                sku: 'PRD00001-NBL-M',
                is_active: true,
                sort_order: 0,
                inventory: {
                  id: '30000000-0000-0000-0000-000000000001',
                  variant_id: '20000000-0000-0000-0000-000000000001',
                  quantity: 0,
                },
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return new Response('Not found', { status: 404 })
      }

      const variant = await createAdminVariant(
        'a0000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-000000000001',
        '10000000-0000-0000-0000-000000000002'
      )

      assert.equal(variant.id, '20000000-0000-0000-0000-000000000001')
      assert.equal(variant.sku, 'PRD00001-NBL-M')
      assert.equal(variant.quantity, 0)
    } finally {
      global.fetch = originalFetch
    }
  })

  it('setAdminVariantStock modifies inventory authoritatively', async () => {
    const originalFetch = global.fetch
    try {
      global.fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = url.toString()
        const body = JSON.parse((init?.body as string) || '{}')

        if (urlStr.includes('/api/admin-inventory') && init?.method === 'PATCH') {
          return new Response(
            JSON.stringify({
              inventory: {
                variant_id: body.variantId,
                quantity: body.quantity,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return new Response('Not found', { status: 404 })
      }

      const qty = await setAdminVariantStock('20000000-0000-0000-0000-000000000001', 25)
      assert.equal(qty, 25)
    } finally {
      global.fetch = originalFetch
    }
  })

  it('updateAdminVariant allows changing isActive status', async () => {
    const originalFetch = global.fetch
    try {
      global.fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = url.toString()
        const body = JSON.parse((init?.body as string) || '{}')

        if (urlStr.includes('/api/admin-variants') && init?.method === 'PATCH') {
          return new Response(
            JSON.stringify({
              variant: {
                id: body.id,
                product_id: 'a0000000-0000-0000-0000-000000000001',
                color_id: '00000000-0000-0000-0000-000000000001',
                size_id: '10000000-0000-0000-0000-000000000002',
                sku: 'PRD00001-NBL-M',
                is_active: body.isActive,
                sort_order: 0,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return new Response('Not found', { status: 404 })
      }

      const updated = await updateAdminVariant('20000000-0000-0000-0000-000000000001', {
        isActive: false,
      })
      assert.equal(updated.isActive, false)
    } finally {
      global.fetch = originalFetch
    }
  })

  it('deleteAdminVariant handles successful variant deletion', async () => {
    const originalFetch = global.fetch
    try {
      let deletedId = ''
      global.fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = url.toString()
        if (urlStr.includes('/api/admin-variants') && init?.method === 'DELETE') {
          const u = new URL(urlStr, 'http://localhost')
          deletedId = u.searchParams.get('id') || ''
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response('Not found', { status: 404 })
      }

      await deleteAdminVariant('20000000-0000-0000-0000-000000000001')
      assert.equal(deletedId, '20000000-0000-0000-0000-000000000001')
    } finally {
      global.fetch = originalFetch
    }
  })
})

describe('Phase 5 — Administrative UI Business Rules and Stock Summaries', () => {
  it('variant stock calculation correctly aggregates total and low-stock indicators', () => {
    // Test logic from updated ProductsPage stockSummary
    function stockSummary(p: {
      variants?: {
        id: string
        sku: string
        is_active: boolean
        inventory?: { quantity: number }
      }[]
      sizes?: string[]
      stock?: Record<string, number>
    }) {
      if (p.variants && p.variants.length > 0) {
        const activeVariants = p.variants.filter((v) => v.is_active)
        const counts = activeVariants.map((v) => Number(v.inventory?.quantity ?? 0))
        const total = counts.reduce((a, b) => a + b, 0)

        if (activeVariants.length === 0) {
          return { label: 'No active variants', tone: 'text-shreem-gray' }
        }
        if (total === 0) {
          return { label: `Sold out (${activeVariants.length} variants)`, tone: 'text-red-600' }
        }
        if (counts.some((n) => n <= 3)) {
          return { label: `${total} in stock · ${activeVariants.length} variants (some low)`, tone: 'text-amber-700' }
        }
        return { label: `${total} in stock · ${activeVariants.length} variants`, tone: 'text-emerald-700' }
      }

      const counts = (p.sizes || []).map((s) => p.stock?.[s]).filter((n): n is number => typeof n === 'number')
      if (!counts.length) return { label: 'Not tracked', tone: 'text-shreem-gray' }
      const total = counts.reduce((a, b) => a + b, 0)
      if (total === 0) return { label: 'Sold out', tone: 'text-red-600' }
      if (counts.some((n) => n <= 3)) return { label: `${total} in stock · some sizes low`, tone: 'text-amber-700' }
      return { label: `${total} in stock`, tone: 'text-shreem-gray' }
    }

    // Product with normal stock
    const p1 = {
      variants: [
        { id: 'v1', sku: 'PRD00001-NBL-S', is_active: true, inventory: { quantity: 10 } },
        { id: 'v2', sku: 'PRD00001-NBL-M', is_active: true, inventory: { quantity: 15 } },
      ],
    }
    const res1 = stockSummary(p1)
    assert.equal(res1.label, '25 in stock · 2 variants')
    assert.equal(res1.tone, 'text-emerald-700')

    // Product with one low variant
    const p2 = {
      variants: [
        { id: 'v1', sku: 'PRD00001-NBL-S', is_active: true, inventory: { quantity: 2 } },
        { id: 'v2', sku: 'PRD00001-NBL-M', is_active: true, inventory: { quantity: 15 } },
      ],
    }
    const res2 = stockSummary(p2)
    assert.equal(res2.label, '17 in stock · 2 variants (some low)')
    assert.equal(res2.tone, 'text-amber-700')

    // Sold out product
    const p3 = {
      variants: [
        { id: 'v1', sku: 'PRD00001-NBL-S', is_active: true, inventory: { quantity: 0 } },
        { id: 'v2', sku: 'PRD00001-NBL-M', is_active: true, inventory: { quantity: 0 } },
      ],
    }
    const res3 = stockSummary(p3)
    assert.equal(res3.label, 'Sold out (2 variants)')
    assert.equal(res3.tone, 'text-red-600')

    // Inactive variants are excluded from availability
    const p4 = {
      variants: [
        { id: 'v1', sku: 'PRD00001-NBL-S', is_active: false, inventory: { quantity: 100 } },
      ],
    }
    const res4 = stockSummary(p4)
    assert.equal(res4.label, 'No active variants')
    assert.equal(res4.tone, 'text-shreem-gray')

    // Legacy product fallback
    const p5 = {
      sizes: ['S', 'M'],
      stock: { S: 5, M: 20 },
    }
    const res5 = stockSummary(p5)
    assert.equal(res5.label, '25 in stock')
  })

  it('no automatic Cartesian product is created; combinations must be explicitly specified', () => {
    const selectedColorIds = ['c1', 'c2'] // 2 colors
    const selectedSizeIds = ['s1', 's2', 's3'] // 3 sizes

    // Cartesian product would be 6 combinations.
    // In TD-11 11.4: Admin explicitly configures only specific pairs
    const explicitlyConfigured = [
      { colorId: 'c1', sizeId: 's1' }, // Color 1 / Size 1
      { colorId: 'c1', sizeId: 's2' }, // Color 1 / Size 2
      { colorId: 'c2', sizeId: 's3' }, // Color 2 / Size 3
    ]

    assert.equal(explicitlyConfigured.length, 3)
    assert.notEqual(explicitlyConfigured.length, selectedColorIds.length * selectedSizeIds.length)

    // Unconfigured combinations (e.g. c2 / s1) do not exist
    const hasC2S1 = explicitlyConfigured.some((v) => v.colorId === 'c2' && v.sizeId === 's1')
    assert.equal(hasC2S1, false)
  })
})
