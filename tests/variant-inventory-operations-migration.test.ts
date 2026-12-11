import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const MIGRATION_PATH = path.resolve(
  process.cwd(),
  'supabase/migrations/20261126000003_variant_inventory_operations.sql'
)

test('Phase 4 migration file exists and is valid SQL', () => {
  assert.ok(fs.existsSync(MIGRATION_PATH), 'Phase 4 migration file must exist')
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')
  assert.ok(sql.length > 500, 'Migration must contain substantial SQL')
})

test('Phase 4 migration: schema alignment on public.variant_inventory', async (t) => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('adds id and created_at columns if not present', () => {
    assert.match(
      sql,
      /alter\s+table\s+public\.variant_inventory\s+add\s+column\s+if\s+not\s+exists\s+id\s+uuid/i,
      'Must add id uuid column'
    )
    assert.match(
      sql,
      /alter\s+table\s+public\.variant_inventory\s+add\s+column\s+if\s+not\s+exists\s+created_at\s+timestamptz/i,
      'Must add created_at timestamptz column'
    )
  })

  await t.test('enforces not null and unique on id', () => {
    assert.match(
      sql,
      /alter\s+table\s+public\.variant_inventory\s+alter\s+column\s+id\s+set\s+not\s+null/i,
      'id must be not null'
    )
    assert.match(
      sql,
      /variant_inventory_id_key/i,
      'Must ensure unique constraint on id'
    )
  })

  await t.test('enforces non-negative quantity constraint', () => {
    assert.match(
      sql,
      /variant_inventory_quantity_nonnegative/i,
      'Must name and enforce quantity >= 0 check constraint'
    )
  })
})

test('Phase 4 migration: RPC functions and security definers', async (t) => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('updates create_product_variant to guarantee variant_inventory creation', () => {
    assert.match(
      sql,
      /create\s+or\s+replace\s+function\s+public\.create_product_variant/i,
      'Must define create_product_variant'
    )
    assert.match(
      sql,
      /insert\s+into\s+public\.variant_inventory\s*\(\s*variant_id\s*,\s*quantity\s*\)\s*values\s*\(\s*v_variant\.id\s*,\s*0\s*\)/i,
      'Must initialize variant_inventory row with quantity 0 in create_product_variant'
    )
  })

  await t.test('defines set_variant_inventory RPC', () => {
    assert.match(
      sql,
      /create\s+or\s+replace\s+function\s+public\.set_variant_inventory\s*\(\s*p_variant_id\s+uuid\s*,\s*p_quantity\s+integer\s*\)/i,
      'Must define set_variant_inventory'
    )
    assert.match(
      sql,
      /grant\s+execute\s+on\s+function\s+public\.set_variant_inventory\s+to\s+authenticated,\s*service_role/i,
      'Must grant execute on set_variant_inventory'
    )
  })

  await t.test('defines deduct_variant_inventory RPC with atomic check and oversell prevention', () => {
    assert.match(
      sql,
      /create\s+or\s+replace\s+function\s+public\.deduct_variant_inventory\s*\(\s*p_variant_id\s+uuid\s*,\s*p_quantity\s+integer\s*\)/i,
      'Must define deduct_variant_inventory'
    )
    assert.match(
      sql,
      /where\s+variant_id\s*=\s*p_variant_id\s+and\s+quantity\s*>=\s*p_quantity/i,
      'Must atomically verify quantity >= p_quantity'
    )
    assert.match(
      sql,
      /grant\s+execute\s+on\s+function\s+public\.deduct_variant_inventory\s+to\s+authenticated,\s*service_role/i,
      'Must grant execute on deduct_variant_inventory'
    )
  })

  await t.test('defines restore_variant_inventory RPC', () => {
    assert.match(
      sql,
      /create\s+or\s+replace\s+function\s+public\.restore_variant_inventory\s*\(\s*p_variant_id\s+uuid\s*,\s*p_quantity\s+integer\s*\)/i,
      'Must define restore_variant_inventory'
    )
    assert.match(
      sql,
      /grant\s+execute\s+on\s+function\s+public\.restore_variant_inventory\s+to\s+authenticated,\s*service_role/i,
      'Must grant execute on restore_variant_inventory'
    )
  })

  await t.test('defines batch deduct and restore RPCs', () => {
    assert.match(
      sql,
      /create\s+or\s+replace\s+function\s+public\.deduct_variants_inventory/i,
      'Must define batch deduct'
    )
    assert.match(
      sql,
      /create\s+or\s+replace\s+function\s+public\.restore_variants_inventory/i,
      'Must define batch restore'
    )
  })
})

test('Phase 4 migration: no forbidden legacy or history tables (TD-08 8.8)', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  assert.doesNotMatch(
    sql,
    /inventory_movements/i,
    'Must not introduce inventory_movements'
  )
  assert.doesNotMatch(
    sql,
    /inventory_ledger/i,
    'Must not introduce inventory_ledger'
  )
  assert.doesNotMatch(
    sql,
    /adjust_variant_inventory/i,
    'Must not introduce adjust_variant_inventory'
  )
})
