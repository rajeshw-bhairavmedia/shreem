import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const MIGRATION_PATH = path.resolve(
  process.cwd(),
  'supabase/migrations/20261126000004_checkout_order_lifecycle.sql'
)

test('Phase 7 migration file exists and is valid SQL', () => {
  assert.ok(fs.existsSync(MIGRATION_PATH), 'Phase 7 migration file must exist')
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')
  assert.ok(sql.length > 500, 'Migration must contain substantial SQL')
})

test('Phase 7 migration: public.order_items table schema and constraints (TD-14 14.2)', async (t) => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('creates public.order_items table with required columns', () => {
    assert.match(
      sql,
      /create\s+table\s+if\s+not\s+exists\s+public\.order_items/i,
      'Must create public.order_items'
    )
    assert.match(sql, /order_id\s+uuid\s+not\s+null\s+references\s+public\.orders\(id\)\s+on\s+delete\s+cascade/i)
    assert.match(sql, /product_id\s+uuid\s+not\s+null\s+references\s+public\.products\(id\)/i)
    assert.match(sql, /variant_id\s+uuid\s+references\s+public\.product_variants\(id\)/i)
    assert.match(sql, /sku\s+text/i)
    assert.match(sql, /product_name\s+text\s+not\s+null/i)
    assert.match(sql, /quantity\s+integer\s+not\s+null\s+check\s*\(\s*quantity\s*>\s*0\s*\)/i)
    assert.match(sql, /unit_price\s+integer\s+not\s+null\s+check\s*\(\s*unit_price\s*>=\s*0\s*\)/i)
  })

  await t.test('creates performance indexes on order_items', () => {
    assert.match(sql, /create\s+index\s+if\s+not\s+exists\s+order_items_order_id_idx/i)
    assert.match(sql, /create\s+index\s+if\s+not\s+exists\s+order_items_variant_id_idx/i)
    assert.match(sql, /create\s+index\s+if\s+not\s+exists\s+order_items_product_id_idx/i)
  })

  await t.test('configures RLS and permissions on order_items', () => {
    assert.match(sql, /alter\s+table\s+public\.order_items\s+enable\s+row\s+level\s+security/i)
    assert.match(sql, /grant\s+select,\s*insert,\s*update,\s*delete\s+on\s+public\.order_items\s+to\s+authenticated,\s*service_role/i)
  })
})

test('Phase 7 migration: order synchronization trigger and backfill', async (t) => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('defines sync_order_items trigger function', () => {
    assert.match(sql, /create\s+or\s+replace\s+function\s+public\.sync_order_items/i)
    assert.match(sql, /insert\s+into\s+public\.order_items/i)
    assert.match(sql, /create\s+trigger\s+orders_sync_items_trigger/i)
  })

  await t.test('includes backfill for existing orders', () => {
    assert.match(sql, /for\s+ord\s+in\s+select\s+id,\s*items\s+from\s+public\.orders/i)
  })
})

test('Phase 7 migration: mark_order_paid with variant inventory deduction (TD-14 14.4)', async (t) => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('updates mark_order_paid function to deduct variant inventory', () => {
    assert.match(sql, /create\s+or\s+replace\s+function\s+public\.mark_order_paid/i)
    assert.match(
      sql,
      /perform\s+public\.deduct_variant_inventory\s*\(\s*v_variant_id\s*,\s*v_quantity\s*\)/i,
      'Must call deduct_variant_inventory for variant line items'
    )
  })

  await t.test('preserves idempotency on duplicate callbacks', () => {
    assert.match(
      sql,
      /return\s+jsonb_build_object\s*\(\s*'order',\s*to_jsonb\(o\),\s*'newly_paid',\s*false\s*\)/i,
      'Duplicate calls must return newly_paid false without stock deduction'
    )
  })
})

test('Phase 7 migration: cancel_order with variant inventory restoration (TD-14 14.5)', async (t) => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('updates cancel_order function to restore variant inventory', () => {
    assert.match(sql, /create\s+or\s+replace\s+function\s+public\.cancel_order/i)
    assert.match(
      sql,
      /perform\s+public\.restore_variant_inventory\s*\(\s*v_variant_id\s*,\s*v_quantity\s*\)/i,
      'Must call restore_variant_inventory for variant line items'
    )
  })

  await t.test('enforces status gating to prevent duplicate stock restoration', () => {
    assert.match(
      sql,
      /where\s+id\s*=\s*p_order_id\s+and\s+status\s+in\s*\(\s*'paid',\s*'shipped'\s*\)/i,
      'Must only cancel orders with status in paid or shipped'
    )
    assert.match(
      sql,
      /raise\s+exception\s+'Only paid or shipped orders can be cancelled'/i,
      'Must raise error if order is already cancelled or pending'
    )
  })
})
