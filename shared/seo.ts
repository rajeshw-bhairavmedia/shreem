/**
 * SEO for every storefront URL: title, description, canonical URL, robots rule,
 * Open Graph / Twitter tags and JSON-LD structured data.
 *
 * Shared by the browser (src/components/SeoManager.tsx, updates tags on navigation)
 * and the server (api/page.ts, puts the same tags into the HTML for crawlers and
 * link previews), so both always agree. Pure functions only: no DOM, no network.
 */

export const SITE_URL = 'https://www.shreemlifestyle.in'
export const SITE_NAME = 'Shreem Lifestyle'
export const DEFAULT_IMAGE = '/logo/logo.jpg'
export const DEFAULT_DESCRIPTION =
  'Shreem Lifestyle is a premium fashion and lifestyle brand bringing together timeless heritage, rich culture, and contemporary global trends. Shop kurtas, anarkalis and dupattas online.'

const INDEX = 'index, follow, max-image-preview:large'
const NOINDEX_FOLLOW = 'noindex, follow'
const NOINDEX = 'noindex, nofollow'

export interface SeoProduct {
  slug: string
  name: string
  description: string
  /** Rupees. */
  price: number
  category: string
  images: string[]
  available: boolean
  /** Approved reviews only. */
  ratingValue?: number
  reviewCount?: number
}

export interface Seo {
  title: string
  description: string
  /** Absolute URL on the primary domain, or null for pages that shouldn't be indexed. */
  canonical: string | null
  robots: string
  image: string
  type: 'website' | 'product'
  jsonLd: Record<string, unknown>[]
  /** HTTP status the server should send. */
  status: 200 | 404
  product?: SeoProduct
}

export type RouteInfo =
  | { kind: 'home' | 'collections' | 'lookbook' | 'about' | 'contact' }
  | { kind: 'product'; slug: string }
  | { kind: 'private' }
  | { kind: 'notfound' }

const CATEGORIES: Record<string, { name: string; title: string; description: string }> = {
  men: {
    name: 'Men',
    title: "Men's Kurtas & Ethnic Wear",
    description: "Shop men's kurtas and ethnic wear from Shreem Lifestyle: premium fabrics, fine craftsmanship and timeless designs.",
  },
  women: {
    name: 'Women',
    title: "Women's Kurtas, Anarkalis & Dupattas",
    description: "Shop women's kurtas, anarkalis and dupattas from Shreem Lifestyle: premium fabrics, fine craftsmanship and timeless designs.",
  },
  occasion: {
    name: 'Occasion Wear',
    title: 'Occasion Wear for Festivals & Weddings',
    description: 'Shop occasion wear from Shreem Lifestyle: festive and wedding outfits in premium fabrics with fine detailing.',
  },
}
const FILTERS: Record<string, { title: string; description: string }> = {
  new: { title: 'New Arrivals', description: 'Discover the newest arrivals at Shreem Lifestyle: fresh kurtas, anarkalis and more in premium fabrics.' },
  bestseller: { title: 'Bestsellers', description: 'Shop the most-loved pieces at Shreem Lifestyle: our bestselling kurtas, anarkalis and dupattas.' },
}

/**
 * Which storefront page a path is. Mirrors the routes in src/App.tsx, including
 * React Router's case-insensitive matching (/About shows the About page).
 */
export function routeInfo(pathname: string): RouteInfo {
  const path = pathname.replace(/\/+$/, '') || '/'
  const lower = path.toLowerCase()
  if (lower === '/') return { kind: 'home' }
  if (lower === '/collections') return { kind: 'collections' }
  if (lower === '/lookbook') return { kind: 'lookbook' }
  if (lower === '/about') return { kind: 'about' }
  if (lower === '/contact') return { kind: 'contact' }
  // The slug keeps its case: products are looked up by exact slug, as in the app.
  const product = path.match(/^\/product\/([^/]+)$/i)
  if (product) {
    try {
      return { kind: 'product', slug: decodeURIComponent(product[1]) }
    } catch {
      return { kind: 'notfound' } // malformed %-encoding
    }
  }
  if (/^\/(checkout|order-confirmed|cart\/restore|account(\/.*)?|admin(\/.*)?)$/.test(lower)) return { kind: 'private' }
  return { kind: 'notfound' }
}

export const absoluteUrl = (pathOrUrl: string) =>
  /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : SITE_URL + (pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`)

const clip = (text: string, max = 158) => {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`
}
const withBrand = (title: string) => `${title} | ${SITE_NAME}`

const organization = {
  '@context': 'https://schema.org',
  '@type': 'Organization',
  '@id': `${SITE_URL}/#organization`,
  name: SITE_NAME,
  url: `${SITE_URL}/`,
  logo: absoluteUrl(DEFAULT_IMAGE),
}

function breadcrumbs(items: { name: string; url: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({ '@type': 'ListItem', position: i + 1, name: item.name, item: item.url })),
  }
}

