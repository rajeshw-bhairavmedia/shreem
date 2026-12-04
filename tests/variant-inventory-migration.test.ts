import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const MIGRATION_PATH = path.resolve(
  process.cwd(),
  'supabase/migrations/20261124000000_product_variants_and_inventory.sql'
)

test('variant-inventory migration: removal of inventory_movements and adjust_variant_inventory', async (t) => {
  assert.ok(fs.existsSync(MIGRATION_PATH), 'Migration file must exist')
  const migrationSql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('does not contain public.inventory_movements table creation', () => {
    assert.doesNotMatch(
      migrationSql,
      /create\s+table\s+(public\.)?inventory_movements/i,
      'Migration must not create inventory_movements table'
    )
  })

  await t.test('does not contain inventory_movements indexes, comments, or RLS policies', () => {
    assert.doesNotMatch(
      migrationSql,
      /inventory_movements/i,
      'Migration must not reference inventory_movements anywhere'
    )
  })

  await t.test('does not contain adjust_variant_inventory RPC', () => {
    assert.doesNotMatch(
      migrationSql,
      /create(\s+or\s+replace)?\s+function\s+(public\.)?adjust_variant_inventory/i,
      'Migration must not define adjust_variant_inventory function'
    )
    assert.doesNotMatch(
      migrationSql,
      /adjust_variant_inventory/i,
      'Migration must not reference adjust_variant_inventory anywhere'
    )
  })

  await t.test('does not contain grants or revokes on adjust_variant_inventory', () => {
    assert.doesNotMatch(
      migrationSql,
      /(grant|revoke)\s+.*adjust_variant_inventory/i,
      'Migration must not grant or revoke permissions on adjust_variant_inventory'
    )
  })
})

test('variant-inventory migration: preservation of variant_inventory and safety guarantees', async (t) => {
  const migrationSql = fs.readFileSync(MIGRATION_PATH, 'utf-8')

  await t.test('creates variant_inventory table with 1:1 foreign key to product_variants', () => {
    assert.match(
      migrationSql,
      /create\s+table\s+public\.variant_inventory\s*\([\s\S]*?variant_id\s+uuid\s+primary\s+key\s+references\s+public\.product_variants\s*\(id\)\s+on\s+delete\s+cascade/i,
      'variant_inventory must have variant_id as PK referencing product_variants with ON DELETE CASCADE'
    )
  })

  await t.test('enforces non-negative stock constraint (quantity >= 0)', () => {
    assert.match(
      migrationSql,
      /quantity\s+integer\s+not\s+null\s+default\s+0\s+check\s*\(\s*quantity\s*>=\s*0\s*\)/i,
      'quantity column must enforce check (quantity >= 0)'
    )
  })

  await t.test('creates trigger to update updated_at timestamp on variant_inventory', () => {
    assert.match(
      migrationSql,
      /create\s+trigger\s+variant_inventory_updated_at\s+before\s+update\s+on\s+public\.variant_inventory\s+for\s+each\s+row\s+execute\s+function\s+public\.set_updated_at\(\)/i,
      'variant_inventory must have updated_at trigger'
    )
  })

  await t.test('automatically initializes variant_inventory record when variant is created', () => {
    assert.match(
      migrationSql,
      /create\s+or\s+replace\s+function\s+public\.init_variant_inventory\(\)/i,
      'Must define init_variant_inventory function'
    )
    assert.match(
      migrationSql,
      /insert\s+into\s+public\.variant_inventory\s*\(\s*variant_id\s*,\s*quantity\s*\)\s*values\s*\(\s*new\.id\s*,\s*0\s*\)\s*on\s+conflict\s*\(\s*variant_id\s*\)\s*do\s+nothing/i,
      'Must insert (new.id, 0) into variant_inventory on variant insert'
    )
    assert.match(
      migrationSql,
      /create\s+trigger\s+product_variants_init_inventory\s+after\s+insert\s+on\s+public\.product_variants\s+for\s+each\s+row\s+execute\s+function\s+public\.init_variant_inventory\(\)/i,
      'Must attach init_variant_inventory trigger after insert on product_variants'
    )
  })

  await t.test('enforces RLS restricting variant_inventory write paths to administrators', () => {
    assert.match(
      migrationSql,
      /alter\s+table\s+public\.variant_inventory\s+enable\s+row\s+level\s+security;/i,
      'variant_inventory must have RLS enabled'
    )
    assert.match(
      migrationSql,
      /create\s+policy\s+"Admins can insert variant inventory"\s+on\s+public\.variant_inventory\s+for\s+insert\s+to\s+authenticated\s+with\s+check\s*\(\s*public\.is_admin\(\)\s*\)/i,
      'Insert policy must require public.is_admin()'
    )
    assert.match(
      migrationSql,
      /create\s+policy\s+"Admins can update variant inventory"\s+on\s+public\.variant_inventory\s+for\s+update\s+to\s+authenticated\s+using\s*\(\s*public\.is_admin\(\)\s*\)\s+with\s+check\s*\(\s*public\.is_admin\(\)\s*\)/i,
      'Update policy must require public.is_admin()'
    )
    assert.match(
      migrationSql,
      /create\s+policy\s+"Admins can delete variant inventory"\s+on\s+public\.variant_inventory\s+for\s+delete\s+to\s+authenticated\s+using\s*\(\s*public\.is_admin\(\)\s*\)/i,
      'Delete policy must require public.is_admin()'
    )
  })
})

test('codebase: no stale references in active code or migrations', async () => {
  const dirsToScan = ['legacy-api', 'src', 'supabase/migrations']
  const forbiddenPatterns = ['inventory_movements', 'adjust_variant_inventory']

  function scanDir(dir: string, fileList: string[] = []): string[] {
    const fullDir = path.resolve(process.cwd(), dir)
    if (!fs.existsSync(fullDir)) return fileList
    const entries = fs.readdirSync(fullDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(fullDir, entry.name)
      if (entry.isDirectory()) {
        scanDir(fullPath, fileList)
      } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') || entry.name.endsWith('.js') || entry.name.endsWith('.sql'))) {
        fileList.push(fullPath)
      }
    }
    return fileList
  }

  const files = dirsToScan.flatMap((d) => scanDir(d))
  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf-8')
    for (const pattern of forbiddenPatterns) {
      assert.ok(
        !content.includes(pattern),
        `Found stale reference to "${pattern}" in ${path.relative(process.cwd(), filePath)}`
      )
    }
  }
})
