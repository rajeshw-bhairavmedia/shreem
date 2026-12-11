import test from 'node:test'
import assert from 'node:assert/strict'
import { toProduct, type ProductRow, type VariantRow } from '../src/lib/supabase.ts'
import {
  migrateCartLines,
  resolveSelectedVariant,
  isCombinationOffered,
  getVariantStock,
  isVariantInStock,
} from '../src/lib/cart-migration.ts'
import { priceCart, parseItems } from '../legacy-api/_lib/cart.ts'
import type { CartLine, Product, ProductVariant } from '../src/types.ts'

test('Phase 6 — Storefront and Product Catalogue Migration (TD-12)', async (t) => {
  await t.test('toProduct derives colors, sizes, and availability from active variants', () => {
    const mockVariants: VariantRow[] = [
      {
        id: 'var-1',
        product_id: 'prod-1',
        color_id: 'col-1',
        size_id: 'siz-1',
        sku: 'PRD00001-NBL-S',
        is_active: true,
        sort_order: 1,
        color: { id: 'col-1', name: 'Navy Blue', code: 'NBL', hex_code: '#000080', is_active: true, created_at: '', updated_at: '' },
        size: { id: 'siz-1', name: 'S', code: 'S', is_active: true, created_at: '', updated_at: '' },
        inventory: [{ variant_id: 'var-1', quantity: 5 }],
        created_at: '2026-11-26T00:00:00Z',
        updated_at: '2026-11-26T00:00:00Z',
      },
      {
        id: 'var-2',
        product_id: 'prod-1',
        color_id: 'col-1',
        size_id: 'siz-2',
        sku: 'PRD00001-NBL-M',
        is_active: true,
        sort_order: 2,
        color: { id: 'col-1', name: 'Navy Blue', code: 'NBL', hex_code: '#000080', is_active: true, created_at: '', updated_at: '' },
        size: { id: 'siz-2', name: 'M', code: 'M', is_active: true, created_at: '', updated_at: '' },
        inventory: [{ variant_id: 'var-2', quantity: 0 }], // Out of stock
        created_at: '2026-11-26T00:00:00Z',
        updated_at: '2026-11-26T00:00:00Z',
      },
      {
        id: 'var-3',
        product_id: 'prod-1',
        color_id: 'col-2',
        size_id: 'siz-3',
        sku: 'PRD00001-IVO-L',
        is_active: true,
        sort_order: 3,
        color: { id: 'col-2', name: 'Ivory', code: 'IVO', hex_code: '#FFFFF0', is_active: true, created_at: '', updated_at: '' },
        size: { id: 'siz-3', name: 'L', code: 'L', is_active: true, created_at: '', updated_at: '' },
        inventory: [{ variant_id: 'var-3', quantity: 8 }],
        created_at: '2026-11-26T00:00:00Z',
        updated_at: '2026-11-26T00:00:00Z',
      },
      {
        id: 'var-inactive',
        product_id: 'prod-1',
        color_id: 'col-3',
        size_id: 'siz-4',
        sku: 'PRD00001-RED-XL',
        is_active: false, // Inactive variant
        sort_order: 4,
        color: { id: 'col-3', name: 'Red', code: 'RED', hex_code: '#FF0000', is_active: true, created_at: '', updated_at: '' },
        size: { id: 'siz-4', name: 'XL', code: 'XL', is_active: true, created_at: '', updated_at: '' },
        inventory: [{ variant_id: 'var-inactive', quantity: 10 }],
        created_at: '2026-11-26T00:00:00Z',
        updated_at: '2026-11-26T00:00:00Z',
      },
    ]

    const row: ProductRow = {
      id: 'prod-1',
      slug: 'classic-silk-kurta',
      product_code: 'PRD00001',
      name: 'Classic Silk Kurta',
      description: 'Elegant silk kurta',
      price: 2999,
      original_price: 3499,
      category: 'men',
      style: 'traditional',
      images: ['/img1.jpg'],
      sizes: ['LegacyS', 'LegacyM'], // Legacy sizes should be overridden by active variants
      colors: ['LegacyColor'], // Legacy colors should be overridden by active variants
      stock: { LegacyS: 0 },
      hsn: '6205',
      is_new: true,
      is_bestseller: false,
      is_trending: true,
      is_active: true,
      sort_order: 1,
      created_at: '2026-11-26T00:00:00Z',
      variants: mockVariants,
    }

    const product = toProduct(row)

    assert.equal(product.id, 'classic-silk-kurta')
    assert.equal(product.productCode, 'PRD00001')
    assert.deepEqual(product.colors, ['Navy Blue', 'Ivory']) // Inactive Red excluded
    assert.deepEqual(product.sizes, ['S', 'M', 'L']) // Inactive XL excluded
    assert.equal(product.available, true) // Has positive stock on S and L
    assert.equal(product.variants?.length, 3) // Inactive variant filtered out
  })

  await t.test('toProduct marks product unavailable if all active variants have zero stock', () => {
    const mockVariants: VariantRow[] = [
      {
        id: 'var-1',
        product_id: 'prod-1',
        color_id: 'col-1',
        size_id: 'siz-1',
        sku: 'PRD00001-NBL-S',
        is_active: true,
        sort_order: 1,
        color: { id: 'col-1', name: 'Navy Blue', code: 'NBL', hex_code: '#000080', is_active: true, created_at: '', updated_at: '' },
        size: { id: 'siz-1', name: 'S', code: 'S', is_active: true, created_at: '', updated_at: '' },
        inventory: [{ variant_id: 'var-1', quantity: 0 }],
        created_at: '2026-11-26T00:00:00Z',
        updated_at: '2026-11-26T00:00:00Z',
      },
    ]

    const row: ProductRow = {
      id: 'prod-1',
      slug: 'classic-silk-kurta',
      name: 'Classic Silk Kurta',
      description: 'Elegant silk kurta',
      price: 2999,
      original_price: null,
      category: 'men',
      style: 'traditional',
      images: ['/img1.jpg'],
      sizes: [],
      colors: [],
      stock: {},
      hsn: null,
      is_new: false,
      is_bestseller: false,
      is_trending: false,
      is_active: true,
      sort_order: 1,
      created_at: '2026-11-26T00:00:00Z',
      variants: mockVariants,
    }

    const product = toProduct(row)
    assert.equal(product.available, false)
  })

  await t.test('variant selection resolution prevents unoffered Cartesian combinations', () => {
    // Navy Blue only offered in S and M
    // Ivory only offered in L
    const variants: ProductVariant[] = [
      {
        id: 'var-nbl-s',
        productId: 'prod-1',
        colorId: 'col-nbl',
        sizeId: 'siz-s',
        sku: 'PRD00001-NBL-S',
        isActive: true,
        sortOrder: 1,
        color: { id: 'col-nbl', name: 'Navy Blue', code: 'NBL', hexCode: '#000080', isActive: true },
        size: { id: 'siz-s', name: 'S', code: 'S', isActive: true },
        quantity: 5,
      },
      {
        id: 'var-nbl-m',
        productId: 'prod-1',
        colorId: 'col-nbl',
        sizeId: 'siz-m',
        sku: 'PRD00001-NBL-M',
        isActive: true,
        sortOrder: 2,
        color: { id: 'col-nbl', name: 'Navy Blue', code: 'NBL', hexCode: '#000080', isActive: true },
        size: { id: 'siz-m', name: 'M', code: 'M', isActive: true },
        quantity: 0,
      },
      {
        id: 'var-ivo-l',
        productId: 'prod-1',
        colorId: 'col-ivo',
        sizeId: 'siz-l',
        sku: 'PRD00001-IVO-L',
        isActive: true,
        sortOrder: 3,
        color: { id: 'col-ivo', name: 'Ivory', code: 'IVO', hexCode: '#FFFFF0', isActive: true },
        size: { id: 'siz-l', name: 'L', code: 'L', isActive: true },
        quantity: 3,
      },
    ]

    // Domain helper functions (TD-12 12.3 & 12.4)
    const resolved = resolveSelectedVariant(variants, 'Navy Blue', 'S')
    assert.ok(resolved)
    assert.equal(resolved.id, 'var-nbl-s')
    assert.equal(resolved.sku, 'PRD00001-NBL-S')
    assert.equal(isCombinationOffered(variants, 'Navy Blue', 'S'), true)
    assert.equal(isVariantInStock(resolved), true)
    assert.equal(getVariantStock(resolved), 5)

    // Combination NOT offered: Navy Blue with size L (even though L appears in catalogue for Ivory)
    const unoffered = resolveSelectedVariant(variants, 'Navy Blue', 'L')
    assert.equal(unoffered, undefined)
    assert.equal(isCombinationOffered(variants, 'Navy Blue', 'L'), false)
    assert.equal(isVariantInStock(unoffered), false)
    assert.equal(getVariantStock(unoffered), 0)

    // Combination offered but out of stock: Navy Blue with size M
    const outOfStock = resolveSelectedVariant(variants, 'Navy Blue', 'M')
    assert.ok(outOfStock)
    assert.equal(isCombinationOffered(variants, 'Navy Blue', 'M'), true)
    assert.equal(isVariantInStock(outOfStock), false)
    assert.equal(getVariantStock(outOfStock), 0)
  })
})

