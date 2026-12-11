import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const MIGRATION_PATH = path.resolve(
  process.cwd(),
  'supabase/migrations/20261126000001_master_data_colors_sizes.sql'
)

test('master-data migration: file existence and schema', async (t) => {
  assert.ok(fs.existsSync(MIGRATION_PATH), 'Migration file 20261126000001_master_data_colors_sizes.sql must exist')
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('creates public.colors table with required columns and types', () => {
    assert.match(sql, /create\s+table\s+(if\s+not\s+exists\s+)?public\.colors\s*\(/i)
    assert.match(sql, /id\s+uuid\s+primary\s+key\s+default\s+gen_random_uuid\(\)/i)
    assert.match(sql, /name\s+text\s+not\s+null/i)
    assert.match(sql, /code\s+text\s+not\s+null/i)
    assert.match(sql, /hex_code\s+text\s+not\s+null/i)
    assert.match(sql, /is_active\s+boolean\s+not\s+null\s+default\s+true/i)
    assert.match(sql, /created_at\s+timestamptz\s+not\s+null\s+default\s+now\(\)/i)
    assert.match(sql, /updated_at\s+timestamptz\s+not\s+null\s+default\s+now\(\)/i)
  })

  await t.test('enforces constraints on public.colors', () => {
    assert.match(sql, /check\s*\(\s*length\s*\(\s*trim\s*\(\s*name\s*\)\s*\)\s*>\s*0\s*\)/i)
    assert.match(sql, /check\s*\([\s\S]*?code\s*~\s*'[\^]\[A-Z0-9_-\]\{1,20\}\$'[\s\S]*?\)/i)
    assert.match(sql, /check\s*\([\s\S]*?hex_code\s*~\s*'[\^]#\[0-9A-Fa-f\]\{6\}\$'[\s\S]*?\)/i)
    assert.match(sql, /constraint\s+colors_code_key\s+unique\s*\(\s*code\s*\)/i)
  })

  await t.test('creates public.sizes table with required columns and types', () => {
    assert.match(sql, /create\s+table\s+(if\s+not\s+exists\s+)?public\.sizes\s*\(/i)
    assert.match(sql, /id\s+uuid\s+primary\s+key\s+default\s+gen_random_uuid\(\)/i)
    assert.match(sql, /name\s+text\s+not\s+null/i)
    assert.match(sql, /code\s+text\s+not\s+null/i)
    assert.match(sql, /is_active\s+boolean\s+not\s+null\s+default\s+true/i)
    assert.match(sql, /created_at\s+timestamptz\s+not\s+null\s+default\s+now\(\)/i)
    assert.match(sql, /updated_at\s+timestamptz\s+not\s+null\s+default\s+now\(\)/i)
  })

  await t.test('enforces constraints on public.sizes', () => {
    assert.match(sql, /check\s*\(\s*length\s*\(\s*trim\s*\(\s*name\s*\)\s*\)\s*>\s*0\s*\)/i)
    assert.match(sql, /check\s*\([\s\S]*?code\s*~\s*'[\^]\[A-Z0-9_-\]\{1,20\}\$'[\s\S]*?\)/i)
    assert.match(sql, /constraint\s+sizes_code_key\s+unique\s*\(\s*code\s*\)/i)
  })
})

test('master-data migration: triggers and immutability guards', async (t) => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('sets updated_at triggers on colors and sizes', () => {
    assert.match(sql, /create\s+trigger\s+colors_updated_at[\s\S]*?set_updated_at\(\)/i)
    assert.match(sql, /create\s+trigger\s+sizes_updated_at[\s\S]*?set_updated_at\(\)/i)
  })

  await t.test('defines immutability guard triggers for referenced codes', () => {
    assert.match(sql, /create\s+(or\s+replace\s+)?function\s+public\.check_color_code_immutable/i)
    assert.match(sql, /create\s+trigger\s+colors_check_code_immutable/i)
    assert.match(sql, /create\s+(or\s+replace\s+)?function\s+public\.check_size_code_immutable/i)
    assert.match(sql, /create\s+trigger\s+sizes_check_code_immutable/i)
  })

  await t.test('defines deletion guard triggers for referenced master records', () => {
    assert.match(sql, /create\s+(or\s+replace\s+)?function\s+public\.check_color_deletion/i)
    assert.match(sql, /create\s+trigger\s+colors_check_deletion/i)
    assert.match(sql, /create\s+(or\s+replace\s+)?function\s+public\.check_size_deletion/i)
    assert.match(sql, /create\s+trigger\s+sizes_check_deletion/i)
  })
})

test('master-data migration: canonical seed data and RLS policies', async (t) => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('seeds canonical sizes including distinct Free Size (FS) and One Size (OS)', () => {
    assert.match(sql, /insert\s+into\s+public\.sizes[\s\S]*?'XS'/i)
    assert.match(sql, /insert\s+into\s+public\.sizes[\s\S]*?'S'/i)
    assert.match(sql, /insert\s+into\s+public\.sizes[\s\S]*?'M'/i)
    assert.match(sql, /insert\s+into\s+public\.sizes[\s\S]*?'L'/i)
    assert.match(sql, /insert\s+into\s+public\.sizes[\s\S]*?'XL'/i)
    assert.match(sql, /insert\s+into\s+public\.sizes[\s\S]*?'XXL'/i)
    assert.match(sql, /insert\s+into\s+public\.sizes[\s\S]*?'3XL'/i)
    assert.match(sql, /insert\s+into\s+public\.sizes[\s\S]*?'Free Size'[\s\S]*?'FS'/i)
    assert.match(sql, /insert\s+into\s+public\.sizes[\s\S]*?'One Size'[\s\S]*?'OS'/i)
  })

  await t.test('seeds initial colors from TD-04 specification', () => {
    assert.match(sql, /insert\s+into\s+public\.colors[\s\S]*?'Navy Blue'[\s\S]*?'NBL'[\s\S]*?'#000080'/i)
    assert.match(sql, /insert\s+into\s+public\.colors[\s\S]*?'Ivory'[\s\S]*?'IVO'[\s\S]*?'#FFFFF0'/i)
  })

  await t.test('enables RLS and defines policies for colors', () => {
    assert.match(sql, /alter\s+table\s+public\.colors\s+enable\s+row\s+level\s+security/i)
    assert.match(sql, /create\s+policy\s+"Anyone can view active colors"\s+on\s+public\.colors/i)
    assert.match(sql, /create\s+policy\s+"Admins can insert colors"\s+on\s+public\.colors/i)
    assert.match(sql, /create\s+policy\s+"Admins can update colors"\s+on\s+public\.colors/i)
    assert.match(sql, /create\s+policy\s+"Admins can delete colors"\s+on\s+public\.colors/i)
  })

  await t.test('enables RLS and defines policies for sizes', () => {
    assert.match(sql, /alter\s+table\s+public\.sizes\s+enable\s+row\s+level\s+security/i)
    assert.match(sql, /create\s+policy\s+"Anyone can view active sizes"\s+on\s+public\.sizes/i)
    assert.match(sql, /create\s+policy\s+"Admins can insert sizes"\s+on\s+public\.sizes/i)
    assert.match(sql, /create\s+policy\s+"Admins can update sizes"\s+on\s+public\.sizes/i)
    assert.match(sql, /create\s+policy\s+"Admins can delete sizes"\s+on\s+public\.sizes/i)
  })

  await t.test('grants table permissions to anon, authenticated, service_role', () => {
    assert.match(sql, /grant\s+select\s+on\s+public\.colors\s+to\s+anon,\s*authenticated,\s*service_role/i)
    assert.match(sql, /grant\s+select\s+on\s+public\.sizes\s+to\s+anon,\s*authenticated,\s*service_role/i)
  })
})
