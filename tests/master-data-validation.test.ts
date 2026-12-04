import test from 'node:test'
import assert from 'node:assert/strict'
import {
  validateColorPayload,
  validateSizePayload,
  resolveSizeAlias,
  CANONICAL_SIZES,
  SIZE_ALIAS_MAP,
} from '../legacy-api/_lib/master-data.ts'
import { HttpError } from '../legacy-api/_lib/http.ts'

test('validateColorPayload: valid inputs and normalization', async (t) => {
  await t.test('accepts valid color payload and normalizes code and hex', () => {
    const res = validateColorPayload({
      name: '  Navy Blue  ',
      code: '  nbl  ',
      hex_code: '  #000080  ',
      is_active: true,
    })

    assert.equal(res.name, 'Navy Blue')
    assert.equal(res.code, 'NBL')
    assert.equal(res.hex_code, '#000080')
    assert.equal(res.is_active, true)
  })

  await t.test('accepts camelCase hexCode and isActive', () => {
    const res = validateColorPayload({
      name: 'Olive',
      code: 'OLV',
      hexCode: '#808000',
      isActive: false,
    })

    assert.equal(res.name, 'Olive')
    assert.equal(res.code, 'OLV')
    assert.equal(res.hex_code, '#808000')
    assert.equal(res.is_active, false)
  })

  await t.test('defaults is_active to true when omitted', () => {
    const res = validateColorPayload({
      name: 'Ivory',
      code: 'IVO',
      hex_code: '#FFFFF0',
    })

    assert.equal(res.is_active, true)
  })
})

test('validateColorPayload: rejection of invalid inputs', async (t) => {
  await t.test('rejects non-object or null body', () => {
    assert.throws(() => validateColorPayload(null), HttpError)
    assert.throws(() => validateColorPayload('string'), HttpError)
  })

  await t.test('rejects empty or missing name', () => {
    assert.throws(() => validateColorPayload({ code: 'RED', hex_code: '#FF0000' }), HttpError)
    assert.throws(() => validateColorPayload({ name: '   ', code: 'RED', hex_code: '#FF0000' }), HttpError)
  })

  await t.test('rejects empty, missing, or malformed color code', () => {
    assert.throws(() => validateColorPayload({ name: 'Red', hex_code: '#FF0000' }), HttpError)
    assert.throws(() => validateColorPayload({ name: 'Red', code: '', hex_code: '#FF0000' }), HttpError)
    assert.throws(() => validateColorPayload({ name: 'Red', code: 'INVALID COLOR CODE TOO LONG 123456789012345', hex_code: '#FF0000' }), HttpError)
    assert.throws(() => validateColorPayload({ name: 'Red', code: 'RE@D', hex_code: '#FF0000' }), HttpError)
  })

  await t.test('rejects missing or malformed HEX codes', () => {
    assert.throws(() => validateColorPayload({ name: 'Red', code: 'RED' }), HttpError)
    assert.throws(() => validateColorPayload({ name: 'Red', code: 'RED', hex_code: 'red' }), HttpError)
    assert.throws(() => validateColorPayload({ name: 'Red', code: 'RED', hex_code: '#FFF' }), HttpError)
    assert.throws(() => validateColorPayload({ name: 'Red', code: 'RED', hex_code: '#12345' }), HttpError)
    assert.throws(() => validateColorPayload({ name: 'Red', code: 'RED', hex_code: '#GGGGGG' }), HttpError)
  })

  await t.test('rejects non-boolean is_active', () => {
    assert.throws(
      () => validateColorPayload({ name: 'Red', code: 'RED', hex_code: '#FF0000', is_active: 'yes' }),
      HttpError
    )
  })
})

test('validateSizePayload: valid inputs and normalization', async (t) => {
  await t.test('accepts valid size payload and normalizes code', () => {
    const res = validateSizePayload({
      name: '  Extra Large  ',
      code: '  xl  ',
      is_active: true,
    })

    assert.equal(res.name, 'Extra Large')
    assert.equal(res.code, 'XL')
    assert.equal(res.is_active, true)
  })

  await t.test('defaults is_active to true when omitted', () => {
    const res = validateSizePayload({
      name: 'Free Size',
      code: 'FS',
    })

    assert.equal(res.name, 'Free Size')
    assert.equal(res.code, 'FS')
    assert.equal(res.is_active, true)
  })
})

