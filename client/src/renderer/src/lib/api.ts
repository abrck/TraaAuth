import type {
  AdminUser,
  AuthSessionResult,
  HostPreferences,
  HttpRequestOptions,
  HttpResponsePayload,
  LoginDescriptor,
  MemberPermissions,
  OpenedFileResult,
  RuntimeConfigSnapshot,
  SavedCredentials,
  SaveFileResult,
  SoftwareSettings,
  SoftwareSummary
} from '@shared/types'

export class ApiError extends Error {
  status: number

  constructor(message: string, status = 0) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export function isDesktopHost(): boolean {
  return typeof window !== 'undefined' && Boolean(window.traaHost)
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

function buildApiUrl(serverUrl: string, path: string): string {
  if (!serverUrl && !isDesktopHost()) {
    return path
  }
  const base = normalizeServerUrl(serverUrl)
  if (!base) {
    throw new ApiError('请填写请求地址', 400)
  }
  return `${base}${path}`
}

async function rawRequest(options: HttpRequestOptions): Promise<HttpResponsePayload> {
  if (window.traaHost) {
    return window.traaHost.httpRequest(options)
  }
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), options.timeoutMs ?? 30000)
  try {
    const res = await fetch(options.url, {
      method: options.method,
      headers: options.headers,
      body: options.body,
      credentials: 'include',
      signal: controller.signal
    })
    const body = await res.text()
    return {
      ok: res.ok,
      status: res.status,
      body
    }
  } catch (err) {
    const message =
      err instanceof DOMException && err.name === 'AbortError'
        ? '请求超时'
        : err instanceof Error
          ? err.message
          : '网络请求失败'
    return { ok: false, status: 0, body: '', networkError: message }
  } finally {
    window.clearTimeout(timer)
  }
}

