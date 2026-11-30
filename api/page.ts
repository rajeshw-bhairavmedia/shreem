// Serves the storefront HTML with page-specific SEO tags already in <head>
// (title, description, canonical, robots, Open Graph, JSON-LD), so crawlers and
// link previews (Google, WhatsApp, Facebook...) see them without running
// JavaScript, and sends a real 404 status for pages that don't exist.
//
// Every non-API URL is routed here by vercel.json. The page itself is the normal
// built index.html; the React app then runs exactly as before. Fail-safe: if
// anything goes wrong, the unmodified page is served with status 200.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { headTags, neutralHeadTags, routeInfo, SEO_BLOCK, seoFor, type SeoProduct } from '../shared/seo.js'
import { legacyProductIds } from '../src/data/products.js'
import { findProduct } from './_lib/catalog.js'

const isPage = (html: string) => html.includes('<div id="root">')

let cachedTemplate: string | null = null

/** The built index.html: read from dist/ when available (local runs), else fetched from this deployment. */
async function loadTemplate(req: Request): Promise<string> {
  if (cachedTemplate) return cachedTemplate
  try {
    const html = await readFile(join(process.cwd(), 'dist', 'index.html'), 'utf8')
    if (isPage(html)) return (cachedTemplate = html)
  } catch {
    // Not on disk in the deployed function: use the deployment's own static copy.
  }
  const cookie = req.headers.get('cookie') // passes Vercel preview protection, if enabled
  const res = await fetch(new URL('/index.html', req.url), { headers: cookie ? { cookie } : {} })
  const html = await res.text()
  if (!res.ok || !isPage(html)) throw new Error(`Could not load index.html (${res.status})`)
  return (cachedTemplate = html)
}

const htmlResponse = (html: string, status: number, headers: Record<string, string> = {}) =>
  new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers } })

export async function GET(req: Request): Promise<Response> {
  let template: string
  try {
    template = await loadTemplate(req)
  } catch (err) {
    console.error(err)
    return htmlResponse('<!doctype html><title>Shreem Lifestyle</title><p>Please refresh the page.</p>', 503, { 'Retry-After': '5' })
  }

  // The built index.html carries the home page's tags (for "/", which Vercel serves
  // as a static file). Any other page we can't identify gets neutral tags instead,
  // so it can never claim the home page's canonical URL.
  const neutralPage = () => htmlResponse(template.replace(SEO_BLOCK, () => neutralHeadTags()), 200)

  try {
    const url = new URL(req.url)
    let { pathname, search } = url
    // vercel.json rewrites pages to /api/page?path=/<original path>. Depending on
    // the platform, the function sees either the original URL or that destination.
    let queryMayBeLost = false
    if (pathname.startsWith('/api/')) {
      const target = url.searchParams.get('path')
      if (!target?.startsWith('/') || target.startsWith('//')) return neutralPage()
      const t = new URL(target, url)
      const rest = new URLSearchParams(url.searchParams)
      rest.delete('path')
      for (const [k, v] of t.searchParams) rest.append(k, v)
      pathname = t.pathname
      search = rest.toString() ? `?${rest}` : ''
      queryMayBeLost = !search
    }

    const route = routeInfo(pathname)
    let product: SeoProduct | null | undefined
    if (route.kind === 'product') {
      // Old numeric links (/product/3) moved permanently to the slug URL.
      const slug = legacyProductIds[route.slug]
      if (slug) return Response.redirect(new URL(`/product/${slug}${search}`, url).toString(), 301)
      product = await findProduct(route.slug)
    }

    let seo = seoFor(pathname, search, product)
    let clientPath = pathname + search
    // /collections?category=men and /collections share a path; if the query might
    // have been dropped on the way here, don't risk a wrong canonical. The browser
    // (which always sees the real URL) sets it instead.
    if (queryMayBeLost && route.kind === 'collections') {
      seo = { ...seo, canonical: null }
      clientPath = ''
    }
    const tags = headTags(seo, clientPath)
    const html = SEO_BLOCK.test(template)
      ? template.replace(SEO_BLOCK, () => tags)
      : template.replace('</head>', () => `${tags}\n  </head>`)

    const headers: Record<string, string> = {
      // Short CDN cache: product prices/stock changes show up within minutes.
      'Cache-Control':
        seo.status === 404 ? 'public, max-age=0, s-maxage=60' : 'public, max-age=0, s-maxage=300, stale-while-revalidate=600',
    }
    // Preview/vercel.app copies must never compete with the real domain in search.
    if (url.hostname.endsWith('.vercel.app')) headers['X-Robots-Tag'] = 'noindex'
    else if (seo.robots.startsWith('noindex')) headers['X-Robots-Tag'] = seo.robots

    return htmlResponse(html, seo.status, headers)
  } catch (err) {
    console.error('SEO page rendering failed, serving the plain page:', err)
    return neutralPage()
  }
}

export const HEAD = GET
