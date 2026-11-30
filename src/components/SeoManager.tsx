import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { imageTags, routeInfo, seoFor, SITE_NAME, type Seo, type SeoProduct } from '../../shared/seo'
import { useCatalog } from '../context/CatalogContext'
import type { Product } from '../types'

const toSeoProduct = (p: Product): SeoProduct => ({
  slug: p.id,
  name: p.name,
  description: p.description,
  price: p.price,
  category: p.category,
  images: p.images,
  available: p.available,
})

/** Replaces the page's SEO tags (title, description, canonical, Open Graph, JSON-LD). */
function applySeo(seo: Seo, path: string) {
  document.title = seo.title
  const head = document.head
  head.querySelectorAll('[data-seo], meta[name="description"]').forEach((el) => el.remove())

  const meta = (attr: 'name' | 'property', key: string, content: string) => {
    const el = document.createElement('meta')
    el.setAttribute(attr, key)
    el.content = content
    el.dataset.seo = ''
    head.appendChild(el)
  }
  meta('name', 'description', seo.description)
  meta('name', 'robots', seo.robots)
  if (seo.canonical) {
    const link = document.createElement('link')
    link.rel = 'canonical'
    link.href = seo.canonical
    link.dataset.seo = ''
    head.appendChild(link)
  }
  meta('property', 'og:site_name', SITE_NAME)
  meta('property', 'og:locale', 'en_IN')
  meta('property', 'og:type', seo.type)
  meta('property', 'og:title', seo.title)
  meta('property', 'og:description', seo.description)
  if (seo.canonical) meta('property', 'og:url', seo.canonical)
  for (const [property, content] of imageTags(seo)) meta('property', property, content)
  if (seo.product) {
    meta('property', 'product:price:amount', seo.product.price.toFixed(2))
    meta('property', 'product:price:currency', 'INR')
  }
  meta('name', 'twitter:card', 'summary_large_image')
  meta('name', 'twitter:title', seo.title)
  meta('name', 'twitter:description', seo.description)
  meta('name', 'twitter:image', seo.image)
  for (const data of seo.jsonLd) {
    const script = document.createElement('script')
    script.type = 'application/ld+json'
    script.textContent = JSON.stringify(data)
    script.dataset.seo = ''
    head.appendChild(script)
  }
  meta('name', 'seo-path', path)
}

/**
 * Keeps the SEO tags in <head> right for the current page as shoppers navigate.
 * On the first load the server (api/page.ts) has already written them, including
 * review ratings, so they're left alone until the URL changes.
 */
export default function SeoManager() {
  const { pathname, search } = useLocation()
  const { products, loading, getProduct } = useCatalog()
  const serverPath = useRef(document.querySelector('meta[name="seo-path"]')?.getAttribute('content') ?? null)

  useEffect(() => {
    const path = pathname + search
    if (serverPath.current !== null) {
      if (serverPath.current === path) return
      serverPath.current = null
    }
    const route = routeInfo(pathname)
    let product: SeoProduct | null | undefined
    if (route.kind === 'product') {
      const p = getProduct(route.slug)
      if (p && p.id !== route.slug) return // old numeric link: ProductPage redirects to the slug URL
      product = p ? toSeoProduct(p) : loading ? undefined : null
    }
    applySeo(seoFor(pathname, search, product), path)
    // getProduct is rebuilt every render; products/loading are what it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, search, products, loading])

  return null
}
