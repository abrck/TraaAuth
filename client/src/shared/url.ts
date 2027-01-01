import type { HostPreferences } from './types'

export const DEFAULT_MAX_FILE_BYTES = 8 * 1024 * 1024
export const DEFAULT_HTTP_TIMEOUT_MS = 30000

export function createDefaultPreferences(): HostPreferences {
  return {
    servers: [],
    autoLogin: false,
    theme: 'system',
    sidebarCollapsed: false,
    pinnedSoftware: {},
    softwareLastOpened: {}
  }
}

export function normalizeServerUrl(raw?: string | null): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}

export function serverAccountKey(url: string, username?: string): string {
  const normalized = normalizeServerUrl(url)
  if (!normalized) return ''
  const user = (username || '').trim().toLowerCase()
  return user ? `${normalized}::${user}` : normalized
}
