import type { AdminUser, AuthSessionResult, LoginDescriptor } from '@shared/types'
import { ApiError, apiRequest } from './http'

export async function fetchLoginDescriptor(serverUrl: string): Promise<LoginDescriptor> {
  const data = await apiRequest<LoginDescriptor>(
    { serverUrl, timeoutMs: 12000 },
    {
      method: 'GET',
      path: '/api/login',
      headers: { 'Cache-Control': 'no-store' },
      skipAuth: true
    }
  )
  if (!data || typeof data.brand !== 'string') {
    throw new ApiError('登录描述格式无效', 500)
  }
  return data
}

export async function authSetup(
  serverUrl: string,
  username: string,
  password: string,
  setupToken?: string
): Promise<AuthSessionResult> {
  return apiRequest<AuthSessionResult>(
    { serverUrl, timeoutMs: 15000 },
    {
      method: 'POST',
      path: '/api/auth/setup',
      body: {
        username,
        password,
        ...(setupToken?.trim() ? { setup_token: setupToken.trim() } : {})
      },
      skipAuth: true
    }
  )
}

export async function authLogin(
  serverUrl: string,
  username: string,
  password: string
): Promise<AuthSessionResult> {
  return apiRequest<AuthSessionResult>(
    { serverUrl, timeoutMs: 15000 },
    {
      method: 'POST',
      path: '/api/auth/login',
      body: { username, password },
      skipAuth: true
    }
  )
}

export async function authLogout(serverUrl: string, token?: string): Promise<void> {
  await apiRequest<{ ok: boolean }>(
    { serverUrl, token, timeoutMs: 8000 },
    {
      method: 'POST',
      path: '/api/auth/logout',
      body: {}
    }
  ).catch(() => undefined)
}

export async function authMe(
  serverUrl: string,
  token?: string
): Promise<{ user: AdminUser; needs_setup: boolean }> {
  return apiRequest<{ user: AdminUser; needs_setup: boolean }>(
    { serverUrl, token, timeoutMs: 12000 },
    {
      method: 'GET',
      path: '/api/auth/me',
      headers: { 'Cache-Control': 'no-store' }
    }
  )
}