function parseEnvelope<T>(response: HttpResponsePayload): T {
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

export async function fetchLoginDescriptor(serverUrl: string): Promise<LoginDescriptor> {
  const url = buildApiUrl(serverUrl, '/api/login')
  const res = await rawRequest({
    url,
    method: 'GET',
    headers: { 'Cache-Control': 'no-store' },
    timeoutMs: 12000
  })
  const data = parseEnvelope<LoginDescriptor>(res)
  if (!data || typeof data.brand !== 'string') {
    throw new ApiError('登录描述格式无效', res.status)
  }
  return data
}

export async function authSetup(
  serverUrl: string,
  username: string,
  password: string
): Promise<AuthSessionResult> {
  const url = buildApiUrl(serverUrl, '/api/auth/setup')
  const res = await rawRequest({
    url,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
    timeoutMs: 15000
  })
  return parseEnvelope<AuthSessionResult>(res)
}

export async function authLogin(
  serverUrl: string,
  username: string,
  password: string
): Promise<AuthSessionResult> {
  const url = buildApiUrl(serverUrl, '/api/auth/login')
  const res = await rawRequest({
    url,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
    timeoutMs: 15000
  })
  return parseEnvelope<AuthSessionResult>(res)
}

export async function authLogout(serverUrl: string, token?: string): Promise<void> {
  const url = buildApiUrl(serverUrl, '/api/auth/logout')
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  await rawRequest({
    url,
    method: 'POST',
    headers,
    body: '{}',
    timeoutMs: 8000
  }).catch(() => undefined)
}

export async function authMe(
  serverUrl: string,
  token?: string
): Promise<{ user: AdminUser; needs_setup: boolean }> {
  const url = buildApiUrl(serverUrl, '/api/auth/me')
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await rawRequest({
    url,
    method: 'GET',
    headers,
    timeoutMs: 12000
  })
  return parseEnvelope<{ user: AdminUser; needs_setup: boolean }>(res)
}

export type ManageScope = 'server' | (string & {})

export interface ManageCallOptions {
  serverUrl: string
  token?: string
  scope?: ManageScope
  timeoutMs?: number
  onUnauthorized?: () => void
}

export async function manageCall<T = Record<string, unknown>>(
  opts: ManageCallOptions,
  payload: Record<string, unknown>
): Promise<T> {
  const url = buildApiUrl(opts.serverUrl, '/api/manage')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  }
  if (opts.token) {
    headers.Authorization = `Bearer ${opts.token}`
  }
  if (opts.scope && opts.scope !== 'server') {
    headers['X-Traaauth-Software'] = opts.scope
  }
  const res = await rawRequest({
    url,
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    timeoutMs: opts.timeoutMs ?? 30000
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

export async function listSoftware(opts: ManageCallOptions): Promise<SoftwareSummary[]> {
  const data = await manageCall<{ apps: SoftwareSummary[] }>(
    { ...opts, scope: 'server' },
    { op: 'list' }
  )
  return Array.isArray(data.apps) ? data.apps : []
}

export async function createSoftware(
  opts: ManageCallOptions,
  name: string,
  settings?: SoftwareSettings
): Promise<SoftwareSummary> {
  return manageCall<SoftwareSummary>(
    { ...opts, scope: 'server' },
    { op: 'create', name, ...(settings ? { settings } : {}) }
  )
}

export async function editSoftware(
  opts: ManageCallOptions,
  app: Pick<SoftwareSummary, 'id' | 'revision'>,
  name: string,
  settings: SoftwareSettings
): Promise<SoftwareSummary> {
  return manageCall<SoftwareSummary>(
    { ...opts, scope: app.id },
    { op: 'edit', id: app.id, revision: app.revision, name, settings }
  )
}

export async function toggleSoftwareEnabled(
  opts: ManageCallOptions,
  app: Pick<SoftwareSummary, 'id' | 'revision'>,
  enabled: boolean
): Promise<SoftwareSummary> {
  return manageCall<SoftwareSummary>(
    { ...opts, scope: app.id },
    { op: 'enable', id: app.id, revision: app.revision, enabled }
  )
}

export async function deleteSoftware(
  opts: ManageCallOptions,
  app: Pick<SoftwareSummary, 'id' | 'revision'>
): Promise<{ id?: string }> {
  return manageCall(
    { ...opts, scope: app.id },
    { op: 'delete', id: app.id, revision: app.revision }
  )
}

export async function listAdmins(opts: ManageCallOptions): Promise<AdminUser[]> {
  const data = await manageCall<{ items?: AdminUser[] }>(
    { ...opts, scope: 'server' },
    { op: 'admin_list' }
  )
  return Array.isArray(data.items) ? data.items : []
}

export async function createAdmin(
  opts: ManageCallOptions,
  input: {
    username: string
    password: string
    role?: 'owner' | 'admin'
    permissions?: MemberPermissions
  }
): Promise<AdminUser> {
  return manageCall<AdminUser>(
    { ...opts, scope: 'server' },
    { op: 'admin_create', input }
  )
}

export async function updateAdmin(
  opts: ManageCallOptions,
  input: {
    id: string
    enabled?: boolean
    role?: 'owner' | 'admin'
    password?: string
    permissions?: MemberPermissions
  }
): Promise<AdminUser> {
  return manageCall<AdminUser>(
    { ...opts, scope: 'server' },
    { op: 'admin_update', input }
  )
}

export async function deleteAdmin(opts: ManageCallOptions, id: string): Promise<{ id: string }> {
  return manageCall<{ id: string }>(
    { ...opts, scope: 'server' },
    { op: 'admin_delete', input: { id } }
  )
}

export async function changeMyPassword(
  opts: ManageCallOptions,
  current_password: string,
  new_password: string
): Promise<{ ok: boolean }> {
  return manageCall<{ ok: boolean }>(
    { ...opts, scope: 'server' },
    { op: 'admin_change_password', input: { current_password, new_password } }
  )
}

export async function invokeSoftwareAction<T = Record<string, unknown>>(
  opts: ManageCallOptions,
  app: Pick<SoftwareSummary, 'id' | 'revision'>,
  action: string,
  input: Record<string, unknown> = {}
): Promise<T> {
  return manageCall<T>(
    { ...opts, scope: app.id },
    { op: 'invoke', id: app.id, revision: app.revision, action, input }
  )
}

export async function fetchRuntimeConfig(
  opts: ManageCallOptions,
  scope: ManageScope,
  params: { index_only?: boolean; version?: string; watch?: boolean } = {}
): Promise<RuntimeConfigSnapshot> {
  return manageCall<RuntimeConfigSnapshot>(
    { ...opts, scope, timeoutMs: params.watch ? 65000 : 30000 },
    { op: 'runtime_config', ...params }
  )
}

export async function readResourceFile(
  opts: ManageCallOptions,
  scope: ManageScope,
  path: string,
  binary = false
): Promise<{ path: string; text?: string; source?: string; size?: number; large?: boolean }> {
  return manageCall(
    { ...opts, scope },
    { op: 'read_resource', path, ...(binary ? { binary: true } : {}) }
  )
}

export async function saveResourceFile(
  opts: ManageCallOptions,
  scope: ManageScope,
  path: string,
  expected: string,
  source: string
): Promise<{ path?: string; unchanged?: boolean; app?: SoftwareSummary; effect?: string }> {
  return manageCall(
    { ...opts, scope },
    { op: 'save_source', path, expected, source }
  )
}

export async function createResourceEntry(
  opts: ManageCallOptions,
  scope: ManageScope,
  parent: string,
  name: string,
  folder: boolean
): Promise<{ path: string }> {
  return manageCall({ ...opts, scope }, { op: 'create_source', parent, name, folder })
}

export async function moveResourceEntry(
  opts: ManageCallOptions,
  scope: ManageScope,
  path: string,
  parent: string,
  name: string
): Promise<{ path: string }> {
  return manageCall({ ...opts, scope }, { op: 'move_source', path, parent, name })
}

export async function deleteResourceEntry(
  opts: ManageCallOptions,
  scope: ManageScope,
  path: string
): Promise<Record<string, unknown>> {
  return manageCall({ ...opts, scope }, { op: 'delete_source', path })
}

export async function uploadResourceChunked(
  opts: ManageCallOptions,
  scope: ManageScope,
  path: string,
  base64Full: string,
  expected?: string
): Promise<{ path: string }> {
  const binaryString = atob(base64Full)
  const bytes = new Uint8Array(binaryString.length)
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i)
  }
  const chunkSize = 192 * 1024
  const totalSize = bytes.length
  let offset = 0
  let transfer: string | undefined

  if (totalSize === 0) {
    return manageCall<{ path: string }>(
      { ...opts, scope },
      {
        op: 'import_resource',
        path,
        size: 0,
        offset: 0,
        source: '',
        ...(expected ? { expected } : {})
      }
    )
  }

  while (offset < totalSize) {
    const slice = bytes.subarray(offset, Math.min(offset + chunkSize, totalSize))
    let chunkStr = ''
    for (let i = 0; i < slice.length; i++) {
      chunkStr += String.fromCharCode(slice[i])
    }
    const encoded = btoa(chunkStr)
    const payload: Record<string, unknown> = {
      op: 'import_resource',
      path,
      size: totalSize,
      offset,
      source: encoded
    }
    if (transfer) {
      payload.transfer = transfer
    } else if (expected) {
      payload.expected = expected
    }
    const res = await manageCall<{ transfer?: string; path?: string }>(
      { ...opts, scope },
      payload
    )
    if (res.transfer) transfer = res.transfer
    offset += slice.length
    if (offset >= totalSize) {
      return { path: res.path || path }
    }
  }
  return { path }
}

const WEB_PREFS_KEY = 'traaauth:web-preferences:v1'

export async function loadHostPreferences(): Promise<HostPreferences> {
  if (window.traaHost) {
    return window.traaHost.getPreferences()
  }
  try {
    const raw = localStorage.getItem(WEB_PREFS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<HostPreferences>
      return {
        servers: [],
        theme: parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : 'system',
        sidebarCollapsed: Boolean(parsed.sidebarCollapsed),
        pinnedSoftware: parsed.pinnedSoftware || {},
        softwareLastOpened: parsed.softwareLastOpened || {}
      }
    }
  } catch {
    // 忽略本地存储读取异常
  }
  return {
    servers: [],
    theme: 'system',
    sidebarCollapsed: false,
    pinnedSoftware: {},
    softwareLastOpened: {}
  }
}

export async function saveHostPreferences(next: HostPreferences): Promise<HostPreferences> {
  if (typeof window !== 'undefined' && window.traaHost) {
    return window.traaHost.savePreferences(next)
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WEB_PREFS_KEY, JSON.stringify(next))
    }
  } catch {
    // 忽略存储空间不足
  }
  return next
}

