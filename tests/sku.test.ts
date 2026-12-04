import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BRAND_PREFIX,
  COLOR_DICTIONARY,
  generateSku,
  isValidSku,
  MAX_COLLISION_RETRIES,
  MAX_SKU_LENGTH,
  normalizeColorCode,
  normalizeProductPrefix,
  normalizeSizeCode,
} from '../legacy-api/_lib/sku.ts'

test('normalizeProductPrefix', async (t) => {
  await t.test('normalizes standard hyphenated slugs to first 8 alphanumeric chars', () => {
    assert.strictEqual(normalizeProductPrefix('ivory-chiffon-saree'), 'IVORYCHI')
    assert.strictEqual(normalizeProductPrefix('royal-blue-silk-anarkali'), 'ROYALBLU')
    assert.strictEqual(normalizeProductPrefix('olive-banarasi-lehenga'), 'OLIVEBAN')
  })

  await t.test('preserves slugs shorter than 8 characters', () => {
    assert.strictEqual(normalizeProductPrefix('kurti'), 'KURTI')
    assert.strictEqual(normalizeProductPrefix('saree'), 'SAREE')
    assert.strictEqual(normalizeProductPrefix('top'), 'TOP')
  })

  await t.test('truncates slugs longer than 8 characters', () => {
    assert.strictEqual(normalizeProductPrefix('verylongslugforproduct'), 'VERYLONG')
  })

  await t.test('falls back to PROD if slug contains no alphanumeric characters', () => {
    assert.strictEqual(normalizeProductPrefix('---'), 'PROD')
    assert.strictEqual(normalizeProductPrefix('!@#$%^&*()'), 'PROD')
    assert.strictEqual(normalizeProductPrefix(''), 'PROD')
  })

  await t.test('throws for non-string input', () => {
    // @ts-expect-error test invalid input
    assert.throws(() => normalizeProductPrefix(null), /must be a string/)
  })
})

test('normalizeColorCode', async (t) => {
  await t.test('maps all dictionary colors correctly', () => {
    for (const [colorName, expectedCode] of Object.entries(COLOR_DICTIONARY)) {
      assert.strictEqual(normalizeColorCode(colorName), expectedCode)
    }
  })

  await t.test('handles case-insensitivity and whitespace normalization', () => {
    assert.strictEqual(normalizeColorCode('Royal Blue'), 'RBL')
    assert.strictEqual(normalizeColorCode('royal blue'), 'RBL')
    assert.strictEqual(normalizeColorCode('ROYAL BLUE'), 'RBL')
    assert.strictEqual(normalizeColorCode('  royal   blue  '), 'RBL')
    assert.strictEqual(normalizeColorCode('royal-blue'), 'RBL')
    assert.strictEqual(normalizeColorCode('royal_blue'), 'RBL')
    assert.strictEqual(normalizeColorCode('Ivory'), 'IVO')
    assert.strictEqual(normalizeColorCode('ivory'), 'IVO')
    assert.strictEqual(normalizeColorCode(' Olive '), 'OLV')
  })

  await t.test('falls back to first 3 alphanumeric characters for unlisted colors', () => {
    assert.strictEqual(normalizeColorCode('Burgundy'), 'BUR')
    assert.strictEqual(normalizeColorCode('Turquoise'), 'TUR')
    assert.strictEqual(normalizeColorCode('Lavender'), 'LAV')
    assert.strictEqual(normalizeColorCode('Cyan'), 'CYA')
  })

  await t.test('returns STD when color is null or undefined', () => {
    assert.strictEqual(normalizeColorCode(null), 'STD')
    assert.strictEqual(normalizeColorCode(undefined), 'STD')
    assert.strictEqual(normalizeColorCode(), 'STD')
  })

  await t.test('rejects empty strings or strings with no alphanumeric characters', () => {
    assert.throws(() => normalizeColorCode(''), /cannot be an empty string/)
    assert.throws(() => normalizeColorCode('   '), /cannot be an empty string/)
    assert.throws(() => normalizeColorCode('---'), /no valid alphanumeric characters/)
  })
})