function productJsonLd(p: SeoProduct, url: string) {
  const data: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: p.name,
    description: clip(p.description || p.name, 5000),
    image: p.images.map(absoluteUrl),
    sku: p.slug,
    url,
    brand: { '@type': 'Brand', name: SITE_NAME },
    ...(CATEGORIES[p.category] ? { category: CATEGORIES[p.category].name } : {}),
    offers: {
      '@type': 'Offer',
      url,
      priceCurrency: 'INR',
      price: p.price.toFixed(2),
      availability: p.available ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      itemCondition: 'https://schema.org/NewCondition',
      seller: { '@id': `${SITE_URL}/#organization` },
    },
  }
  if (p.reviewCount && p.ratingValue) {
    data.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: Number(p.ratingValue.toFixed(1)),
      reviewCount: p.reviewCount,
      bestRating: 5,
      worstRating: 1,
    }
  }
  return data
}

const notFound = (): Seo => ({
  title: withBrand('Page Not Found'),
  description: DEFAULT_DESCRIPTION,
  canonical: null,
  robots: NOINDEX,
  image: absoluteUrl(DEFAULT_IMAGE),
  type: 'website',
  jsonLd: [],
  status: 404,
})

/**
 * SEO for a URL. `product` is the product for /product/:slug: undefined when it
 * isn't known yet (gives neutral tags), null when it doesn't exist (gives a 404).
 */
export function seoFor(pathname: string, search: string, product?: SeoProduct | null): Seo {
  const route = routeInfo(pathname)
  const params = new URLSearchParams(search)
  const page = (title: string, description: string, path: string, extra: Partial<Seo> = {}): Seo => ({
    title,
    description,
    canonical: absoluteUrl(path),
    robots: INDEX,
    image: absoluteUrl(DEFAULT_IMAGE),
    type: 'website',
    jsonLd: [],
    status: 200,
    ...extra,
  })

  switch (route.kind) {
    case 'home':
      return page(`${SITE_NAME} | Premium Ethnic & Contemporary Fashion`, DEFAULT_DESCRIPTION, '/', {
        jsonLd: [
          organization,
          {
            '@context': 'https://schema.org',
            '@type': 'WebSite',
            '@id': `${SITE_URL}/#website`,
            name: SITE_NAME,
            alternateName: ['Shreem', 'shreemlifestyle.in'],
            url: `${SITE_URL}/`,
            publisher: { '@id': `${SITE_URL}/#organization` },
            potentialAction: {
              '@type': 'SearchAction',
              target: { '@type': 'EntryPoint', urlTemplate: `${SITE_URL}/collections?q={search_term_string}` },
              'query-input': 'required name=search_term_string',
            },
          },
        ],
      })

    case 'collections': {
      const q = params.get('q')?.trim()
      const category = CATEGORIES[params.get('category') ?? ''] ? params.get('category')! : null
      const filter = FILTERS[params.get('filter') ?? ''] ? params.get('filter')! : null
      // Canonical keeps only the parameters that change what the page is about.
      const canonicalParams = new URLSearchParams()
      if (category) canonicalParams.set('category', category)
      if (filter) canonicalParams.set('filter', filter)
      const qs = canonicalParams.toString()
      const path = `/collections${qs ? `?${qs}` : ''}`
      const crumbs = [{ name: 'Home', url: `${SITE_URL}/` }, { name: 'Collections', url: absoluteUrl('/collections') }]

      if (q) {
        return page(withBrand(`Search results for "${clip(q, 40)}"`), DEFAULT_DESCRIPTION, '/collections', { robots: NOINDEX_FOLLOW })
      }
      if (category) {
        const c = CATEGORIES[category]
        return page(withBrand(filter ? `${FILTERS[filter].title}: ${c.title}` : c.title), c.description, path, {
          jsonLd: [breadcrumbs([...crumbs, { name: c.name, url: absoluteUrl(`/collections?category=${category}`) }])],
        })
      }
      if (filter) {
        const f = FILTERS[filter]
        return page(withBrand(f.title), f.description, path, { jsonLd: [breadcrumbs([...crumbs, { name: f.title, url: absoluteUrl(path) }])] })
      }
      return page(
        withBrand('Shop All Collections'),
        'Explore all Shreem Lifestyle collections: kurtas, anarkalis, dupattas and occasion wear for men and women, crafted in premium fabrics.',
        '/collections',
        { jsonLd: [breadcrumbs(crumbs)] },
      )
    }

    case 'product': {
      if (product === null) return notFound()
      const url = absoluteUrl(`/product/${encodeURIComponent(route.slug)}`)
      if (!product) return page(SITE_NAME, DEFAULT_DESCRIPTION, url)
      const c = CATEGORIES[product.category]
      const descriptionText = product.description
        ? clip(product.description)
        : clip(`Shop ${product.name} at ${SITE_NAME}. Premium fabric and fine craftsmanship, delivered across India.`)
      return page(withBrand(c ? `${product.name} – ${c.name}` : product.name), descriptionText, url, {
        image: absoluteUrl(product.images[0] ?? DEFAULT_IMAGE),
        type: 'product',
        product,
        jsonLd: [
          productJsonLd(product, url),
          breadcrumbs([
            { name: 'Home', url: `${SITE_URL}/` },
            ...(c ? [{ name: c.name, url: absoluteUrl(`/collections?category=${product.category}`) }] : [{ name: 'Collections', url: absoluteUrl('/collections') }]),
            { name: product.name, url },
          ]),
        ],
      })
    }

    case 'lookbook':
      return page(withBrand('Lookbook'), 'Browse the Shreem Lifestyle lookbook: styling ideas and looks from our latest collections.', '/lookbook')
    case 'about':
      return page(withBrand('About Us – Our Story'), 'Discover the story behind Shreem Lifestyle: heritage craftsmanship, premium fabrics and contemporary design.', '/about')
    case 'contact':
      return page(withBrand('Contact Us'), 'Get in touch with Shreem Lifestyle for orders, sizing help, collaborations or any questions.', '/contact')
    case 'private':
      return { ...page(SITE_NAME, DEFAULT_DESCRIPTION, '/'), canonical: null, robots: NOINDEX }
    default:
      return notFound()
  }
}

