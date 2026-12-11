import assert from 'node:assert/strict'
import test from 'node:test'
import { toProduct, type ProductRow } from '../src/lib/supabase.ts'
import { priceCart } from '../legacy-api/_lib/cart.ts'

test('Phase 9 — Final Dependency & Legacy Column Retirement Verification', async (t) => {
  await t.test('toProduct successfully maps rows without legacy stock, sizes, and colors', () => {
    // Row shape after migration 20261126000006 (stock, sizes, colors dropped)
    const normalizedRow: ProductRow = {
      id: 'prd-uuid-1',
      product_code: 'PRD00001',
      slug: 'silk-kurta',
      name: 'Silk Kurta',
      description: 'Elegant silk kurta',
      price: 2999,
      original_price: 3499,
      category: 'men',
      style: 'traditional',
      images: ['/img1.jpg'],
      hsn: '6205',
      is_new: false,
      is_bestseller: true,
      is_trending: true,
      is_active: true,
      sort_order: 1,
      created_at: new Date().toISOString(),
      variants: [
        {
          id: 'v1',
          product_id: 'prd-uuid-1',
          sku: 'PRD00001-NBL-M',
          color_id: 'c1',
          size_id: 's1',
          is_active: true,
          sort_order: 1,
          color: { id: 'c1', name: 'Navy Blue', code: 'NBL', hex_code: '#000080', is_active: true },
          size: { id: 's1', name: 'M', code: 'M', is_active: true },
          inventory: { id: 'inv1', variant_id: 'v1', quantity: 8, created_at: '', updated_at: '' },
        },
        {
          id: 'v2',
          product_id: 'prd-uuid-1',
          sku: 'PRD00001-NBL-L',
          color_id: 'c1',
          size_id: 's2',
          is_active: true,
          sort_order: 2,
          color: { id: 'c1', name: 'Navy Blue', code: 'NBL', hex_code: '#000080', is_active: true },
          size: { id: 's2', name: 'L', code: 'L', is_active: true },
          inventory: { id: 'inv2', variant_id: 'v2', quantity: 0, created_at: '', updated_at: '' },
        },
      ],
    }

    const product = toProduct(normalizedRow)

    assert.equal(product.productCode, 'PRD00001')
    assert.deepEqual(product.colors, ['Navy Blue'])
    assert.deepEqual(product.sizes, ['M', 'L'])
    // Available because variant v1 has quantity 8 > 0
    assert.equal(product.available, true)
    // Legacy stock is undefined
    assert.equal(product.stock, undefined)
  })

  await t.test('toProduct handles products with zero active variants without throwing', () => {
    const emptyRow: ProductRow = {
      id: 'prd-uuid-2',
      product_code: 'PRD00002',
      slug: 'empty-product',
      name: 'Empty Product',
      description: 'No variants configured yet',
      price: 1500,
      original_price: null,
      category: 'women',
      style: 'casual',
      images: [],
      hsn: null,
      is_new: false,
      is_bestseller: false,
      is_trending: false,
      is_active: true,
      sort_order: 2,
      created_at: new Date().toISOString(),
      variants: [],
    }

    const product = toProduct(emptyRow)
    assert.deepEqual(product.colors, [])
    assert.deepEqual(product.sizes, [])
    assert.equal(product.available, true) // sizes.length === 0 defaults to available
    assert.equal(product.stock, undefined)
  })

  await t.test('priceCart succeeds with normalized products lacking legacy sizes, colors, and stock', async () => {
    const mockProducts = [
      {
        id: 'prod-uuid-1',
        slug: 'linen-shirt',
        name: 'Linen Shirt',
        price: 1999,
        images: ['/shirt.jpg'],
        hsn: '6205',
        is_active: true,
        // Notice: NO sizes, NO colors, NO stock columns on products!
      },
    ]

    const mockVariants = [
      {
        id: 'var-1',
        product_id: 'prod-uuid-1',
        sku: 'PRD00003-WHT-M',
        is_active: true,
        color: { id: 'c1', name: 'White', code: 'WHT' },
        size: { id: 's1', name: 'M', code: 'M' },
        inventory: [{ quantity: 12 }],
      },
    ]

    const mockDb = {
      from(table: string) {
        if (table === 'products') {
          return {
            select: () => ({
              in: async (col: string, vals: string[]) => ({
                data: mockProducts.filter((p) => vals.includes(p.slug)),
                error: null,
              }),
            }),
          }
        }
        if (table === 'product_variants') {
          return {
            select: () => ({
              or: async () => ({ data: mockVariants, error: null }),
              in: async () => ({ data: mockVariants, error: null }),
            }),
          }
        }
        throw new Error(`Unexpected table ${table}`)
      },
    }

    const result = await priceCart(mockDb as any, [
      {
        slug: 'linen-shirt',
        variantId: 'var-1',
        quantity: 2,
      },
    ])

    assert.equal(result.lines.length, 1)
    assert.equal(result.lines[0].sku, 'PRD00003-WHT-M')
    assert.equal(result.lines[0].size, 'M')
    assert.equal(result.lines[0].color, 'White')
    assert.equal(result.lines[0].price, 1999)
    assert.equal(result.lines[0].quantity, 2)
    assert.equal(result.subtotal, 3998)
  })

  await t.test('no active application code or migrations contain active writes to products.stock', async () => {
    const fsPromises = (await import('node:fs/promises')).default
    const pathMod = await import('node:path')

    const searchDirs = ['src', 'legacy-api', 'supabase/migrations']
    const forbiddenPattern = /update\s+(public\.)?products\s+set[\s\S]*?stock\s*=/i

    for (const dir of searchDirs) {
      const fullDir = pathMod.resolve(process.cwd(), dir)
      async function walk(d: string) {
        const entries = await fsPromises.readdir(d, { withFileTypes: true })
        for (const entry of entries) {
          const res = pathMod.resolve(d, entry.name)
          if (entry.isDirectory()) {
            await walk(res)
          } else if (
            entry.isFile() &&
            (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') || entry.name.endsWith('.sql'))
          ) {
            // Exclude historical migrations before Phase 8
            if (
              entry.name.startsWith('20261005') ||
              entry.name.startsWith('20261006') ||
              entry.name.startsWith('20261126000004')
            ) {
              continue
            }
            const content = await fsPromises.readFile(res, 'utf8')
            assert.doesNotMatch(
              content,
              forbiddenPattern,
              `File ${entry.name} must not contain UPDATE products SET stock`
            )
          }
        }
      }
      await walk(fullDir)
    }
  })

  await t.test('active frontend and backend code never writes or explicitly selects retired products columns (colors, sizes, stock)', async () => {
    const fsPromises = (await import('node:fs/promises')).default
    const pathMod = await import('node:path')

    const candidateDirs = [
      pathMod.resolve(process.cwd(), 'src'),
      pathMod.resolve(process.cwd(), '../shreem-backend/src'),
    ]

    const retiredColumns = ['colors', 'sizes', 'stock']

    async function collectFiles(dir: string, out: string[] = []): Promise<string[]> {
      try {
        const entries = await fsPromises.readdir(dir, { withFileTypes: true })
        for (const entry of entries) {
          const fullPath = pathMod.resolve(dir, entry.name)
          if (entry.isDirectory()) {
            await collectFiles(fullPath, out)
          } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
            out.push(fullPath)
          }
        }
      } catch {
        // Sibling backend directory may not exist in standalone frontend CI checkouts
      }
      return out
    }

    const files = (await Promise.all(candidateDirs.map((d) => collectFiles(d)))).flat()
    assert.ok(files.length > 0, 'Expected active source files to inspect')

    // 1. No explicit .from('products').select('...colors|sizes|stock...')
    const productsSelectRegex = /\.from\(\s*['"]products['"]\s*\)\s*\.select\(\s*['"`]([^'"`]+)['"`]\s*\)/g
    // 2. No inline .from('products').insert({ ... }) / .update({ ... }) containing retired keys
    const productsInlineWriteRegex = /\.from\(\s*['"]products['"]\s*\)\s*\.(?:insert|update|upsert)\(\s*\{([\s\S]*?)\}\s*\)/g

    for (const filePath of files) {
      const content = await fsPromises.readFile(filePath, 'utf8')
      const rel = pathMod.relative(process.cwd(), filePath)

      for (const match of content.matchAll(productsSelectRegex)) {
        const selectList = match[1]
        // Strip nested relation projections like color:colors(...) or size:sizes(...)
        const topLevelColumns = selectList.replace(/\w+\s*:\s*\w+\([^)]*\)/g, '')
        for (const col of retiredColumns) {
          assert.doesNotMatch(
            topLevelColumns,
            new RegExp(`\\b${col}\\b`),
            `${rel} must not explicitly select retired products.${col} column (found: "${selectList}")`
          )
        }
      }

      for (const match of content.matchAll(productsInlineWriteRegex)) {
        const payloadBody = match[1]
        for (const col of retiredColumns) {
          assert.doesNotMatch(
            payloadBody,
            new RegExp(`\\b${col}\\s*:`),
            `${rel} must not write retired products.${col} column in products insert/update`
          )
        }
      }
    }

    // 3. Specifically verify ProductFormPage productPayload omits retired columns
    const productFormPath = pathMod.resolve(process.cwd(), 'src/admin/ProductFormPage.tsx')
    const productFormSource = await fsPromises.readFile(productFormPath, 'utf8')
    const payloadMatch = productFormSource.match(/const\s+productPayload\s*=\s*\{([\s\S]*?)\}/)
    assert.ok(payloadMatch, 'Expected productPayload object in ProductFormPage.tsx')
    for (const col of retiredColumns) {
      assert.doesNotMatch(
        payloadMatch[1],
        new RegExp(`\\b${col}\\s*:`),
        `ProductFormPage.tsx productPayload must not include retired products.${col}`
      )
    }
  })
})
