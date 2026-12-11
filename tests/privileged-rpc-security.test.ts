import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createAdminVariant, setAdminVariantStock } from '../src/admin/adminApi.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

const BACKEND_ONLY_RPCS = [
  'create_product_variant',
  'set_variant_inventory',
  'deduct_variant_inventory',
  'restore_variant_inventory',
  'deduct_variants_inventory',
  'restore_variants_inventory',
  'mark_order_paid',
]

function walkFiles(dir: string): string[] {
  const results: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...walkFiles(full))
    } else if (entry.isFile() && /\.(ts|tsx|js|jsx)$/.test(entry.name)) {
      results.push(full)
    }
  }
  return results
}

describe('Privileged RPC Security — Frontend Enforcement', () => {
  it('browser source code never invokes backend-only privileged RPCs directly', () => {
    const srcFiles = walkFiles(path.join(repoRoot, 'src'))
    const violations: string[] = []

    for (const file of srcFiles) {
      const content = fs.readFileSync(file, 'utf8')
      for (const rpc of BACKEND_ONLY_RPCS) {
        const pattern = new RegExp(`\\.rpc\\s*\\(\\s*['"\`]${rpc}['"\`]`)
        if (pattern.test(content)) {
          violations.push(`${path.relative(repoRoot, file)} calls .rpc('${rpc}')`)
        }
      }
      if (/SUPABASE_SERVICE_ROLE_KEY/.test(content)) {
        violations.push(`${path.relative(repoRoot, file)} references SUPABASE_SERVICE_ROLE_KEY`)
      }
    }

    assert.deepEqual(violations, [], `Found forbidden browser-side privileged RPC/key references:\n${violations.join('\n')}`)
  })

  it('createAdminVariant does not fall back to direct supabase.rpc when Cloud Run returns non-JSON error', async () => {
    const originalFetch = global.fetch
    let fetchedUrl = ''
    try {
      global.fetch = async (url: RequestInfo | URL) => {
        fetchedUrl = url.toString()
        return new Response('Bad Gateway', { status: 502, headers: { 'Content-Type': 'text/plain' } })
      }

      await assert.rejects(
        () =>
          createAdminVariant(
            'a0000000-0000-0000-0000-000000000001',
            '00000000-0000-0000-0000-000000000001',
            '10000000-0000-0000-0000-000000000002'
          ),
        /Failed to create product variant/
      )
      assert.match(fetchedUrl, /\/api\/admin-variants/)
    } finally {
      global.fetch = originalFetch
    }
  })

  it('setAdminVariantStock does not fall back to direct supabase.rpc when Cloud Run returns non-JSON error', async () => {
    const originalFetch = global.fetch
    let fetchedUrl = ''
    try {
      global.fetch = async (url: RequestInfo | URL) => {
        fetchedUrl = url.toString()
        return new Response('Service Unavailable', { status: 503, headers: { 'Content-Type': 'text/plain' } })
      }

      await assert.rejects(
        () => setAdminVariantStock('20000000-0000-0000-0000-000000000001', 15),
        /Failed to update variant inventory/
      )
      assert.match(fetchedUrl, /\/api\/admin-inventory/)
    } finally {
      global.fetch = originalFetch
    }
  })
})

describe('Privileged RPC Security — Hardening Migration Contract', () => {
  const migrationPath = path.join(repoRoot, 'supabase/migrations/20261205000000_harden_privileged_rpcs.sql')
  const sql = fs.readFileSync(migrationPath, 'utf8')

  it('hardens every affected SECURITY DEFINER function with empty search_path', () => {
    for (const fn of [...BACKEND_ONLY_RPCS, 'cancel_order', 'is_admin']) {
      const fnRegex = new RegExp(
        `create\\s+or\\s+replace\\s+function\\s+public\\.${fn}\\b[\\s\\S]*?security\\s+definer[\\s\\S]*?set\\s+search_path\\s*=\\s*''`,
        'i'
      )
      assert.match(sql, fnRegex, `public.${fn} must be SECURITY DEFINER with set search_path = ''`)
    }
  })

  it('revokes EXECUTE from PUBLIC, anon, authenticated and grants only to service_role for all 7 backend-only RPCs', () => {
    for (const fn of BACKEND_ONLY_RPCS) {
      const revokeRegex = new RegExp(
        `revoke\\s+all\\s+on\\s+function\\s+public\\.${fn}\\([^)]*\\)\\s+from\\s+public,\\s*anon,\\s*authenticated`,
        'i'
      )
      const grantRegex = new RegExp(
        `grant\\s+execute\\s+on\\s+function\\s+public\\.${fn}\\([^)]*\\)\\s+to\\s+service_role`,
        'i'
      )
      assert.match(sql, revokeRegex, `Must revoke EXECUTE from public, anon, authenticated on public.${fn}`)
      assert.match(sql, grantRegex, `Must grant EXECUTE to service_role on public.${fn}`)
    }
  })

  it('includes a defensive overload sweep across pg_proc for all 7 backend-only RPC names', () => {
    assert.match(sql, /from\s+pg_catalog\.pg_proc\s+p/i)
    assert.match(sql, /revoke all on function %s from public, anon, authenticated/i)
    assert.match(sql, /grant execute on function %s to service_role/i)
  })
})