/** Size of public/logo/logo.jpg, the default share image. */
const DEFAULT_IMAGE_SIZE = { width: 1600, height: 1499 }

/** og:image and its details (alt text; size when known), as [property, content] pairs. */
export function imageTags(seo: Seo): [string, string][] {
  const tags: [string, string][] = [['og:image', seo.image]]
  if (seo.image === absoluteUrl(DEFAULT_IMAGE)) {
    tags.push(['og:image:width', String(DEFAULT_IMAGE_SIZE.width)], ['og:image:height', String(DEFAULT_IMAGE_SIZE.height)])
  }
  tags.push(['og:image:alt', seo.product ? seo.product.name : `${SITE_NAME} logo`])
  return tags
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
/** JSON for a <script> tag: `<` escaped so text like "</script>" can't end the tag early. */
export const jsonForScript = (data: unknown) => JSON.stringify(data).replace(/</g, '\\u003c')

/** The block of SEO tags in index.html, between <!-- seo:start --> and <!-- seo:end -->. */
export const SEO_BLOCK = /<!-- seo:start[\s\S]*?seo:end -->/
export const seoBlock = (tags: string) => `<!-- seo:start -->\n    ${tags}\n    <!-- seo:end -->`

/**
 * Generic tags for when the page isn't known (no canonical, so a page can never
 * claim to be the home page). The browser then sets the real ones.
 */
export const neutralHeadTags = () =>
  `<title>${SITE_NAME}</title>\n    <meta name="description" content="${escapeHtml(DEFAULT_DESCRIPTION)}" data-seo />`

/** The <head> tags for `seo`, as HTML (server side). Marked data-seo so the browser can update them later. */
export function headTags(seo: Seo, path: string): string {
  const tags = [
    `<title>${escapeHtml(seo.title)}</title>`,
    `<meta name="description" content="${escapeHtml(seo.description)}" data-seo />`,
    `<meta name="robots" content="${seo.robots}" data-seo />`,
    seo.canonical ? `<link rel="canonical" href="${escapeHtml(seo.canonical)}" data-seo />` : '',
    `<meta property="og:site_name" content="${SITE_NAME}" data-seo />`,
    `<meta property="og:locale" content="en_IN" data-seo />`,
    `<meta property="og:type" content="${seo.type}" data-seo />`,
    `<meta property="og:title" content="${escapeHtml(seo.title)}" data-seo />`,
    `<meta property="og:description" content="${escapeHtml(seo.description)}" data-seo />`,
    seo.canonical ? `<meta property="og:url" content="${escapeHtml(seo.canonical)}" data-seo />` : '',
    ...imageTags(seo).map(([property, content]) => `<meta property="${property}" content="${escapeHtml(content)}" data-seo />`),
    seo.product ? `<meta property="product:price:amount" content="${seo.product.price.toFixed(2)}" data-seo />` : '',
    seo.product ? `<meta property="product:price:currency" content="INR" data-seo />` : '',
    `<meta name="twitter:card" content="summary_large_image" data-seo />`,
    `<meta name="twitter:title" content="${escapeHtml(seo.title)}" data-seo />`,
    `<meta name="twitter:description" content="${escapeHtml(seo.description)}" data-seo />`,
    `<meta name="twitter:image" content="${escapeHtml(seo.image)}" data-seo />`,
    ...seo.jsonLd.map((d) => `<script type="application/ld+json" data-seo>${jsonForScript(d)}</script>`),
    // Lets the browser know these tags already match this URL, so it doesn't redo them on load.
    `<meta name="seo-path" content="${escapeHtml(path)}" data-seo />`,
  ]
  return tags.filter(Boolean).join('\n    ')
}
