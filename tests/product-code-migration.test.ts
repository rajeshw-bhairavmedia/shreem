import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const MIGRATION_PATH = path.resolve(
  process.cwd(),
  'supabase/migrations/20261126000000_product_code_and_identity.sql'
)

test('product-code migration: file existence and foundational sequence', async (t) => {
  assert.ok(fs.existsSync(MIGRATION_PATH), 'Migration file 20261126000000_product_code_and_identity.sql must exist')
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('creates public.product_code_seq starting at 1', () => {
    assert.match(
      sql,
      /create\s+sequence\s+(if\s+not\s+exists\s+)?public\.product_code_seq[\s\S]*?start\s+with\s+1/i,
      'Migration must create public.product_code_seq starting with 1'
    )
  })

  await t.test('grants usage and select permissions on public.product_code_seq', () => {
    assert.match(
      sql,
      /grant\s+usage(,\s*select)?\s+on\s+sequence\s+public\.product_code_seq\s+to\s+authenticated/i,
      'Migration must grant usage on sequence to authenticated'
    )
  })
})

test('product-code migration: schema and column constraints', async (t) => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('adds product_code text column to public.products', () => {
    assert.match(
      sql,
      /alter\s+table\s+public\.products\s+add\s+column\s+(if\s+not\s+exists\s+)?product_code\s+text/i,
      'Migration must add product_code column to public.products'
    )
  })

  await t.test('enforces NOT NULL constraint on product_code', () => {
    assert.match(
      sql,
      /alter\s+table\s+public\.products\s+alter\s+column\s+product_code\s+set\s+not\s+null/i,
      'product_code column must be set to NOT NULL'
    )
  })

  await t.test('enforces global uniqueness on product_code', () => {
    assert.match(
      sql,
      /products_product_code_key\s+unique\s*\(\s*product_code\s*\)/i,
      'Migration must enforce UNIQUE constraint on product_code'
    )
  })

  await t.test('enforces format check constraint (^PRD[0-9]{5,}$)', () => {
    assert.match(
      sql,
      /products_product_code_format\s+check\s*\(\s*product_code\s*~\s*'\^PRD\[0-9\]\{5,\}\$'\s*\)/i,
      'Migration must enforce regex check constraint on product_code format'
    )
  })

  await t.test('includes safe backfill for existing products', () => {
    assert.match(
      sql,
      /for\s+r\s+in\s+select\s+id\s+from\s+public\.products\s+where\s+product_code\s+is\s+null/i,
      'Migration must contain loop to backfill existing products'
    )
    assert.match(
      sql,
      /nextval\('public\.product_code_seq'\)/i,
      'Backfill must advance public.product_code_seq'
    )
  })
})

test('product-code migration: backend ownership and triggers', async (t) => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('defines set_product_code trigger function with security definer', () => {
    assert.match(
      sql,
      /create\s+or\s+replace\s+function\s+public\.set_product_code\(\)[\s\S]*?security\s+definer/i,
      'set_product_code must be security definer'
    )
  })

  await t.test('set_product_code strictly forbids client manual specification', () => {
    assert.match(
      sql,
      /if\s+new\.product_code\s+is\s+not\s+null\s+then[\s\S]*?raise\s+exception[\s\S]*?check_violation/i,
      'Trigger must reject user-provided product_code on insert'
    )
  })

  await t.test('set_product_code generates PRD prefix with zero padding without truncation', () => {
    assert.match(
      sql,
      /'PRD'\s*\|\|\s*lpad\(\s*seq_val::text\s*,\s*greatest\(\s*5\s*,\s*length\(\s*seq_val::text\s*\)\s*\)\s*,\s*'0'\s*\)/i,
      'Trigger must format code with PRD and zero-padding without right-truncation'
    )
  })

  await t.test('attaches set_product_code trigger BEFORE INSERT on public.products', () => {
    assert.match(
      sql,
      /create\s+trigger\s+products_set_product_code\s+before\s+insert\s+on\s+public\.products\s+for\s+each\s+row\s+execute\s+function\s+public\.set_product_code\(\)/i,
      'Trigger products_set_product_code must execute BEFORE INSERT on public.products'
    )
  })

  await t.test('defines check_product_code_immutable trigger function', () => {
    assert.match(
      sql,
      /create\s+or\s+replace\s+function\s+public\.check_product_code_immutable\(\)[\s\S]*?security\s+definer/i,
      'check_product_code_immutable must be security definer'
    )
    assert.match(
      sql,
      /if\s+new\.product_code\s+is\s+distinct\s+from\s+old\.product_code\s+then[\s\S]*?raise\s+exception/i,
      'check_product_code_immutable must raise exception when product_code changes'
    )
  })

  await t.test('attaches check_product_code_immutable trigger BEFORE UPDATE on public.products', () => {
    assert.match(
      sql,
      /create\s+trigger\s+products_check_product_code_immutable\s+before\s+update\s+on\s+public\.products\s+for\s+each\s+row\s+execute\s+function\s+public\.check_product_code_immutable\(\)/i,
      'Trigger products_check_product_code_immutable must execute BEFORE UPDATE on public.products'
    )
  })
})
