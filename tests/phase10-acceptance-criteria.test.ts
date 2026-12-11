import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { formatProductCode } from '../legacy-api/_lib/product-code.ts'
import { constructSku } from '../legacy-api/_lib/sku.ts'
import { toProduct } from '../src/lib/supabase.ts'
import type { ProductRow } from '../shared/store.ts'

test('Phase 10 — TD-20.2 Complete Acceptance Criteria Audit (Criteria 1 to 20)', async (t) => {
  const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations')
  const migrationFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()
  const allSql = migrationFiles.map((f) => fs.readFileSync(path.join(migrationsDir, f), 'utf8')).join('\n')

  await t.test('Criterion 1: Every product has a backend-generated Product Code', () => {
    assert.match(allSql, /product_code_seq/i)
    assert.match(allSql, /set_product_code/i)
    assert.match(allSql, /before\s+insert\s+on\s+public\.products/i)
    assert.equal(formatProductCode(42), 'PRD00042')
  })

  await t.test('Criterion 2: Product Codes are globally unique and immutable', () => {
    assert.match(allSql, /products_product_code_key\s+unique\s*\(\s*product_code\s*\)/i)
    assert.match(allSql, /check_product_code_immutable/i)
    assert.match(allSql, /before\s+update\s+on\s+public\.products/i)
  })

  await t.test('Criterion 3: Color Master is centralized', () => {
    assert.match(allSql, /create\s+table\s+if\s+not\s+exists\s+public\.colors/i)
    assert.match(allSql, /alter\s+table\s+public\.colors\s+enable\s+row\s+level\s+security/i)
  })

  await t.test('Criterion 4: Size Master is centralized', () => {
    assert.match(allSql, /create\s+table\s+if\s+not\s+exists\s+public\.sizes/i)
    assert.match(allSql, /alter\s+table\s+public\.sizes\s+enable\s+row\s+level\s+security/i)
  })

  await t.test('Criterion 5: Color and size codes are stable and formatted', () => {
    assert.match(allSql, /code\s*~\s*'\^\[A-Z0-9_-\]\{1,20\}\$'/i)
    assert.match(allSql, /check_color_code_immutable/i)
    assert.match(allSql, /check_size_code_immutable/i)
  })

  await t.test('Criterion 6: Variants reference products, colors, and sizes relationally', () => {
    assert.match(allSql, /create\s+table\s+(if\s+not\s+exists\s+)?public\.product_variants/i)
    assert.match(allSql, /references\s+public\.products/i)
    assert.match(allSql, /references\s+public\.colors/i)
    assert.match(allSql, /references\s+public\.sizes/i)
  })

  await t.test('Criterion 7: Only explicitly configured combinations exist (unique product-color-size)', () => {
    assert.match(allSql, /unique\s*\(\s*product_id\s*,\s*color_id\s*,\s*size_id\s*\)/i)
  })

  await t.test('Criterion 8: SKUs are backend-generated and immutable', () => {
    const sku = constructSku('PRD00100', 'RED', 'XL')
    assert.equal(sku, 'PRD00100-RED-XL')
    assert.match(allSql, /unique\s*\(\s*sku\s*\)/i)
    assert.match(allSql, /check_variant_identity_immutable/i)
  })

  await t.test('Criterion 9: Every variant has exactly one inventory record', () => {
    assert.match(allSql, /create\s+table\s+(if\s+not\s+exists\s+)?public\.variant_inventory/i)
    assert.match(allSql, /variant_id\s+uuid\s+primary\s+key\s+references\s+public\.product_variants/i)
  })

  await t.test('Criterion 10: New variant inventory initializes at zero', () => {
    assert.match(allSql, /insert\s+into\s+public\.variant_inventory\s*\([^)]*quantity[^)]*\)\s*values\s*\([^)]*0[^)]*\)/i)
  })

  await t.test('Criterion 11: Inventory is independently manageable per variant', () => {
    assert.match(allSql, /create\s+or\s+replace\s+function\s+public\.set_variant_inventory/i)
  })

  await t.test('Criterion 12: Negative stock is impossible', () => {
    assert.match(allSql, /check\s*\(\s*quantity\s*>=\s*0\s*\)/i)
  })

  await t.test('Criterion 13: Concurrent stock deduction cannot oversell', () => {
    assert.match(allSql, /create\s+or\s+replace\s+function\s+public\.deduct_variant_inventory/i)
    assert.match(allSql, /quantity\s*>=\s*p_quantity/i)
  })

  await t.test('Criterion 14: Cart and checkout identify items by variant', () => {
    assert.match(allSql, /create\s+table\s+if\s+not\s+exists\s+public\.order_items/i)
    assert.match(allSql, /variant_id\s+uuid\s+references\s+public\.product_variants/i)
    assert.match(allSql, /sku\s+text/i)
  })

  await t.test('Criterion 15: Payment confirmation and cancellation operate against variant inventory', () => {
    assert.match(allSql, /create\s+or\s+replace\s+function\s+public\.mark_order_paid/i)
    assert.match(allSql, /perform\s+public\.deduct_variant_inventory/i)
    assert.match(allSql, /create\s+or\s+replace\s+function\s+public\.cancel_order/i)
    assert.match(allSql, /perform\s+public\.restore_variant_inventory/i)
  })

  await t.test('Criterion 16: Administrative functionality uses normalized entities', () => {
    const adminProductsPage = fs.readFileSync(path.resolve(process.cwd(), 'src/admin/ProductsPage.tsx'), 'utf8')
    assert.ok(adminProductsPage.includes('product_code') || adminProductsPage.includes('variants'))
    const adminProductForm = fs.readFileSync(path.resolve(process.cwd(), 'src/admin/ProductFormPage.tsx'), 'utf8')
    assert.ok(adminProductForm.includes('variants') && adminProductForm.includes('fetchAdminColors'))
  })

  await t.test('Criterion 17: Storefront functionality uses normalized entities', () => {
    const mockRow: ProductRow = {
      id: 'p-1',
      slug: 'test-saree',
      name: 'Test Saree',
      product_code: 'PRD00001',
      description: 'Test',
      price: 1999,
      category: 'sarees',
      images: ['/img.jpg'],
      is_active: true,
      variants: [
        {
          id: 'v-1',
          sku: 'PRD00001-RED-FS',
          is_active: true,
          color: { id: 'c-1', name: 'Red', code: 'RED', hex: '#FF0000' },
          size: { id: 's-1', name: 'Free Size', code: 'FS' },
          inventory: [{ quantity: 3 }],
        },
      ],
    }
    const domain = toProduct(mockRow)
    assert.equal(domain.available, true)
    assert.deepEqual(domain.colors, ['Red'])
    assert.deepEqual(domain.sizes, ['Free Size'])
  })

  await t.test('Criterion 18: Legacy columns have no remaining active dependencies before removal', () => {
    const mig5 = fs.readFileSync(path.resolve(migrationsDir, '20261126000005_retire_legacy_dependencies.sql'), 'utf8')
    assert.match(mig5, /create\s+or\s+replace\s+view\s+public\.product_inventory_summaries/i)
    assert.match(mig5, /sum\(vi\.quantity\)/i)
  })

  await t.test('Criterion 19: Legacy columns are retired through a planned migration', () => {
    const mig6 = fs.readFileSync(path.resolve(migrationsDir, '20261126000006_retire_legacy_columns.sql'), 'utf8')
    assert.match(mig6, /alter\s+table\s+public\.products/i)
    assert.match(mig6, /drop\s+column\s+if\s+exists\s+stock/i)
    assert.match(mig6, /drop\s+column\s+if\s+exists\s+sizes/i)
    assert.match(mig6, /drop\s+column\s+if\s+exists\s+colors/i)
  })

  await t.test('Criterion 20: No legacy inventory reconciliation or movement-history system introduced', () => {
    assert.doesNotMatch(allSql, /create\s+table\s+(public\.)?inventory_movements/i)
    assert.doesNotMatch(allSql, /create\s+table\s+(public\.)?inventory_ledger/i)
    assert.doesNotMatch(allSql, /create\s+table\s+(public\.)?legacy_stock/i)
  })
})