export async function canStoreCredentials(): Promise<boolean> {
  if (!window.traaHost) return false
  return window.traaHost.canStoreCredentials()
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

export async function loadSavedCredentials(
  url: string,
  username?: string
): Promise<SavedCredentials | null> {
  if (typeof window === 'undefined' || !window.traaHost) return null
  const acctKey = serverAccountKey(url, username)
  if (!acctKey) return null
  return window.traaHost.getSavedCredentials(acctKey)
}

export async function saveServerCredentials(
  url: string,
  cred: SavedCredentials
): Promise<boolean> {
  if (typeof window === 'undefined' || !window.traaHost) return false
  const key = serverAccountKey(url, cred.username)
  if (!key || !cred.username || !cred.password) return false
  return window.traaHost.saveCredentials(key, cred)
}

export async function deleteServerCredentials(url: string, username?: string): Promise<void> {
  if (typeof window === 'undefined' || !window.traaHost) return
  const acctKey = serverAccountKey(url, username)
  if (!acctKey) return
  await window.traaHost.deleteCredentials(acctKey)
}

export async function listSavedCredentialUrls(): Promise<string[]> {
  if (!window.traaHost) return []
  return window.traaHost.listSavedCredentialUrls()
}

export async function hostOpenFile(opts?: {
  binary?: boolean
  maxBytes?: number
  filters?: Array<{ name: string; extensions: string[] }>
}): Promise<OpenedFileResult> {
  if (window.traaHost) {
    return window.traaHost.openFile(opts)
  }
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    if (opts?.filters?.length) {
      input.accept = opts.filters.flatMap((f) => f.extensions.map((ext) => `.${ext}`)).join(',')
    }
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) {
        resolve({ canceled: true })
        return
      }
      const limit = opts?.maxBytes ?? 8 * 1024 * 1024
      if (file.size > limit) {
        resolve({
          canceled: false,
          error: `文件大小超过上限（${Math.round(limit / 1024 / 1024)} MiB）`
        })
        return
      }
      try {
        if (opts?.binary) {
          const buf = await file.arrayBuffer()
          const bytes = new Uint8Array(buf)
          let str = ''
          for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i])
          resolve({ canceled: false, name: file.name, size: file.size, base64: btoa(str) })
        } else {
          const text = await file.text()
          resolve({ canceled: false, name: file.name, size: file.size, text })
        }
      } catch (err) {
        resolve({
          canceled: false,
          error: err instanceof Error ? err.message : '读取文件失败'
        })
      }
    }
    input.oncancel = () => resolve({ canceled: true })
    input.click()
  })
}

export async function hostSaveFile(opts: {
  defaultName: string
  content: string
  base64?: boolean
}): Promise<SaveFileResult> {
  if (window.traaHost) {
    return window.traaHost.saveFile(opts)
  }
  try {
    let blob: Blob
    if (opts.base64) {
      const raw = atob(opts.content)
      const bytes = new Uint8Array(raw.length)
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
      blob = new Blob([bytes])
    } else {
      blob = new Blob([opts.content], { type: 'text/plain;charset=utf-8' })
    }
    const href = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = href
    a.download = opts.defaultName
    a.click()
    URL.revokeObjectURL(href)
    return { canceled: false, path: opts.defaultName }
  } catch (err) {
    return {
      canceled: false,
      error: err instanceof Error ? err.message : '保存文件失败'
    }
  }
}
