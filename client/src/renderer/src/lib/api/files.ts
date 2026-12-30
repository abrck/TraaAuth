import type { RuntimeConfigSnapshot, SoftwareSummary } from '@shared/types'
import { apiRequest, type ApiCallOptions } from './http'

function filesBase(appId: string): string {
  return `/api/apps/${encodeURIComponent(appId)}/files`
}

export async function fetchAppFiles(
  opts: ApiCallOptions,
  appId: string,
  params: { index_only?: boolean; version?: string; watch?: boolean } = {}
): Promise<RuntimeConfigSnapshot> {
  return apiRequest<RuntimeConfigSnapshot>(opts, {
    method: 'GET',
    path: filesBase(appId),
    query: {
      version: params.version,
      watch: params.watch ? true : undefined,
      index_only: params.index_only ? true : undefined
    },
    timeoutMs: params.watch ? 65000 : 30000
  })
}

export async function readResourceFile(
  opts: ApiCallOptions,
  appId: string,
  path: string,
  binary = false
): Promise<{ path: string; text?: string; source?: string; size?: number; large?: boolean }> {
  return apiRequest(opts, {
    method: 'GET',
    path: `${filesBase(appId)}/content`,
    query: { path, binary: binary ? true : undefined }
  })
}

export async function saveResourceFile(
  opts: ApiCallOptions,
  appId: string,
  path: string,
  expected: string,
  source: string
): Promise<{ path?: string; unchanged?: boolean; app?: SoftwareSummary }> {
  return apiRequest(opts, {
    method: 'PUT',
    path: `${filesBase(appId)}/content`,
    body: { path, expected, source }
  })
}

export async function createResourceEntry(
  opts: ApiCallOptions,
  appId: string,
  parent: string,
  name: string,
  folder: boolean
): Promise<{ path: string }> {
  return apiRequest<{ path: string }>(opts, {
    method: 'POST',
    path: filesBase(appId),
    body: { parent, name, folder }
  })
}

export async function moveResourceEntry(
  opts: ApiCallOptions,
  appId: string,
  path: string,
  parent: string,
  name: string
): Promise<{ path: string }> {
  return apiRequest<{ path: string }>(opts, {
    method: 'POST',
    path: `${filesBase(appId)}/move`,
    body: { path, parent, name }
  })
}

export async function deleteResourceEntry(
  opts: ApiCallOptions,
  appId: string,
  path: string
): Promise<{ path: string }> {
  return apiRequest<{ path: string }>(opts, {
    method: 'DELETE',
    path: filesBase(appId),
    query: { path }
  })
}

export async function uploadResourceChunked(
  opts: ApiCallOptions,
  appId: string,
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
    return apiRequest<{ path: string }>(opts, {
      method: 'POST',
      path: `${filesBase(appId)}/upload`,
      body: {
        path,
        size: 0,
        offset: 0,
        source: '',
        ...(expected ? { expected } : {})
      }
    })
  }

  while (offset < totalSize) {
    const slice = bytes.subarray(offset, Math.min(offset + chunkSize, totalSize))
    let chunkStr = ''
    for (let i = 0; i < slice.length; i++) {
      chunkStr += String.fromCharCode(slice[i])
    }
    const payload: Record<string, unknown> = {
      path,
      size: totalSize,
      offset,
      source: btoa(chunkStr)
    }
    if (transfer) {
      payload.transfer = transfer
    } else if (expected) {
      payload.expected = expected
    }
    const res = await apiRequest<{ transfer?: string; path?: string }>(opts, {
      method: 'POST',
      path: `${filesBase(appId)}/upload`,
      body: payload
    })
    if (res.transfer) transfer = res.transfer
    offset += slice.length
    if (offset >= totalSize) {
      return { path: res.path || path }
    }
  }
  return { path }
}