test('Phase 6 — Cart Architecture and Persistence (TD-13)', async (t) => {
  const catalogProducts: Product[] = [
    {
      id: 'silk-kurta',
      name: 'Silk Kurta',
      description: '',
      price: 2499,
      category: 'men',
      subcategory: 'traditional',
      images: ['/img.jpg'],
      sizes: ['S', 'M'],
      colors: ['Blue'],
      available: true,
      variants: [
        {
          id: 'var-blue-s',
          productId: 'silk-kurta',
          colorId: 'c1',
          sizeId: 's1',
          sku: 'PRD00001-BLU-S',
          isActive: true,
          sortOrder: 1,
          color: { id: 'c1', name: 'Blue', code: 'BLU', hexCode: '#0000FF', isActive: true },
          size: { id: 's1', name: 'S', code: 'S', isActive: true },
          quantity: 10,
        },
        {
          id: 'var-blue-m',
          productId: 'silk-kurta',
          colorId: 'c1',
          sizeId: 's2',
          sku: 'PRD00001-BLU-M',
          isActive: true,
          sortOrder: 2,
          color: { id: 'c1', name: 'Blue', code: 'BLU', hexCode: '#0000FF', isActive: true },
          size: { id: 's2', name: 'M', code: 'M', isActive: true },
          quantity: 5,
        },
      ],
    },
    {
      id: 'ambiguous-kurta',
      name: 'Ambiguous Kurta',
      description: '',
      price: 1999,
      category: 'men',
      subcategory: 'casual',
      images: ['/img.jpg'],
      sizes: ['S'],
      colors: ['Navy', 'Blue'],
      available: true,
      variants: [
        {
          id: 'var-amb-1',
          productId: 'ambiguous-kurta',
          colorId: 'c2',
          sizeId: 's1',
          sku: 'PRD00002-NVY-S',
          isActive: true,
          sortOrder: 1,
          color: { id: 'c2', name: 'Navy', code: 'NVY', hexCode: '#000080', isActive: true },
          size: { id: 's1', name: 'S', code: 'S', isActive: true },
          quantity: 4,
        },
        {
          id: 'var-amb-2',
          productId: 'ambiguous-kurta',
          colorId: 'c3',
          sizeId: 's1',
          sku: 'PRD00002-BLU-S',
          isActive: true,
          sortOrder: 2,
          color: { id: 'c3', name: 'Blue', code: 'BLU', hexCode: '#0000FF', isActive: true },
          size: { id: 's1', name: 'S', code: 'S', isActive: true },
          quantity: 3,
        },
      ],
    },
  ]

  await t.test('migrateCartLines upgrades unambiguous legacy cart lines to variant identity', () => {
    const legacyLines: CartLine[] = [
      {
        key: 'silk-kurta|S|Blue',
        productId: 'silk-kurta',
        name: 'Silk Kurta',
        image: '/img.jpg',
        price: 2499,
        size: 'S',
        color: 'Blue',
        quantity: 2,
      },
    ]

    const { lines, migrated } = migrateCartLines(legacyLines, catalogProducts)
    assert.equal(migrated, true)
    assert.equal(lines.length, 1)
    assert.equal(lines[0].variantId, 'var-blue-s')
    assert.equal(lines[0].sku, 'PRD00001-BLU-S')
    assert.equal(lines[0].key, 'var-blue-s')
  })

  await t.test('migrateCartLines preserves lines that already have variantId', () => {
    const modernLines: CartLine[] = [
      {
        key: 'var-blue-m',
        productId: 'silk-kurta',
        variantId: 'var-blue-m',
        sku: 'PRD00001-BLU-M',
        name: 'Silk Kurta',
        image: '/img.jpg',
        price: 2499,
        size: 'M',
        color: 'Blue',
        quantity: 1,
      },
    ]

    const { lines, migrated } = migrateCartLines(modernLines, catalogProducts)
    assert.equal(migrated, false)
    assert.equal(lines[0].variantId, 'var-blue-m')
    assert.equal(lines[0].key, 'var-blue-m')
  })

  await t.test('migrateCartLines does NOT silently convert ambiguous combinations (TD-13 13.4)', () => {
    // Line has size 'S' but no color specified for ambiguous-kurta (which has both Navy and Blue in size S)
    const ambiguousLines: CartLine[] = [
      {
        key: 'ambiguous-kurta|S|',
        productId: 'ambiguous-kurta',
        name: 'Ambiguous Kurta',
        image: '/img.jpg',
        price: 1999,
        size: 'S',
        quantity: 1,
      },
    ]

    const { lines, migrated } = migrateCartLines(ambiguousLines, catalogProducts)
    assert.equal(migrated, false)
    assert.equal(lines[0].variantId, undefined) // Not arbitrarily assigned
  })

  await t.test('migrateCartLines does NOT convert unoffered combinations', () => {
    // Size XL does not exist for silk-kurta
    const unofferedLines: CartLine[] = [
      {
        key: 'silk-kurta|XL|Blue',
        productId: 'silk-kurta',
        name: 'Silk Kurta',
        image: '/img.jpg',
        price: 2499,
        size: 'XL',
        color: 'Blue',
        quantity: 1,
      },
    ]

    const { lines, migrated } = migrateCartLines(unofferedLines, catalogProducts)
    assert.equal(migrated, false)
    assert.equal(lines[0].variantId, undefined)
  })
})

