import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatProductCode,
  isValidProductCode,
  parseProductCode,
  validateProductCreationPayload,
  PRODUCT_CODE_REGEX,
} from '../legacy-api/_lib/product-code.ts'
import { toProduct, type ProductRow } from '../src/lib/supabase.ts'

test('formatProductCode: canonical generation and padding', async (t) => {
  await t.test('formats initial sequence values with 5-digit padding', () => {
    assert.equal(formatProductCode(1), 'PRD00001')
    assert.equal(formatProductCode(2), 'PRD00002')
    assert.equal(formatProductCode(42), 'PRD00042')
    assert.equal(formatProductCode(999), 'PRD00999')
    assert.equal(formatProductCode(9999), 'PRD09999')
    assert.equal(formatProductCode(99999), 'PRD99999')
  })

  await t.test('formats large sequence numbers without truncation', () => {
    assert.equal(formatProductCode(100000), 'PRD100000')
    assert.equal(formatProductCode(999999), 'PRD999999')
    assert.equal(formatProductCode(1000000), 'PRD1000000')
  })

  await t.test('supports bigint input', () => {
    assert.equal(formatProductCode(1n), 'PRD00001')
    assert.equal(formatProductCode(123456n), 'PRD123456')
  })

  await t.test('throws for non-positive or invalid input', () => {
    assert.throws(() => formatProductCode(0), /Must be a positive integer/)
    assert.throws(() => formatProductCode(-1), /Must be a positive integer/)
    assert.throws(() => formatProductCode(NaN), /Must be a positive integer/)
    assert.throws(() => formatProductCode(Infinity), /Must be a positive integer/)
  })
})

test('isValidProductCode: format validation', async (t) => {
  await t.test('accepts valid Product Codes', () => {
    assert.ok(isValidProductCode('PRD00001'))
    assert.ok(isValidProductCode('PRD00042'))
    assert.ok(isValidProductCode('PRD99999'))
    assert.ok(isValidProductCode('PRD100000'))
    assert.ok(isValidProductCode('PRD99999999'))
  })

  await t.test('rejects lowercase, invalid prefixes, and malformed strings', () => {
    assert.equal(isValidProductCode('prd00001'), false, 'lowercase prefix must be rejected')
    assert.equal(isValidProductCode('PRD01'), false, 'less than 5 digits must be rejected')
    assert.equal(isValidProductCode('PRD0001'), false, '4 digits must be rejected')
    assert.equal(isValidProductCode('PRD-00001'), false, 'hyphens not permitted in Product Code')
    assert.equal(isValidProductCode('SL-PRD00001'), false, 'non-standard prefix rejected')
    assert.equal(isValidProductCode('PRD00001-NBL-M'), false, 'variant SKU is not a product code')
    assert.equal(isValidProductCode('PRD00001A'), false, 'trailing letters rejected')
    assert.equal(isValidProductCode(''), false, 'empty string rejected')
    assert.equal(isValidProductCode(null), false, 'null rejected')
    assert.equal(isValidProductCode(undefined), false, 'undefined rejected')
    assert.equal(isValidProductCode(12345), false, 'numbers rejected')
  })
})

test('parseProductCode: extract sequence number', async (t) => {
  await t.test('correctly parses sequence values', () => {
    assert.equal(parseProductCode('PRD00001'), 1)
    assert.equal(parseProductCode('PRD00042'), 42)
    assert.equal(parseProductCode('PRD99999'), 99999)
    assert.equal(parseProductCode('PRD100000'), 100000)
  })

  await t.test('throws for invalid Product Code format', () => {
    assert.throws(() => parseProductCode('INVALID'), /Invalid product code format/)
    assert.throws(() => parseProductCode('prd00001'), /Invalid product code format/)
  })
})

