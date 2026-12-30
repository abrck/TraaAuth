import { getHost } from '@/host'
import type { HttpResponsePayload } from '@shared/types'

export class ApiError extends Error {
  status: number

  constructor(message: string, status = 0) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export interface ApiCallOptions {
  serverUrl: string
  token?: string
  timeoutMs?: number
  onUnauthorized?: () => void
}

export interface RestRequestParams {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  path: string
  query?: Record<string, string | number | boolean | undefined | null>
  body?: unknown
  headers?: Record<string, string>
  timeoutMs?: number
  skipAuth?: boolean
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`
  }
  return trimmed
}

export function managementPortFromUrl(rawUrl: string): number | undefined {
  try {
    const candidate = rawUrl ? normalizeServerUrl(rawUrl) : window.location.origin
    const parsed = new URL(candidate)
    if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
      if (parsed.port) return Number(parsed.port)
      return parsed.protocol === 'https:' ? 443 : 80
    }
  } catch {
    return undefined
  }
  return undefined
}

export function serverAccountKey(url: string, username?: string): string {
  const normalized = normalizeServerUrl(url)
  if (!normalized) return ''
  const user = (username || '').trim().toLowerCase()
  return user ? `${normalized}::${user}` : normalized
}

export function hasSavedCredentialFor(
  savedKeys: string[],
  url: string,
  username?: string
): boolean {
  const acctKey = serverAccountKey(url, username)
  return Boolean(acctKey) && savedKeys.includes(acctKey)
}

export function buildQueryString(
  query?: Record<string, string | number | boolean | undefined | null>
): string {
  if (!query) return ''
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue
    params.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value))
  }
  const encoded = params.toString()
  return encoded ? `?${encoded}` : ''
}

export function buildApiUrl(
  serverUrl: string,
  path: string,
  query?: Record<string, string | number | boolean | undefined | null>
): string {
  const fullPath = `${path}${buildQueryString(query)}`
  if (!serverUrl && !getHost().isDesktop) {
    return fullPath
  }
  const base = normalizeServerUrl(serverUrl)
  if (!base) {
    throw new ApiError('请填写请求地址', 400)
  }
  return `${base}${fullPath}`
}

export function parseEnvelope<T>(response: HttpResponsePayload): T {
  if (response.networkError) {
    throw new ApiError(response.networkError, 0)
  }
  let parsed: Record<string, unknown> | null = null
  try {
    parsed = JSON.parse(response.body) as Record<string, unknown>
  } catch {
    if (!response.ok) {
      throw new ApiError(`服务器返回错误（HTTP ${response.status}）`, response.status)
    }
    throw new ApiError('服务器返回了非法的 JSON 响应', response.status)
  }

  if (!response.ok) {
    const msg =
      typeof parsed?.error === 'string' && parsed.error.trim()
        ? parsed.error
        : `请求失败（HTTP ${response.status}）`
    throw new ApiError(msg, response.status)
  }

  if (parsed?.protocol !== 'traaauth/2') {
    throw new ApiError('服务器管理协议版本不兼容（需要 traaauth/2）', response.status)
  }

  return parsed.data as T
}

export async function apiRequest<T = Record<string, unknown>>(
  opts: ApiCallOptions,
  req: RestRequestParams
): Promise<T> {
  const url = buildApiUrl(opts.serverUrl, req.path, req.query)
  const headers: Record<string, string> = {
    ...(req.headers || {})
  }
  if (!req.skipAuth && opts.token) {
    headers.Authorization = `Bearer ${opts.token}`
  }

  let body: string | undefined
  if (req.body !== undefined) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json'
    body = JSON.stringify(req.body)
  }

  const res = await getHost().httpRequest({
    url,
    method: req.method,
    headers,
    body,
    timeoutMs: req.timeoutMs ?? opts.timeoutMs ?? 30000
  })

  try {
    return parseEnvelope<T>(res)
  } catch (err) {
    if (err instanceof ApiError && err.status === 401 && opts.onUnauthorized) {
      opts.onUnauthorized()
    }
    throw err
  }
}
