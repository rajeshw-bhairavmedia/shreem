import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const migrationFile = path.resolve(
  process.cwd(),
  'supabase/migrations/20261126000006_retire_legacy_columns.sql'
)

test('Phase 9 migration: retire legacy columns', async (t) => {
  assert.ok(fs.existsSync(migrationFile), 'Migration file must exist')
  const sql = fs.readFileSync(migrationFile, 'utf8')

  await t.test('drops public.products.stock column safely and idempotently (TD-16 16.3)', () => {
    assert.match(
      sql,
      /alter\s+table\s+public\.products[\s\S]*?drop\s+column\s+(if\s+exists\s+)?stock/i,
      'Migration must drop products.stock'
    )
  })

  await t.test('drops public.products.sizes column safely and idempotently (TD-16 16.3)', () => {
    assert.match(
      sql,
      /alter\s+table\s+public\.products[\s\S]*?drop\s+column\s+(if\s+exists\s+)?sizes/i,
      'Migration must drop products.sizes'
    )
  })

  await t.test('drops public.products.colors column safely and idempotently (TD-16 16.3)', () => {
    assert.match(
      sql,
      /alter\s+table\s+public\.products[\s\S]*?drop\s+column\s+(if\s+exists\s+)?colors/i,
      'Migration must drop products.colors'
    )
  })

  await t.test('does not introduce forbidden legacy staging or reconciliation mechanisms (TD-16 16.2)', () => {
    assert.doesNotMatch(sql, /create\s+table[\s\S]*?legacy_stock/i)
    assert.doesNotMatch(sql, /create\s+table[\s\S]*?stock_staging/i)
    assert.doesNotMatch(sql, /create\s+table[\s\S]*?stock_reconciliation/i)
    assert.doesNotMatch(sql, /primary\s+color\s+allocation/i)
    assert.doesNotMatch(sql, /320/i)
  })
})
