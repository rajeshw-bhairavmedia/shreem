export interface ApiRequestOptions {
  accessToken?: string
  headers?: Record<string, string>
  baseUrl?: string
  fallbackError?: string
  fetchImpl?: typeof fetch
}

export function getApiBaseUrl(override?: string): string {
  const raw = override ?? (typeof import.meta !== 'undefined' ? import.meta.env?.VITE_API_BASE_URL : '') ?? ''
  return raw.trim().replace(/\/+$/, '')
}

export function buildApiUrl(path: string, baseUrl?: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  const base = getApiBaseUrl(baseUrl)
  return base ? `${base}${normalizedPath}` : normalizedPath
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
  if (options.accessToken) {
    headers.set('Authorization', `Bearer ${options.accessToken}`)
  }
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const doFetch = options.fetchImpl ?? fetch
  return doFetch(buildApiUrl(path, options.baseUrl), { ...init, headers })
}

async function requestJson<T>(
  path: string,
  init: RequestInit,
  options: ApiRequestOptions = {},
): Promise<T> {
  const res = await apiRawFetch(path, init, options)
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    const message =
      typeof data.error === 'string' && data.error.trim()
        ? data.error
        : (options.fallbackError ?? 'Something went wrong. Please try again.')
    throw new Error(message)
  }
  return data as T
}

export function apiGet<T>(path: string, options?: ApiRequestOptions): Promise<T> {
  return requestJson<T>(path, { method: 'GET' }, options)
}

export function apiPost<T>(path: string, body: unknown, options?: ApiRequestOptions): Promise<T> {
  return requestJson<T>(path, { method: 'POST', body: JSON.stringify(body) }, options)
}

export function apiPatch<T>(path: string, body: unknown, options?: ApiRequestOptions): Promise<T> {
  return requestJson<T>(path, { method: 'PATCH', body: JSON.stringify(body) }, options)
}

export function apiDelete<T>(path: string, options?: ApiRequestOptions): Promise<T> {
  return requestJson<T>(path, { method: 'DELETE' }, options)
}
