import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { headTags, SEO_BLOCK, seoBlock, seoFor } from './shared/seo'
import { validateProductionApiBaseUrl } from './src/lib/api.js'

/**
 * Writes the home page's SEO tags into index.html. Vercel serves "/" straight
 * from this file (static files come before rewrites), so it must already be
 * right; client-side route changes update tags via SeoManager.
 */
function homeSeo(): Plugin {
  return {
    name: 'home-seo',
    transformIndexHtml: (html) => html.replace(SEO_BLOCK, () => seoBlock(headTags(seoFor('/', ''), '/'))),
  }
}

/**
 * Runs the legacy API handlers in legacy-api/ inside the Vite dev server when
 * VITE_API_BASE_URL is unset, so `npm run dev` still supports local fallback
 * without exposing an `api/` directory to Vercel Serverless Functions.
 */
function localApi(): Plugin {
  return {
    name: 'local-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://localhost')
        const name = url.pathname.match(/^\/api\/([a-z-]+)\/?$/)?.[1]
        if (!name) return next()
        try {
          const mod = await server.ssrLoadModule(`/legacy-api/${name}.ts`)
          const handler = mod[req.method ?? 'GET'] as ((r: Request) => Promise<Response>) | undefined
          if (!handler) {
            res.statusCode = 405
            return res.end()
          }
          const chunks: Buffer[] = []
          for await (const chunk of req) chunks.push(chunk as Buffer)
          const headers = new Headers()
          for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
          const response = await handler(
            new Request(url, {
              method: req.method,
              headers,
              body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
            }),
          )
          res.statusCode = response.status
          response.headers.forEach((value, key) => res.setHeader(key, value))
          res.end(Buffer.from(await response.arrayBuffer()))
        } catch (err) {
          next(err)
        }
      })
    },
  }
}

export default defineConfig(({ command, mode }) => {
  const loadedEnv = loadEnv(mode, process.cwd(), '')

  if (command === 'build') {
    const apiBaseUrl = process.env.VITE_API_BASE_URL ?? loadedEnv.VITE_API_BASE_URL
    validateProductionApiBaseUrl(apiBaseUrl)
  }

  // Make .env values (including server secrets) available to the legacy-api/ dev middleware.
  Object.assign(process.env, loadedEnv)
  return {
    plugins: [react(), localApi(), homeSeo()],
  }
})