test('normalizeSizeCode', async (t) => {
  await t.test('handles standard clothing sizes', () => {
    assert.strictEqual(normalizeSizeCode('XS'), 'XS')
    assert.strictEqual(normalizeSizeCode('S'), 'S')
    assert.strictEqual(normalizeSizeCode('M'), 'M')
    assert.strictEqual(normalizeSizeCode('L'), 'L')
    assert.strictEqual(normalizeSizeCode('XL'), 'XL')
    assert.strictEqual(normalizeSizeCode('XXL'), 'XXL')
    assert.strictEqual(normalizeSizeCode('3XL'), '3XL')
    assert.strictEqual(normalizeSizeCode('4XL'), '4XL')
  })

  await t.test('normalizes Free Size aliases to FS', () => {
    assert.strictEqual(normalizeSizeCode('Free Size'), 'FS')
    assert.strictEqual(normalizeSizeCode('free size'), 'FS')
    assert.strictEqual(normalizeSizeCode('FREESIZE'), 'FS')
    assert.strictEqual(normalizeSizeCode('FREE'), 'FS')
    assert.strictEqual(normalizeSizeCode('Free-Size'), 'FS')
    assert.strictEqual(normalizeSizeCode('FS'), 'FS')
  })

  await t.test('normalizes One Size aliases to OS', () => {
    assert.strictEqual(normalizeSizeCode('One Size'), 'OS')
    assert.strictEqual(normalizeSizeCode('ONESIZE'), 'OS')
    assert.strictEqual(normalizeSizeCode('ONE'), 'OS')
    assert.strictEqual(normalizeSizeCode('OS'), 'OS')
  })

  await t.test('returns OS when size is null or undefined (unsized product)', () => {
    assert.strictEqual(normalizeSizeCode(null), 'OS')
    assert.strictEqual(normalizeSizeCode(undefined), 'OS')
    assert.strictEqual(normalizeSizeCode(), 'OS')
  })

  await t.test('preserves up to 6 alphanumeric characters for other sizes', () => {
    assert.strictEqual(normalizeSizeCode('32'), '32')
    assert.strictEqual(normalizeSizeCode('34B'), '34B')
    assert.strictEqual(normalizeSizeCode('CUSTOMSIZE'), 'CUSTOM')
  })

  await t.test('rejects empty strings or strings with no alphanumeric characters', () => {
    assert.throws(() => normalizeSizeCode(''), /cannot be an empty string/)
    assert.throws(() => normalizeSizeCode('   '), /cannot be an empty string/)
    assert.throws(() => normalizeSizeCode('---'), /no valid alphanumeric characters/)
  })
})

test('isValidSku', () => {
  assert.strictEqual(isValidSku('SL-IVORYCHI-IVO-M'), true)
  assert.strictEqual(isValidSku('SL-ROYALBLU-RBL-XXL-01'), true)
  assert.strictEqual(isValidSku('SL-PROD-STD-OS'), true)
  assert.strictEqual(isValidSku('A-B-C'), true)

  assert.strictEqual(isValidSku(''), false)
  assert.strictEqual(isValidSku('AB'), false) // < 3 chars
  assert.strictEqual(isValidSku('a-b-c'), false) // lowercase
  assert.strictEqual(isValidSku('SL--IVO-M'), false) // consecutive hyphens
  assert.strictEqual(isValidSku('-SL-IVO-M'), false) // leading hyphen
  assert.strictEqual(isValidSku('SL-IVO-M-'), false) // trailing hyphen
  assert.strictEqual(isValidSku('SL_IVO_M'), false) // underscores not allowed
  assert.strictEqual(isValidSku('A'.repeat(51)), false) // > 50 chars
})

test('generateSku', async (t) => {
  await t.test('generates expected base SKUs matching tech plan examples', () => {
    assert.strictEqual(
      generateSku({ productSlug: 'ivory-chiffon-saree', color: 'Ivory', size: 'M' }),
      'SL-IVORYCHI-IVO-M'
    )
    assert.strictEqual(
      generateSku({ productSlug: 'royal-blue-silk-anarkali', color: 'Royal Blue', size: 'XXL' }),
      'SL-ROYALBLU-RBL-XXL'
    )
    assert.strictEqual(
      generateSku({ productSlug: 'olive-banarasi-lehenga', color: 'Olive', size: 'Free Size' }),
      'SL-OLIVEBAN-OLV-FS'
    )
    assert.strictEqual(
      generateSku({ productSlug: 'kurti', color: 'Red', size: 'S' }),
      'SL-KURTI-RED-S'
    )
  })

  await t.test('generates expected SKU for uncolored and unsized products', () => {
    assert.strictEqual(
      generateSku({ productSlug: 'handbag', color: null, size: null }),
      'SL-HANDBAG-STD-OS'
    )
    assert.strictEqual(
      generateSku({ productSlug: 'silk-scarf' }),
      'SL-SILKSCAR-STD-OS'
    )
  })

  await t.test('generates collision candidate sequence', () => {
    const params = { productSlug: 'royal-blue-suit', color: 'Royal Blue', size: 'M' }
    assert.strictEqual(generateSku(params, 0), 'SL-ROYALBLU-RBL-M')
    assert.strictEqual(generateSku(params, 1), 'SL-ROYALBLU-RBL-M-01')
    assert.strictEqual(generateSku(params, 2), 'SL-ROYALBLU-RBL-M-02')
    assert.strictEqual(generateSku(params, 99), 'SL-ROYALBLU-RBL-M-99')
  })

  await t.test('throws when collision attempt is negative or exceeds maximum', () => {
    const params = { productSlug: 'royal-blue-suit', color: 'Royal Blue', size: 'M' }
    assert.throws(() => generateSku(params, -1), /non-negative integer/)
    assert.throws(() => generateSku(params, 1.5), /non-negative integer/)
    assert.throws(() => generateSku(params, 100), /retry limit.*exceeded/)
  })

  await t.test('guarantees SKU length constraint (<= 50 chars)', () => {
    const sku = generateSku(
      { productSlug: 'maximum-length-product-slug-test', color: 'Burgundy', size: 'CUSTOMSIZE' },
      MAX_COLLISION_RETRIES
    )
    assert.ok(sku.length <= MAX_SKU_LENGTH)
    assert.ok(isValidSku(sku))
  })
})