test('validateSizePayload: rejection of invalid inputs', async (t) => {
  await t.test('rejects non-object or null body', () => {
    assert.throws(() => validateSizePayload(null), HttpError)
    assert.throws(() => validateSizePayload('string'), HttpError)
  })

  await t.test('rejects empty or missing name', () => {
    assert.throws(() => validateSizePayload({ code: 'XL' }), HttpError)
    assert.throws(() => validateSizePayload({ name: '   ', code: 'XL' }), HttpError)
  })

  await t.test('rejects empty, missing, or malformed size code', () => {
    assert.throws(() => validateSizePayload({ name: 'Large' }), HttpError)
    assert.throws(() => validateSizePayload({ name: 'Large', code: '' }), HttpError)
    assert.throws(() => validateSizePayload({ name: 'Large', code: 'TOO_LONG_SIZE_CODE_EXCEEDING_LIMIT_12345' }), HttpError)
    assert.throws(() => validateSizePayload({ name: 'Large', code: 'L!G' }), HttpError)
  })

  await t.test('rejects non-boolean is_active', () => {
    assert.throws(() => validateSizePayload({ name: 'Large', code: 'L', is_active: 'true' }), HttpError)
  })
})

test('resolveSizeAlias: canonical resolution and distinction (TD-05 5.4)', async (t) => {
  await t.test('resolves Free Size aliases to canonical Free Size (FS)', () => {
    const aliases = ['Free', 'free', 'Free Size', 'FREE SIZE', 'freesize', 'FS', 'fs']
    for (const alias of aliases) {
      const resolved = resolveSizeAlias(alias)
      assert.equal(resolved.name, 'Free Size')
      assert.equal(resolved.code, 'FS')
    }
  })

  await t.test('resolves One Size aliases to canonical One Size (OS)', () => {
    const aliases = ['One Size', 'one size', 'ONESIZE', 'onesize', 'OS', 'os']
    for (const alias of aliases) {
      const resolved = resolveSizeAlias(alias)
      assert.equal(resolved.name, 'One Size')
      assert.equal(resolved.code, 'OS')
    }
  })

  await t.test('guarantees FS and OS remain distinct and non-interchangeable (TD-05 5.4)', () => {
    const fsResolved = resolveSizeAlias('FS')
    const osResolved = resolveSizeAlias('OS')

    assert.notEqual(fsResolved.code, osResolved.code, 'FS and OS codes must never be equal')
    assert.notEqual(fsResolved.name, osResolved.name, 'FS and OS names must never be equal')
  })

  await t.test('resolves standard clothing size aliases', () => {
    assert.deepEqual(resolveSizeAlias('xs'), { name: 'XS', code: 'XS' })
    assert.deepEqual(resolveSizeAlias('Extra Small'), { name: 'XS', code: 'XS' })
    assert.deepEqual(resolveSizeAlias('s'), { name: 'S', code: 'S' })
    assert.deepEqual(resolveSizeAlias('Small'), { name: 'S', code: 'S' })
    assert.deepEqual(resolveSizeAlias('m'), { name: 'M', code: 'M' })
    assert.deepEqual(resolveSizeAlias('Medium'), { name: 'M', code: 'M' })
    assert.deepEqual(resolveSizeAlias('l'), { name: 'L', code: 'L' })
    assert.deepEqual(resolveSizeAlias('Large'), { name: 'L', code: 'L' })
    assert.deepEqual(resolveSizeAlias('xl'), { name: 'XL', code: 'XL' })
    assert.deepEqual(resolveSizeAlias('Extra Large'), { name: 'XL', code: 'XL' })
    assert.deepEqual(resolveSizeAlias('xxl'), { name: 'XXL', code: 'XXL' })
    assert.deepEqual(resolveSizeAlias('2xl'), { name: 'XXL', code: 'XXL' })
    assert.deepEqual(resolveSizeAlias('3xl'), { name: '3XL', code: '3XL' })
    assert.deepEqual(resolveSizeAlias('xxxl'), { name: '3XL', code: '3XL' })
  })

  await t.test('throws HttpError 400 for unknown or invalid sizes (no silent fallback)', () => {
    assert.throws(() => resolveSizeAlias('Custom Fit'), (err: unknown) => {
      return err instanceof HttpError && err.status === 400 && err.message.includes('Unrecognized size')
    })

    assert.throws(() => resolveSizeAlias('Huge'), HttpError)
    assert.throws(() => resolveSizeAlias('4XL'), HttpError)
    assert.throws(() => resolveSizeAlias(''), HttpError)
    assert.throws(() => resolveSizeAlias(null), HttpError)
    assert.throws(() => resolveSizeAlias(undefined), HttpError)
  })
})
