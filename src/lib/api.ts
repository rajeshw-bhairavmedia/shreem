/**
 * Centralized browser API client.
 *
 * - When `VITE_API_BASE_URL` is configured, requests go directly to that backend
 *   (e.g. Google Cloud Run) with no Vercel proxy.
 * - When `VITE_API_BASE_URL` is empty or unset, requests remain relative (`/api/*`)
 *   against the same origin (Vercel serverless functions) as a rollback path.
 */

export type ApiMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE'

export interface ApiRequestOptions {
  method?: ApiMethod
  body?: unknown
  /** Optional Supabase Bearer token (customer or admin, passed explicitly by caller). */
  token?: string
  /** Alias for `token` used by legacy/Phase 0 callers and tests. */
  accessToken?: string
  headers?: Record<string, string>
  /** Optional override for `VITE_API_BASE_URL` (useful in tests). */
  baseUrl?: string
  /** Error message used when the server returns a non-OK response without a JSON `error` field. */
  fallbackError?: string
  signal?: AbortSignal
  /** Optional custom `fetch` implementation (useful in tests). */
  fetchImpl?: typeof fetch
}

const DEFAULT_ERROR = 'Something went wrong. Please try again.'

export class ApiError extends Error {
  readonly status: number
  readonly data: Record<string, unknown>
  readonly retryWithNewKey: boolean

  constructor(status: number, message: string, data: Record<string, unknown> = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.data = data
    this.retryWithNewKey = data.retryWithNewKey === true
  }
}

/**
 * Validates that `VITE_API_BASE_URL` is a non-empty absolute HTTPS URL.
 * Used as a fail-fast guard for production builds and production runtime.
 */
export function validateProductionApiBaseUrl(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) {
    throw new Error(
      'Missing required environment variable VITE_API_BASE_URL for production build. Set it to an absolute HTTPS backend URL (e.g. your Google Cloud Run service URL).',
    )
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(
      `Invalid VITE_API_BASE_URL "${trimmed}": must be an absolute HTTPS URL.`,
    )
  }

  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    throw new Error(
      `Invalid VITE_API_BASE_URL "${trimmed}": production builds require an absolute HTTPS URL.`,
    )
  }

  return trimmed.replace(/\/+$/, '')
}

export function getApiBaseUrl(override?: string): string {
  const raw =
    override ?? (typeof import.meta !== 'undefined' ? import.meta.env?.VITE_API_BASE_URL : '') ?? ''
  return raw.trim().replace(/\/+$/, '')
}

export const API_BASE_URL = getApiBaseUrl()

/** Resolves an `/api/*` path against `VITE_API_BASE_URL` (or `baseUrl` override), or preserves a relative path in local development when unset. */
export function buildApiUrl(path: string, baseUrl?: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  const base =
    baseUrl === undefined && typeof import.meta !== 'undefined' && import.meta.env?.PROD
      ? validateProductionApiBaseUrl(import.meta.env.VITE_API_BASE_URL)
      : getApiBaseUrl(baseUrl)
  return base ? `${base}${normalizedPath}` : normalizedPath
}

/** Alias for `buildApiUrl` matching the Cloud Run staging client API. */
export function apiUrl(path: string, baseUrl?: string): string {
  return buildApiUrl(path, baseUrl)
}

export function apiRawFetch(
  path: string,
  init: RequestInit = {},
  options: ApiRequestOptions = {},
): Promise<Response> {
  const headers = new Headers(init.headers)
  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) headers.set(k, v)
  }
  const bearer = options.token ?? options.accessToken
  if (bearer) {
    headers.set('Authorization', `Bearer ${bearer}`)
  }
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const doFetch = options.fetchImpl ?? fetch
  return doFetch(buildApiUrl(path, options.baseUrl), {
    ...init,
    signal: options.signal ?? init.signal,
    headers,
  })
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { method = 'GET', body, fallbackError = DEFAULT_ERROR } = options
  const res = await apiRawFetch(
    path,
    {
      method,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    },
    options,
  )

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    const message =
      typeof data.error === 'string' && data.error.trim() ? data.error : fallbackError
    throw new ApiError(res.status, message, data)
  }

  return data as T
}

export function apiGet<T>(
  path: string,
  options?: Omit<ApiRequestOptions, 'method' | 'body'>,
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'GET' })
}

export function apiPost<T>(
  path: string,
  body?: unknown,
  options?: Omit<ApiRequestOptions, 'method' | 'body'>,
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'POST', body })
}

export function apiPatch<T>(
  path: string,
  body?: unknown,
  options?: Omit<ApiRequestOptions, 'method' | 'body'>,
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'PATCH', body })
}

export function apiDelete<T>(
  path: string,
  options?: Omit<ApiRequestOptions, 'method' | 'body'>,
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'DELETE' })
}
