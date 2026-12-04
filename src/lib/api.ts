/**
 * Centralized browser API client.
 *
 * - When `VITE_API_BASE_URL` is configured, requests go directly to that backend
 *   (e.g. Google Cloud Run) with no Vercel proxy.
 * - When `VITE_API_BASE_URL` is empty or unset, requests remain relative (`/api/*`)
 *   against the same origin (Vercel serverless functions) as a rollback path.
 */

export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '')

export type ApiMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE'

export interface ApiRequestOptions {
  method?: ApiMethod
  body?: unknown
  /** Optional Supabase Bearer token (customer or admin, passed explicitly by caller). */
  token?: string
  headers?: Record<string, string>
  /** Error message used when the server returns a non-OK response without a JSON `error` field. */
  fallbackError?: string
  signal?: AbortSignal
}

const DEFAULT_ERROR = 'Something went wrong. Please try again.'

/** Resolves an `/api/*` path against `VITE_API_BASE_URL`, or preserves a relative path when unset. */
export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return API_BASE_URL ? `${API_BASE_URL}${normalizedPath}` : normalizedPath
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { method = 'GET', body, token, headers = {}, fallbackError = DEFAULT_ERROR, signal } = options

  const reqHeaders: Record<string, string> = { ...headers }
  if (body !== undefined && !reqHeaders['Content-Type']) {
    reqHeaders['Content-Type'] = 'application/json'
  }
  if (token) {
    reqHeaders.Authorization = `Bearer ${token}`
  }

  const res = await fetch(apiUrl(path), {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  })

  const data = (await res.json().catch(() => ({}))) as { error?: unknown }
  if (!res.ok) {
    const message = typeof data.error === 'string' && data.error ? data.error : fallbackError
    throw new Error(message)
  }

  return data as T
}

export function apiGet<T>(path: string, options?: Omit<ApiRequestOptions, 'method' | 'body'>): Promise<T> {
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

export function apiDelete<T>(path: string, options?: Omit<ApiRequestOptions, 'method' | 'body'>): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'DELETE' })
}