describe('Privileged RPC Security — P1 & P2 Follow-Up Hardening Contract', () => {
  const migrationPath = path.join(
    repoRoot,
    'supabase/migrations/20261205000001_harden_remaining_secdef_and_triggers.sql'
  )
  const sql = fs.readFileSync(migrationPath, 'utf8')

  it('hardens set_refund_status, current_customer_email, and customer_orders with empty search_path', () => {
    for (const fn of ['set_refund_status', 'current_customer_email', 'customer_orders']) {
      const fnRegex = new RegExp(
        `create\\s+or\\s+replace\\s+function\\s+public\\.${fn}\\b[\\s\\S]*?security\\s+definer[\\s\\S]*?set\\s+search_path\\s*=\\s*''`,
        'i'
      )
      assert.match(sql, fnRegex, `public.${fn} must be SECURITY DEFINER with set search_path = ''`)
    }
  })

  it('explicitly restricts set_refund_status and current_customer_email to service_role', () => {
    assert.match(
      sql,
      /revoke\s+all\s+on\s+function\s+public\.set_refund_status\(text,\s*text\)\s+from\s+public,\s*anon,\s*authenticated/i
    )
    assert.match(
      sql,
      /grant\s+execute\s+on\s+function\s+public\.set_refund_status\(text,\s*text\)\s+to\s+service_role/i
    )
    assert.match(
      sql,
      /revoke\s+all\s+on\s+function\s+public\.current_customer_email\(\)\s+from\s+public,\s*anon,\s*authenticated/i
    )
    assert.match(
      sql,
      /grant\s+execute\s+on\s+function\s+public\.current_customer_email\(\)\s+to\s+service_role/i
    )
  })

  it('cleans up is_admin() ACL by revoking PUBLIC and granting anon, authenticated, service_role', () => {
    assert.match(sql, /revoke\s+all\s+on\s+function\s+public\.is_admin\(\)\s+from\s+public/i)
    assert.match(
      sql,
      /grant\s+execute\s+on\s+function\s+public\.is_admin\(\)\s+to\s+anon,\s*authenticated,\s*service_role/i
    )
  })

  it('drops orphaned check_variant_sku_immutable and converts pure triggers to SECURITY INVOKER', () => {
    assert.match(sql, /drop\s+function\s+if\s+exists\s+public\.check_variant_sku_immutable\(\)/i)
    for (const fn of ['check_product_code_immutable', 'check_variant_identity_immutable', 'set_product_code']) {
      const fnRegex = new RegExp(
        `create\\s+or\\s+replace\\s+function\\s+public\\.${fn}\\b[\\s\\S]*?security\\s+invoker[\\s\\S]*?set\\s+search_path\\s*=\\s*''`,
        'i'
      )
      assert.match(sql, fnRegex, `public.${fn} must be SECURITY INVOKER with set search_path = ''`)
    }
  })

  it('browser source code never invokes set_refund_status or current_customer_email directly', () => {
    const srcFiles = walkFiles(path.join(repoRoot, 'src'))
    const violations: string[] = []
    for (const file of srcFiles) {
      const content = fs.readFileSync(file, 'utf8')
      for (const rpc of ['set_refund_status', 'current_customer_email']) {
        const pattern = new RegExp(`\\.rpc\\s*\\(\\s*['"\`]${rpc}['"\`]`)
        if (pattern.test(content)) {
          violations.push(`${path.relative(repoRoot, file)} calls .rpc('${rpc}')`)
        }
      }
    }
    assert.deepEqual(violations, [])
  })
})
