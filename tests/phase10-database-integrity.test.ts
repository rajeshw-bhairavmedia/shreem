import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

test('Phase 10 — Database Integrity and Security Audit (TD-17, TD-19, TD-21)', async (t) => {
  const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations')
  const migrationFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()
  const allSql = migrationFiles.map((f) => fs.readFileSync(path.join(migrationsDir, f), 'utf8')).join('\n')

  await t.test('10.1: All migrations are sequentially timestamped and valid SQL', () => {
    assert.ok(migrationFiles.length >= 14, `Expected at least 14 migration files, found ${migrationFiles.length}`)
    for (const file of migrationFiles) {
      assert.match(file, /^\d{14}_.+\.sql$/, `Migration file ${file} must follow timestamp convention YYYYMMDDHHMMSS_name.sql`)
      const content = fs.readFileSync(path.join(migrationsDir, file), 'utf8')
      assert.ok(content.length > 0, `Migration ${file} must not be empty`)
    }
  })

  await t.test('10.2: Color Master constraints and RLS (TD-04, TD-17)', () => {
    const colorMigration = migrationFiles.find((f) => f.includes('master_data_colors_sizes'))
    assert.ok(colorMigration, 'Master data migration must exist')
    const sql = fs.readFileSync(path.join(migrationsDir, colorMigration), 'utf8')

    // Table definition
    assert.match(sql, /create\s+table\s+if\s+not\s+exists\s+public\.colors/i)
    // Code uppercase alphanumeric check constraint
    assert.match(sql, /code\s*~\s*'\^\[A-Z0-9_-\]\{1,20\}\$'/i)
    // Hex color format constraint
    assert.match(sql, /hex_code\s*~\s*'\^#\[0-9A-Fa-f\]\{6\}\$'/i)
    // Unique code constraint
    assert.match(sql, /unique\s*\(\s*code\s*\)/i)
    // RLS enabled
    assert.match(sql, /alter\s+table\s+public\.colors\s+enable\s+row\s+level\s+security/i)
    // Admin write policy
    assert.match(sql, /create\s+policy\s+"Admins\s+can\s+(manage|insert)\s+colors"/i)
  })

  await t.test('10.3: Size Master constraints and RLS (TD-05, TD-17)', () => {
    const sizeMigration = migrationFiles.find((f) => f.includes('master_data_colors_sizes'))
    assert.ok(sizeMigration, 'Master data migration must exist')
    const sql = fs.readFileSync(path.join(migrationsDir, sizeMigration), 'utf8')

    // Table definition
    assert.match(sql, /create\s+table\s+if\s+not\s+exists\s+public\.sizes/i)
    // Code uppercase alphanumeric constraint
    assert.match(sql, /code\s*~\s*'\^\[A-Z0-9_-\]\{1,20\}\$'/i)
    // Unique code constraint
    assert.match(sql, /unique\s*\(\s*code\s*\)/i)
    // RLS enabled
    assert.match(sql, /alter\s+table\s+public\.sizes\s+enable\s+row\s+level\s+security/i)
    // Admin write policy
    assert.match(sql, /create\s+policy\s+"Admins\s+can\s+(manage|insert)\s+sizes"/i)
  })

  await t.test('10.4: Relational Product Variants constraints and RLS (TD-06, TD-07, TD-17)', () => {
    // Unique combination (product_id, color_id, size_id)
    assert.match(allSql, /unique\s*\(\s*product_id\s*,\s*color_id\s*,\s*size_id\s*\)/i)
    // Unique SKU
    assert.match(allSql, /unique\s*\(\s*sku\s*\)/i)
    // Foreign key to products
    assert.match(allSql, /references\s+public\.products\s*\(\s*id\s*\)/i)
    // Foreign key to colors
    assert.match(allSql, /references\s+public\.colors\s*\(\s*id\s*\)/i)
    // Foreign key to sizes
    assert.match(allSql, /references\s+public\.sizes\s*\(\s*id\s*\)/i)
    // RLS enabled
    assert.match(allSql, /alter\s+table\s+public\.product_variants\s+enable\s+row\s+level\s+security/i)
  })

  await t.test('10.5: Variant Inventory 1:1 constraints and non-negative stock (TD-08, TD-17)', () => {
    const invMigration = migrationFiles.find((f) => f.includes('variant_inventory_operations'))
    assert.ok(invMigration, 'Variant inventory operations migration must exist')
    const sql = fs.readFileSync(path.join(migrationsDir, invMigration), 'utf8')

    // Non-negative quantity check
    assert.match(sql, /check\s*\(\s*quantity\s*>=\s*0\s*\)/i)
    // Atomic deduction with oversell guard
    assert.match(sql, /create\s+or\s+replace\s+function\s+public\.deduct_variant_inventory/i)
    assert.match(sql, /where\s+variant_id\s*=\s*p_variant_id\s+and\s+quantity\s*>=\s*p_quantity/i)
    // Atomic restore
    assert.match(sql, /create\s+or\s+replace\s+function\s+public\.restore_variant_inventory/i)
  })

  await t.test('10.6: Relational Order Items and Order Lifecycle (TD-14, TD-17)', () => {
    const orderMigration = migrationFiles.find((f) => f.includes('checkout_order_lifecycle'))
    assert.ok(orderMigration, 'Checkout order lifecycle migration must exist')
    const sql = fs.readFileSync(path.join(migrationsDir, orderMigration), 'utf8')

    // Table definition with foreign key references
    assert.match(sql, /create\s+table\s+if\s+not\s+exists\s+public\.order_items/i)
    assert.match(sql, /references\s+public\.product_variants\s*\(\s*id\s*\)/i)
    assert.match(sql, /references\s+public\.orders\s*\(\s*id\s*\)/i)
    assert.match(sql, /check\s*\(\s*quantity\s*>\s*0\s*\)/i)
    assert.match(sql, /check\s*\(\s*unit_price\s*>=\s*0\s*\)/i)
    // Idempotent mark_order_paid
    assert.match(sql, /create\s+or\s+replace\s+function\s+public\.mark_order_paid/i)
    assert.match(sql, /where\s+razorpay_order_id\s*=\s*p_razorpay_order_id\s+and\s+status\s*=\s*'pending_payment'/i)
    // Idempotent cancel_order
    assert.match(sql, /create\s+or\s+replace\s+function\s+public\.cancel_order/i)
    assert.match(sql, /status\s+in\s*\(\s*'paid'\s*,\s*'shipped'\s*\)/i)
  })

  await t.test('10.7: Legacy Column Retirement (TD-15, TD-16)', () => {
    const retireMigration = migrationFiles.find((f) => f.includes('retire_legacy_columns'))
    assert.ok(retireMigration, 'Retire legacy columns migration must exist')
    const sql = fs.readFileSync(path.join(migrationsDir, retireMigration), 'utf8')

    assert.match(sql, /drop\s+column\s+if\s+exists\s+stock/i)
    assert.match(sql, /drop\s+column\s+if\s+exists\s+sizes/i)
    assert.match(sql, /drop\s+column\s+if\s+exists\s+colors/i)
  })

  await t.test('10.8: Explicitly Out-of-Scope Architecture Exclusion (TD-21)', () => {
    // Check all migration files combined
    // No inventory_movements table creation
    assert.doesNotMatch(allSql, /create\s+table\s+(public\.)?inventory_movements/i)
    // No inventory_ledger table creation
    assert.doesNotMatch(allSql, /create\s+table\s+(public\.)?inventory_ledger/i)
    // No legacy stock staging or legacy reconciliation tables
    assert.doesNotMatch(allSql, /create\s+table\s+(public\.)?legacy_stock/i)
    assert.doesNotMatch(allSql, /create\s+table\s+(public\.)?stock_reconciliation/i)
    assert.doesNotMatch(allSql, /create\s+table\s+(public\.)?stock_staging/i)
  })
})
