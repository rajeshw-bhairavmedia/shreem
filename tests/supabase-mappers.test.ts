import assert from 'node:assert/strict'
import test from 'node:test'
import { toColor, toProduct, toSize, toVariant, type ColorRow, type ProductRow, type SizeRow, type VariantRow } from '../src/lib/supabase.js'

test('Frontend Supabase mappers (toColor, toSize, toVariant, toProduct)', async (t) => {
  await t.test('toColor and toSize map master rows', () => {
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
    assert.equal(size.code, 'FS')
    assert.equal(size.isActive, true)
  })

  await t.test('toVariant maps relational variant row', () => {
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
    assert.equal(domain.sku, 'PRD00001-NBL-M')
    assert.equal(domain.color?.name, 'Navy Blue')
    assert.equal(domain.size?.code, 'M')
  })

  await t.test('toProduct maps product_code and normalized variants', () => {
    const row: ProductRow = {
      id: 'uuid-1',
      product_code: 'PRD00001',
      slug: 'cotton-shirt',
      name: 'Cotton Shirt',
      description: 'Comfortable shirt',
      price: 1999,
      original_price: null,
      category: 'men',
      style: 'casual',
      images: ['/shirt.jpg'],
      hsn: null,
      is_new: true,
      is_bestseller: false,
      is_trending: false,
      is_active: true,
      sort_order: 0,
      created_at: new Date().toISOString(),
      variants: [
        {
          id: 'v1',
          product_id: 'uuid-1',
          sku: 'PRD00001-NBL-M',
          color_id: 'c1',
          size_id: 's1',
          is_active: true,
          sort_order: 1,
          color: { id: 'c1', name: 'Navy Blue', code: 'NBL', hex_code: '#000080', is_active: true },
          size: { id: 's1', name: 'M', code: 'M', is_active: true },
          inventory: { id: 'inv1', variant_id: 'v1', quantity: 5, created_at: '', updated_at: '' },
        },
      ],
    }

    const product = toProduct(row)
    assert.equal(product.id, 'cotton-shirt')
    assert.equal(product.productCode, 'PRD00001')
    assert.equal(product.available, true)
    assert.deepEqual(product.colors, ['Navy Blue'])
    assert.deepEqual(product.sizes, ['M'])
  })
})
