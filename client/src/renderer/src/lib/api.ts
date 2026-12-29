import type {
  HostPreferences,
  HttpRequestOptions,
  HttpResponsePayload,
  LoginDescriptor,
  OpenedFileResult,
  RuntimeConfigSnapshot,
  SaveFileResult,
  SoftwareSettings,
  SoftwareSummary
} from '@shared/types'

export class ApiError extends Error {
  status: number
  isAuthError: boolean
  isConflict: boolean

  constructor(message: string, status = 0) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.isAuthError = status === 401
    this.isConflict = status === 409
  }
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
    const parsed = new URL(normalizeServerUrl(rawUrl))
    if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
      if (parsed.port) return Number(parsed.port)
      return parsed.protocol === 'https:' ? 443 : 80
    }
  } catch {
    return undefined
  }
  return undefined
}

function requireHost() {
  if (!window.traaHost) {
    throw new ApiError('当前环境缺少 Electron 宿主桥接（window.traaHost）', 0)
  }
  return window.traaHost
}

async function rawRequest(options: HttpRequestOptions): Promise<HttpResponsePayload> {
  return requireHost().httpRequest(options)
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
  const base = normalizeServerUrl(serverUrl)
  if (!base) {
    throw new ApiError('请输入管理地址', 400)
  }
  const res = await rawRequest({
    url: `${base}/api/login`,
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

export type ManageScope = 'server' | 'workbench' | 'maintenance' | string

export interface ManageCallOptions {
  serverUrl: string
  token: string
  scope?: ManageScope
  timeoutMs?: number
  onUnauthorized?: () => void
}

export async function manageCall<T = Record<string, unknown>>(
  opts: ManageCallOptions,
  payload: Record<string, unknown>
): Promise<T> {
  const base = normalizeServerUrl(opts.serverUrl)
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${opts.token}`
  }
  if (opts.scope && opts.scope !== 'server') {
    headers['X-Traaauth-Software'] = opts.scope
  }
  const res = await rawRequest({
    url: `${base}/api/manage`,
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
  // Base64 -> Uint8Array，每块最多 192 KiB（低于服务端 256 KiB 解码上限）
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
    const res = await manageCall<{ path: string }>(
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
    return res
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

export async function loadHostPreferences(): Promise<HostPreferences> {
  return requireHost().getPreferences()
}

export async function saveHostPreferences(next: HostPreferences): Promise<HostPreferences> {
  return requireHost().savePreferences(next)
}

export async function hostOpenFile(opts?: {
  binary?: boolean
  maxBytes?: number
  filters?: Array<{ name: string; extensions: string[] }>
}): Promise<OpenedFileResult> {
  return requireHost().openFile(opts)
}

export async function hostSaveFile(opts: {
  defaultName: string
  content: string
  base64?: boolean
}): Promise<SaveFileResult> {
  return requireHost().saveFile(opts)
}
