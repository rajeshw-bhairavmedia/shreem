import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const MIGRATION_PATH = path.resolve(
  process.cwd(),
  'supabase/migrations/20261126000002_product_variants_relational.sql'
)

test('product-variants migration: file existence and schema', async (t) => {
  assert.ok(
    fs.existsSync(MIGRATION_PATH),
    'Migration file 20261126000002_product_variants_relational.sql must exist'
  )
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('adds relational foreign key columns to public.product_variants', () => {
    assert.match(
      sql,
      /alter\s+table\s+public\.product_variants[\s\S]*?add\s+column\s+(if\s+not\s+exists\s+)?color_id\s+uuid\s+references\s+public\.colors\s*\(id\)\s+on\s+delete\s+restrict/i
    )
    assert.match(
      sql,
      /alter\s+table\s+public\.product_variants[\s\S]*?add\s+column\s+(if\s+not\s+exists\s+)?size_id\s+uuid\s+references\s+public\.sizes\s*\(id\)\s+on\s+delete\s+restrict/i
    )
  })

  await t.test('enforces NOT NULL constraints on relational keys', () => {
    assert.match(sql, /alter\s+table\s+public\.product_variants[\s\S]*?alter\s+column\s+color_id\s+set\s+not\s+null/i)
    assert.match(sql, /alter\s+table\s+public\.product_variants[\s\S]*?alter\s+column\s+size_id\s+set\s+not\s+null/i)
  })

  await t.test('enforces exact unique combination constraint on (product_id, color_id, size_id)', () => {
    assert.match(
      sql,
      /constraint\s+product_variants_unique_combination\s+unique\s*\(\s*product_id\s*,\s*color_id\s*,\s*size_id\s*\)/i
    )
  })

  await t.test('enforces global SKU uniqueness constraint', () => {
    assert.match(
      sql,
      /constraint\s+product_variants_sku_key\s+unique\s*\(\s*sku\s*\)/i
    )
  })

  await t.test('enforces canonical SKU format check constraint', () => {
    assert.match(
      sql,
      /check\s*\(\s*sku\s*~\s*'[\^]PRD\[0-9\]\{5,\}-\[A-Z0-9_-\]\{1,20\}-\[A-Z0-9_-\]\{1,20\}\$'\s*\)/i
    )
  })

  await t.test('creates foreign key and indexing structures', () => {
    assert.match(sql, /create\s+index\s+(if\s+not\s+exists\s+)?product_variants_product_id_idx\s+on\s+public\.product_variants\s*\(product_id\)/i)
    assert.match(sql, /create\s+index\s+(if\s+not\s+exists\s+)?product_variants_color_id_idx\s+on\s+public\.product_variants\s*\(color_id\)/i)
    assert.match(sql, /create\s+index\s+(if\s+not\s+exists\s+)?product_variants_size_id_idx\s+on\s+public\.product_variants\s*\(size_id\)/i)
  })
})

test('product-variants migration: triggers and business integrity', async (t) => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('defines variant identity immutability trigger (TD-06 6.5 & TD-17 17.3)', () => {
    assert.match(sql, /create\s+(or\s+replace\s+)?function\s+public\.check_variant_identity_immutable/i)
    assert.match(sql, /create\s+trigger\s+product_variants_check_identity_immutable/i)
  })

  await t.test('defines master data activity validation and authoritative SKU generator trigger on insert (TD-07)', () => {
    assert.match(sql, /create\s+(or\s+replace\s+)?function\s+public\.check_variant_master_data_on_insert/i)
    assert.match(sql, /create\s+trigger\s+product_variants_validate_master_data/i)
    assert.match(sql, /Cannot assign inactive color/i)
    assert.match(sql, /Cannot assign inactive size/i)
  })

  await t.test('defines transactional variant creation RPC function (TD-09 9.2)', () => {
    assert.match(sql, /create\s+(or\s+replace\s+)?function\s+public\.create_product_variant/i)
    assert.match(sql, /p_product_id\s+uuid/i)
    assert.match(sql, /p_color_id\s+uuid/i)
    assert.match(sql, /p_size_id\s+uuid/i)
    assert.match(sql, /grant\s+execute\s+on\s+function\s+public\.create_product_variant\s+to\s+authenticated,\s*service_role/i)
  })

  await t.test('defines referential protection on variant deletion (TD-06 6.5)', () => {
    assert.match(sql, /create\s+(or\s+replace\s+)?function\s+public\.check_variant_deletion/i)
    assert.match(sql, /create\s+trigger\s+product_variants_check_deletion/i)
  })
})

test('product-variants migration: table permissions', async (t) => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('grants appropriate table permissions to roles', () => {
    assert.match(sql, /grant\s+select\s+on\s+public\.product_variants\s+to\s+anon,\s*authenticated,\s*service_role/i)
    assert.match(sql, /grant\s+insert,\s*update,\s*delete\s+on\s+public\.product_variants\s+to\s+authenticated,\s*service_role/i)
  })
})
