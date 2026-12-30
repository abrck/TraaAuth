import type {
  DiagnosticRecord,
  SoftwareSettings,
  SoftwareSummary
} from '@shared/types'
import { apiRequest, type ApiCallOptions } from './http'

function appBase(appId: string): string {
  return `/api/apps/${encodeURIComponent(appId)}`
}

export async function listSoftware(opts: ApiCallOptions): Promise<SoftwareSummary[]> {
  const data = await apiRequest<{ apps?: SoftwareSummary[] }>(opts, {
    method: 'GET',
    path: '/api/apps'
  })
  return Array.isArray(data.apps) ? data.apps : []
}

export async function getSoftwareDetail(
  opts: ApiCallOptions,
  appId: string
): Promise<SoftwareSummary & { actions?: { public: string[]; manage: string[] } }> {
  return apiRequest(opts, {
    method: 'GET',
    path: appBase(appId)
  })
}

export async function createSoftware(
  opts: ApiCallOptions,
  name: string,
  settings?: SoftwareSettings
): Promise<SoftwareSummary> {
  return apiRequest<SoftwareSummary>(opts, {
    method: 'POST',
    path: '/api/apps',
    body: { name, ...(settings ? { settings } : {}) }
  })
}

export async function editSoftware(
  opts: ApiCallOptions,
  app: Pick<SoftwareSummary, 'id' | 'revision'>,
  name: string,
  settings: SoftwareSettings
): Promise<SoftwareSummary> {
  return apiRequest<SoftwareSummary>(opts, {
    method: 'PUT',
    path: appBase(app.id),
    body: { name, settings, revision: app.revision }
  })
}

export async function toggleSoftwareEnabled(
  opts: ApiCallOptions,
  app: Pick<SoftwareSummary, 'id' | 'revision'>,
  enabled: boolean
): Promise<SoftwareSummary> {
  return apiRequest<SoftwareSummary>(opts, {
    method: 'PUT',
    path: appBase(app.id),
    body: { enabled, revision: app.revision }
  })
}

export async function deleteSoftware(
  opts: ApiCallOptions,
  app: Pick<SoftwareSummary, 'id' | 'revision'>
): Promise<{ id?: string }> {
  return apiRequest<{ id?: string }>(opts, {
    method: 'DELETE',
    path: appBase(app.id),
    query: { revision: app.revision }
  })
}

export async function invokeSoftwareAction<T = Record<string, unknown>>(
  opts: ApiCallOptions,
  app: Pick<SoftwareSummary, 'id' | 'revision'>,
  action: string,
  input: Record<string, unknown> = {}
): Promise<T> {
  return apiRequest<T>(opts, {
    method: 'POST',
    path: `${appBase(app.id)}/invoke/${encodeURIComponent(action)}`,
    headers: { 'X-TraaAuth-Revision': String(app.revision) },
    body: input
  })
}

export async function listDiagnostics(
  opts: ApiCallOptions,
  app: Pick<SoftwareSummary, 'id' | 'revision'>
): Promise<{ items: DiagnosticRecord[] }> {
  const data = await apiRequest<{ items?: DiagnosticRecord[] }>(opts, {
    method: 'GET',
    path: `${appBase(app.id)}/diagnostics`,
    query: { revision: app.revision }
  })
  return { items: Array.isArray(data.items) ? data.items : [] }
}

export async function clearDiagnostics(
  opts: ApiCallOptions,
  appId: string
): Promise<{ cleared: boolean }> {
  return apiRequest<{ cleared: boolean }>(opts, {
    method: 'DELETE',
    path: `${appBase(appId)}/diagnostics`
  })
}