test('validateProductCreationPayload: rejection of client-supplied Product Code', async (t) => {
  await t.test('passes when payload does not contain product code', () => {
    assert.doesNotThrow(() => validateProductCreationPayload({ name: 'Kurta', price: 2999 }))
    assert.doesNotThrow(() => validateProductCreationPayload({ slug: 'kurta', product_code: undefined }))
    assert.doesNotThrow(() => validateProductCreationPayload({ slug: 'kurta', product_code: null }))
  })

  await t.test('throws when client attempts to supply product_code', () => {
    assert.throws(
      () => validateProductCreationPayload({ name: 'Kurta', product_code: 'PRD00001' }),
      /Client-provided Product Codes are not accepted/
    )
  })

  await t.test('throws when client attempts to supply camelCase productCode', () => {
    assert.throws(
      () => validateProductCreationPayload({ name: 'Kurta', productCode: 'PRD00001' }),
      /Client-provided Product Codes are not accepted/
    )
  })
})

test('concurrency and uniqueness guarantees simulation', async (t) => {
  await t.test('simulated sequence generates 1000 strictly unique, collision-free codes', () => {
    let sequenceCounter = 0
    const nextVal = () => ++sequenceCounter

    const generatedCodes = new Set<string>()
    const count = 1000

    for (let i = 0; i < count; i++) {
      const seq = nextVal()
      const code = formatProductCode(seq)
      assert.ok(!generatedCodes.has(code), `Duplicate Product Code detected: ${code}`)
      generatedCodes.add(code)
      assert.match(code, PRODUCT_CODE_REGEX)
    }

    assert.equal(generatedCodes.size, count)
    assert.equal(formatProductCode(1), 'PRD00001')
    assert.equal(formatProductCode(count), 'PRD01000')
  })
})

test('product immutability invariant simulation', async (t) => {
  // Simulates database trigger behavior on update
  function simulateUpdateTrigger(oldRow: { product_code: string; name: string }, newRow: { product_code?: string; name: string }) {
    const effectiveNewProductCode = newRow.product_code ?? oldRow.product_code
    if (effectiveNewProductCode !== oldRow.product_code) {
      throw new Error('product_code is immutable and cannot be modified after product creation')
    }
    return { ...oldRow, ...newRow, product_code: effectiveNewProductCode }
  }

  await t.test('allows updating name, price, description while keeping product_code unchanged', () => {
    const product = { product_code: 'PRD00001', name: 'Cotton Shirt' }
    const updated = simulateUpdateTrigger(product, { name: 'Pure Cotton Shirt' })
    assert.equal(updated.name, 'Pure Cotton Shirt')
    assert.equal(updated.product_code, 'PRD00001')
  })

  await t.test('rejects any attempt to modify product_code', () => {
    const product = { product_code: 'PRD00001', name: 'Cotton Shirt' }
    assert.throws(
      () => simulateUpdateTrigger(product, { name: 'Cotton Shirt', product_code: 'PRD00002' }),
      /product_code is immutable/
    )
  })
})

test('toProduct: frontend mapping and backward compatibility', async (t) => {
  await t.test('maps product_code to productCode', () => {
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
      sizes: ['M', 'L'],
      colors: ['Navy'],
      stock: { M: 5, L: 2 },
      hsn: null,
      is_new: true,
      is_bestseller: false,
      is_trending: false,
      is_active: true,
      sort_order: 0,
      created_at: new Date().toISOString(),
    }

    const product = toProduct(row)
    assert.equal(product.id, 'cotton-shirt')
    assert.equal(product.productCode, 'PRD00001')
    assert.equal(product.name, 'Cotton Shirt')
  })

  await t.test('handles legacy product without product_code gracefully', () => {
    const row: ProductRow = {
      id: 'uuid-legacy',
      slug: 'legacy-kurta',
      name: 'Legacy Kurta',
      description: '',
      price: 999,
      original_price: null,
      category: 'women',
      style: null,
      images: [],
      sizes: [],
      colors: [],
      stock: {},
      hsn: null,
      is_new: false,
      is_bestseller: false,
      is_trending: false,
      is_active: true,
      sort_order: 0,
      created_at: new Date().toISOString(),
    }

    const product = toProduct(row)
    assert.equal(product.id, 'legacy-kurta')
    assert.equal(product.productCode, undefined)
  })
})
