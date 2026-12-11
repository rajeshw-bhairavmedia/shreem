import test from 'node:test'
import assert from 'node:assert/strict'
import {
  constructSku,
  parseSku,
  isValidCanonicalSku,
  isValidSku,
  CANONICAL_SKU_REGEX,
} from '../legacy-api/_lib/sku.ts'

test('SKU Architecture & Generation (TD-07)', async (t) => {
  await t.test('constructs authoritative canonical SKU format: PRODUCT_CODE-COLOR_CODE-SIZE_CODE', () => {
    assert.strictEqual(constructSku('PRD00001', 'NBL', 'M'), 'PRD00001-NBL-M')
    assert.strictEqual(constructSku('PRD00002', 'IVO', 'L'), 'PRD00002-IVO-L')
    assert.strictEqual(constructSku('PRD00042', 'RBL', 'FS'), 'PRD00042-RBL-FS')
    assert.strictEqual(constructSku('PRD100000', 'BLK', 'OS'), 'PRD100000-BLK-OS')
    assert.strictEqual(constructSku('PRD00015', 'OLV', '3XL'), 'PRD00015-OLV-3XL')
  })

  await t.test('rejects missing or invalid Product Code', () => {
    // @ts-expect-error test invalid input
    assert.throws(() => constructSku(null, 'NBL', 'M'), /Product Code is required/)
    assert.throws(() => constructSku('', 'NBL', 'M'), /Product Code is required/)
    assert.throws(() => constructSku('INVALID', 'NBL', 'M'), /Invalid Product Code format/)
    assert.throws(() => constructSku('PRD123', 'NBL', 'M'), /Invalid Product Code format/) // < 5 digits
    assert.throws(() => constructSku('prd00001', 'NBL', 'M'), /Invalid Product Code format/) // lowercase
  })

  await t.test('rejects missing or invalid Color Code', () => {
    // @ts-expect-error test invalid input
    assert.throws(() => constructSku('PRD00001', null, 'M'), /Color Code is required/)
    assert.throws(() => constructSku('PRD00001', '', 'M'), /Color Code is required/)
    assert.throws(() => constructSku('PRD00001', 'navy blue', 'M'), /Invalid Color Code format/) // lowercase/spaces
    assert.throws(() => constructSku('PRD00001', '#000080', 'M'), /Invalid Color Code format/) // hex instead of code
    assert.throws(() => constructSku('PRD00001', 'A'.repeat(21), 'M'), /Invalid Color Code format/) // > 20 chars
  })

  await t.test('rejects missing or invalid Size Code', () => {
    // @ts-expect-error test invalid input
    assert.throws(() => constructSku('PRD00001', 'NBL', null), /Size Code is required/)
    assert.throws(() => constructSku('PRD00001', 'NBL', ''), /Size Code is required/)
    assert.throws(() => constructSku('PRD00001', 'NBL', 'medium size'), /Invalid Size Code format/) // spaces
    assert.throws(() => constructSku('PRD00001', 'NBL', 'A'.repeat(21)), /Invalid Size Code format/) // > 20 chars
  })

  await t.test('parses canonical SKU into constituent components', () => {
    const parsed = parseSku('PRD00001-NBL-M')
    assert.strictEqual(parsed.productCode, 'PRD00001')
    assert.strictEqual(parsed.colorCode, 'NBL')
    assert.strictEqual(parsed.sizeCode, 'M')

    const parsedLarge = parseSku('PRD99999-ROYAL_BLU-FREE_SIZE')
    assert.strictEqual(parsedLarge.productCode, 'PRD99999')
    assert.strictEqual(parsedLarge.colorCode, 'ROYAL_BLU')
    assert.strictEqual(parsedLarge.sizeCode, 'FREE_SIZE')
  })

  await t.test('parseSku throws on invalid canonical SKU', () => {
    assert.throws(() => parseSku('SL-KURTI-RED-S'), /Invalid canonical SKU format/)
    assert.throws(() => parseSku('INVALID-SKU'), /Invalid canonical SKU format/)
    // @ts-expect-error test invalid input
    assert.throws(() => parseSku(12345), /SKU must be a string/)
  })

  await t.test('isValidCanonicalSku format validation', () => {
    assert.strictEqual(isValidCanonicalSku('PRD00001-NBL-M'), true)
    assert.strictEqual(isValidCanonicalSku('PRD00002-IVO-FS'), true)
    assert.strictEqual(isValidCanonicalSku('PRD00003-BLK-OS'), true)

    assert.strictEqual(isValidCanonicalSku('SL-KURTI-RED-S'), false)
    assert.strictEqual(isValidCanonicalSku('PRD01-NBL-M'), false)
    assert.strictEqual(isValidCanonicalSku('prd00001-NBL-M'), false)
    assert.strictEqual(isValidCanonicalSku('PRD00001-nbl-M'), false)
    assert.strictEqual(isValidCanonicalSku(''), false)
    assert.strictEqual(isValidCanonicalSku(null), false)
  })

  await t.test('preserves immutability requirements: code changes do not alter existing SKU strings', () => {
    const originalSku = constructSku('PRD00001', 'NBL', 'M')
    const parsed = parseSku(originalSku)
    assert.strictEqual(parsed.productCode, 'PRD00001')
    assert.strictEqual(parsed.colorCode, 'NBL')
    assert.strictEqual(parsed.sizeCode, 'M')
    // Changing an independent variable does not mutate the frozen SKU string
    const newColorCode = 'NAV'
    assert.strictEqual(originalSku, 'PRD00001-NBL-M')
    assert.notStrictEqual(originalSku, constructSku('PRD00001', newColorCode, 'M'))
  })
})