test('Phase 6 — Backend Cart Validation (TD-13 13.3)', async (t) => {
  // Mock Supabase DB with products, product_variants, colors, sizes, and variant_inventory
  const createMockDb = () => {
    const products = [
      {
        id: 'prod-1',
        slug: 'silk-kurta',
        name: 'Silk Kurta',
        price: 2499,
        images: ['/silk.jpg'],
        sizes: ['S', 'M'],
        colors: ['Navy Blue'],
        stock: {},
        hsn: '6205',
        is_active: true,
      },
      {
        id: 'prod-inactive',
        slug: 'archived-kurta',
        name: 'Archived Kurta',
        price: 999,
        images: ['/arch.jpg'],
        sizes: ['M'],
        colors: ['Black'],
        stock: {},
        hsn: null,
        is_active: false,
      },
    ]

    const variants = [
      {
        id: 'var-101',
        product_id: 'prod-1',
        sku: 'PRD00001-NBL-S',
        is_active: true,
        color: { id: 'c1', name: 'Navy Blue', code: 'NBL' },
        size: { id: 's1', name: 'S', code: 'S' },
        inventory: [{ quantity: 3 }],
      },
      {
        id: 'var-102',
        product_id: 'prod-1',
        sku: 'PRD00001-NBL-M',
        is_active: true,
        color: { id: 'c1', name: 'Navy Blue', code: 'NBL' },
        size: { id: 's2', name: 'M', code: 'M' },
        inventory: [{ quantity: 0 }], // Out of stock
      },
      {
        id: 'var-inactive',
        product_id: 'prod-1',
        sku: 'PRD00001-NBL-L',
        is_active: false, // Inactive variant
        color: { id: 'c1', name: 'Navy Blue', code: 'NBL' },
        size: { id: 's3', name: 'L', code: 'L' },
        inventory: [{ quantity: 10 }],
      },
    ]

    return {
      from: (table: string) => {
        if (table === 'products') {
          return {
            select: () => ({
              in: async (col: string, vals: string[]) => ({
                data: products.filter((p) => vals.includes(p.slug)),
                error: null,
              }),
            }),
          }
        }
        if (table === 'product_variants') {
          return {
            select: () => ({
              or: async () => ({ data: variants, error: null }),
              in: async () => ({ data: variants, error: null }),
            }),
          }
        }
        throw new Error(`Unexpected table: ${table}`)
      },
    } as any
  }

  await t.test('parseItems correctly parses variantId and enforces quantity constraints', () => {
    const raw = [
      { slug: 'silk-kurta', size: 'S', color: 'Navy Blue', quantity: 2, variantId: 'var-101' },
    ]
    const parsed = parseItems(raw)
    assert.equal(parsed.length, 1)
    assert.equal(parsed[0].slug, 'silk-kurta')
    assert.equal(parsed[0].variantId, 'var-101')
    assert.equal(parsed[0].quantity, 2)

    assert.throws(() => parseItems([]), /Your cart is empty/)
    assert.throws(() => parseItems([{ slug: 'silk-kurta', quantity: 0 }]), /Quantity must be between 1 and 10/)
    assert.throws(() => parseItems([{ slug: 'silk-kurta', quantity: 11 }]), /Quantity must be between 1 and 10/)
  })

  await t.test('priceCart successfully validates variant-level inventory and resolves authoritative pricing', async () => {
    const db = createMockDb()
    const { lines, subtotal } = await priceCart(db, [
      { slug: 'silk-kurta', size: 'S', color: 'Navy Blue', quantity: 2, variantId: 'var-101' },
    ])

    assert.equal(lines.length, 1)
    assert.equal(lines[0].product_id, 'prod-1')
    assert.equal(lines[0].variant_id, 'var-101')
    assert.equal(lines[0].sku, 'PRD00001-NBL-S')
    assert.equal(lines[0].price, 2499) // Authoritative price from DB
    assert.equal(lines[0].quantity, 2)
    assert.equal(subtotal, 4998)
  })

  await t.test('priceCart rejects request when variant is out of stock', async () => {
    const db = createMockDb()
    await assert.rejects(
      async () => {
        await priceCart(db, [
          { slug: 'silk-kurta', size: 'M', color: 'Navy Blue', quantity: 1, variantId: 'var-102' },
        ])
      },
      (err: any) => {
        assert.equal(err.status, 409)
        assert.match(err.message, /is sold out/i)
        return true
      },
    )
  })

  await t.test('priceCart rejects request when requested quantity exceeds available variant inventory', async () => {
    const db = createMockDb()
    // var-101 has 3 in stock, request 4
    await assert.rejects(
      async () => {
        await priceCart(db, [
          { slug: 'silk-kurta', size: 'S', color: 'Navy Blue', quantity: 4, variantId: 'var-101' },
        ])
      },
      (err: any) => {
        assert.equal(err.status, 409)
        assert.match(err.message, /Only 3 left/i)
        return true
      },
    )
  })

  await t.test('priceCart prevents overselling across multiple lines referencing the same variant', async () => {
    const db = createMockDb()
    // var-101 has 3 in stock. Two separate lines request 2 each (total 4)
    await assert.rejects(
      async () => {
        await priceCart(db, [
          { slug: 'silk-kurta', size: 'S', color: 'Navy Blue', quantity: 2, variantId: 'var-101' },
          { slug: 'silk-kurta', size: 'S', color: 'Navy Blue', quantity: 2, variantId: 'var-101' },
        ])
      },
      (err: any) => {
        assert.equal(err.status, 409)
        assert.match(err.message, /Only 3 left/i)
        return true
      },
    )
  })

  await t.test('priceCart rejects request when variant is inactive', async () => {
    const db = createMockDb()
    await assert.rejects(
      async () => {
        await priceCart(db, [
          { slug: 'silk-kurta', size: 'L', color: 'Navy Blue', quantity: 1, variantId: 'var-inactive' },
        ])
      },
      (err: any) => {
        assert.equal(err.status, 409)
        assert.match(err.message, /no longer available/i)
        return true
      },
    )
  })

  await t.test('priceCart rejects request when product is inactive', async () => {
    const db = createMockDb()
    await assert.rejects(
      async () => {
        await priceCart(db, [
          { slug: 'archived-kurta', size: 'M', color: 'Black', quantity: 1 },
        ])
      },
      (err: any) => {
        assert.equal(err.status, 409)
        assert.match(err.message, /no longer available/i)
        return true
      },
    )
  })

  await t.test('priceCart resolves unambiguous legacy cart items without variantId', async () => {
    const db = createMockDb()
    const { lines, subtotal } = await priceCart(db, [
      { slug: 'silk-kurta', size: 'S', color: 'Navy Blue', quantity: 1 },
    ])
    assert.equal(lines.length, 1)
    assert.equal(lines[0].variant_id, 'var-101')
    assert.equal(lines[0].sku, 'PRD00001-NBL-S')
    assert.equal(subtotal, 2499)
  })
})
