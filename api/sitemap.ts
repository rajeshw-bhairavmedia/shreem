// XML sitemap for Google and other search engines, served at /sitemap.xml (see
// vercel.json). Built from the live catalog, so products added in /admin appear
// automatically; only active products are listed.
import { absoluteUrl } from '../shared/seo.js'
import { sitemapProducts } from './_lib/catalog.js'

const STATIC_PAGES: { path: string; priority: string; changefreq: string }[] = [
  { path: '/', priority: '1.0', changefreq: 'daily' },
  { path: '/collections', priority: '0.9', changefreq: 'daily' },
  { path: '/collections?category=men', priority: '0.9', changefreq: 'daily' },
  { path: '/collections?category=women', priority: '0.9', changefreq: 'daily' },
  { path: '/collections?category=occasion', priority: '0.9', changefreq: 'daily' },
  { path: '/collections?filter=new', priority: '0.8', changefreq: 'daily' },
  { path: '/collections?filter=bestseller', priority: '0.7', changefreq: 'weekly' },
  { path: '/lookbook', priority: '0.6', changefreq: 'monthly' },
  { path: '/about', priority: '0.5', changefreq: 'monthly' },
  { path: '/contact', priority: '0.5', changefreq: 'monthly' },
]

const xml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

export async function GET(): Promise<Response> {
  let products: Awaited<ReturnType<typeof sitemapProducts>> = []
  try {
    products = await sitemapProducts()
  } catch (err) {
    // Still serve the static pages rather than an error.
    console.error('Sitemap: could not load products:', err)
  }

  const urls = [
    ...STATIC_PAGES.map(
      (p) => `  <url>\n    <loc>${xml(absoluteUrl(p.path))}</loc>\n    <changefreq>${p.changefreq}</changefreq>\n    <priority>${p.priority}</priority>\n  </url>`,
    ),
    ...products.map((p) => {
      const images = p.images
        .slice(0, 10)
        .map((src) => `\n    <image:image>\n      <image:loc>${xml(absoluteUrl(src))}</image:loc>\n    </image:image>`)
        .join('')
      return `  <url>\n    <loc>${xml(absoluteUrl(`/product/${encodeURIComponent(p.slug)}`))}</loc>\n    <lastmod>${new Date(p.updatedAt).toISOString()}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>${images}\n  </url>`
    }),
  ]

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls.join('\n')}
</urlset>
`
  return new Response(body, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400',
    },
  })
}
