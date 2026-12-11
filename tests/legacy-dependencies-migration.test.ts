import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const migrationFile = path.resolve(
  process.cwd(),
  'supabase/migrations/20261126000005_retire_legacy_dependencies.sql'
)

test('Phase 8 migration: retire legacy dependencies', async (t) => {
  assert.ok(fs.existsSync(migrationFile), 'Migration file must exist')
  const sql = fs.readFileSync(migrationFile, 'utf8')

  await t.test('redefines mark_order_paid to deduct variant stock without mutating products.stock (TD-15 15.3, TD-08 8.7)', () => {
    assert.match(sql, /create\s+or\s+replace\s+function\s+public\.mark_order_paid/i)
    assert.match(sql, /perform\s+public\.deduct_variant_inventory\s*\(\s*v_variant_id\s*,\s*v_quantity\s*\)/i)
    // Must NOT contain update to products.stock
    assert.doesNotMatch(sql, /update\s+public\.products\s+set\s+stock/i)
    assert.doesNotMatch(sql, /stock\s*=\s*jsonb_set/i)
  })

  await t.test('mark_order_paid maintains duplicate callback idempotency (TD-14 14.4, TD-18 18.4)', () => {
    assert.match(sql, /where\s+razorpay_order_id\s*=\s*p_razorpay_order_id\s+and\s+status\s*=\s*'pending_payment'/i)
    assert.match(sql, /'newly_paid',\s*false/i)
  })

  await t.test('redefines cancel_order to restore variant stock without mutating products.stock (TD-15 15.3, TD-08 8.6)', () => {
    assert.match(sql, /create\s+or\s+replace\s+function\s+public\.cancel_order/i)
    assert.match(sql, /perform\s+public\.restore_variant_inventory\s*\(\s*v_variant_id\s*,\s*v_quantity\s*\)/i)
    // Must NOT contain update to products.stock
    assert.doesNotMatch(sql, /update\s+public\.products\s+set\s+stock/i)
    assert.doesNotMatch(sql, /stock\s*=\s*jsonb_set/i)
  })

  await t.test('cancel_order maintains status transition gating and admin security (TD-14 14.5)', () => {
    assert.match(sql, /public\.is_admin\s*\(\)/i)
    assert.match(sql, /status\s+in\s*\(\s*'paid'\s*,\s*'shipped'\s*\)/i)
  })

  await t.test('creates product_inventory_summaries view aggregating variant inventory (TD-15 15.2, TD-08 8.1)', () => {
    assert.match(sql, /create\s+or\s+replace\s+view\s+public\.product_inventory_summaries/i)
    assert.match(sql, /join\s+public\.product_variants/i)
    assert.match(sql, /join\s+public\.variant_inventory/i)
    assert.match(sql, /sum\s*\(\s*vi\.quantity\s*\)/i)
    assert.match(sql, /grant\s+select\s+on\s+public\.product_inventory_summaries\s+to\s+anon,\s*authenticated,\s*service_role/i)
  })
})
