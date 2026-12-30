import type {
  AdminUser,
  MemberPermissions,
  SecurityAuditItem,
  ServerLogItem
} from '@shared/types'
import { apiRequest, type ApiCallOptions } from './http'

export async function getSystemSettings(opts: ApiCallOptions): Promise<{ brand: string }> {
  return apiRequest<{ brand: string }>(opts, {
    method: 'GET',
    path: '/api/system/settings'
  })
}

export async function saveSystemBrand(
  opts: ApiCallOptions,
  brand: string
): Promise<{ brand: string }> {
  return apiRequest<{ brand: string }>(opts, {
    method: 'PUT',
    path: '/api/system/settings',
    body: { brand }
  })
}

export async function fetchServerLogs(
  opts: ApiCallOptions,
  params?: { after?: number; started?: number }
): Promise<{ started?: number; first?: number; items: ServerLogItem[] }> {
  const data = await apiRequest<{ started?: number; first?: number; items?: ServerLogItem[] }>(
    opts,
    {
      method: 'GET',
      path: '/api/system/logs',
      query: params
    }
  )
  return {
    started: data.started,
    first: data.first,
    items: Array.isArray(data.items) ? data.items : []
  }
}

export async function listSecurityAudit(
  opts: ApiCallOptions,
  params?: { category?: string; actor?: string; after?: number; from?: number; to?: number; limit?: number }
): Promise<{ first?: number; items: SecurityAuditItem[] }> {
  const data = await apiRequest<{ first?: number; items?: SecurityAuditItem[] }>(opts, {
    method: 'GET',
    path: '/api/system/audit',
    query: params
  })
  return {
    first: data.first,
    items: Array.isArray(data.items) ? data.items : []
  }
}

export async function fetchSigningKey(opts: ApiCallOptions): Promise<{ public_key?: string }> {
  return apiRequest<{ public_key?: string }>(opts, {
    method: 'GET',
    path: '/api/system/signing-key'
  })
}

export async function listAdmins(opts: ApiCallOptions): Promise<AdminUser[]> {
  const data = await apiRequest<{ items?: AdminUser[] }>(opts, {
    method: 'GET',
    path: '/api/system/admins'
  })
  return Array.isArray(data.items) ? data.items : []
}

export async function createAdmin(
  opts: ApiCallOptions,
  input: {
    username: string
    password: string
    role?: 'owner' | 'admin'
    permissions?: MemberPermissions
  }
): Promise<AdminUser> {
  return apiRequest<AdminUser>(opts, {
    method: 'POST',
    path: '/api/system/admins',
    body: input
  })
}

export async function updateAdmin(
  opts: ApiCallOptions,
  username: string,
  input: {
    enabled?: boolean
    role?: 'owner' | 'admin'
    password?: string
    permissions?: MemberPermissions
  }
): Promise<AdminUser> {
  return apiRequest<AdminUser>(opts, {
    method: 'PUT',
    path: `/api/system/admins/${encodeURIComponent(username)}`,
    body: input
  })
}

export async function deleteAdmin(opts: ApiCallOptions, username: string): Promise<{ id: string }> {
  return apiRequest<{ id: string }>(opts, {
    method: 'DELETE',
    path: `/api/system/admins/${encodeURIComponent(username)}`
  })
}

export async function changeMyPassword(
  opts: ApiCallOptions,
  current_password: string,
  new_password: string
): Promise<{ ok: boolean }> {
  return apiRequest<{ ok: boolean }>(opts, {
    method: 'POST',
    path: '/api/system/admins/password',
    body: { current_password, new_password }
  })
}

