import { app, safeStorage } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { HostPreferences, SavedCredentials } from '../shared/types'

const DEFAULT_PREFERENCES: HostPreferences = {
  servers: [],
  autoLogin: false,
  theme: 'system',
  sidebarCollapsed: false,
  pinnedSoftware: {},
  softwareLastOpened: {}
}

function userDataFile(filename: string): string {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  return join(dir, filename)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sanitizeStringListMap(input: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  if (!isPlainObject(input)) return out
  for (const [key, value] of Object.entries(input)) {
    if (Array.isArray(value)) {
      out[key] = value
        .filter((item): item is string => typeof item === 'string' && item.length > 0)
        .slice(0, 200)
    }
  }
  return out
}

function sanitizeTimestampMap(input: unknown): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {}
  if (!isPlainObject(input)) return out
  for (const [serverKey, inner] of Object.entries(input)) {
    if (!isPlainObject(inner)) continue
    const timestamps: Record<string, number> = {}
    for (const [swId, ts] of Object.entries(inner)) {
      if (typeof ts === 'number' && Number.isFinite(ts)) {
        timestamps[swId] = ts
      }
    }
    out[serverKey] = timestamps
  }
  return out
}

function sanitizeTheme(raw: unknown): HostPreferences['theme'] {
  return raw === 'light' || raw === 'dark' ? raw : 'system'
}

function sanitizeServers(input: unknown): HostPreferences['servers'] {
  if (!Array.isArray(input)) return []
  const out: HostPreferences['servers'] = []
  for (const item of input) {
    if (!isPlainObject(item) || typeof item.url !== 'string') continue
    const url = item.url.trim()
    if (!url) continue
    out.push({
      url,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : undefined,
      brand: typeof item.brand === 'string' ? item.brand : undefined,
      username:
        typeof item.username === 'string' && item.username.trim()
          ? item.username.trim()
          : undefined,
      lastConnectedAt:
        typeof item.lastConnectedAt === 'number' && Number.isFinite(item.lastConnectedAt)
          ? item.lastConnectedAt
          : undefined
    })
    if (out.length >= 30) break
  }
  return out
}

function sanitizePreferences(input: Partial<HostPreferences>): HostPreferences {
  return {
    servers: sanitizeServers(input.servers),
    lastAccountKey: typeof input.lastAccountKey === 'string' ? input.lastAccountKey : undefined,
    autoLogin: Boolean(input.autoLogin),
    theme: sanitizeTheme(input.theme),
    sidebarCollapsed: Boolean(input.sidebarCollapsed),
    pinnedSoftware: sanitizeStringListMap(input.pinnedSoftware),
    softwareLastOpened: sanitizeTimestampMap(input.softwareLastOpened)
  }
}

export function readPreferences(): HostPreferences {
  try {
    const raw = readFileSync(userDataFile('preferences.json'), 'utf8')
    return sanitizePreferences(JSON.parse(raw) as Partial<HostPreferences>)
  } catch {
    return { ...DEFAULT_PREFERENCES, pinnedSoftware: {}, softwareLastOpened: {} }
  }
}

export function writePreferences(next: HostPreferences): HostPreferences {
  const sanitized = sanitizePreferences(next)
  writeFileSync(userDataFile('preferences.json'), JSON.stringify(sanitized, null, 2), 'utf8')
  return sanitized
}

function readCredentialMap(): Record<string, string> {
  try {
    const parsed = JSON.parse(readFileSync(userDataFile('credentials.json'), 'utf8')) as unknown
    if (!isPlainObject(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && value.length > 0) {
        out[key] = value
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeCredentialMap(map: Record<string, string>): void {
  writeFileSync(userDataFile('credentials.json'), JSON.stringify(map, null, 2), {
    encoding: 'utf8',
    mode: 0o600
  })
}

export function canStoreCredentials(): boolean {
  return safeStorage.isEncryptionAvailable()
}

export function getSavedCredentials(key: string): SavedCredentials | null {
  if (!key || !safeStorage.isEncryptionAvailable()) return null
  const encoded = readCredentialMap()[key]
  if (!encoded) return null
  try {
    const raw = safeStorage.decryptString(Buffer.from(encoded, 'base64'))
    const parsed = JSON.parse(raw) as Partial<SavedCredentials>
    if (typeof parsed?.username === 'string' && typeof parsed?.password === 'string') {
      return { username: parsed.username, password: parsed.password }
    }
    return null
  } catch {
    return null
  }
}

export function saveEncryptedCredentials(key: string, cred: SavedCredentials): boolean {
  if (!key || !cred?.username || !cred?.password || !safeStorage.isEncryptionAvailable()) {
    return false
  }
  const encrypted = safeStorage
    .encryptString(JSON.stringify({ username: cred.username, password: cred.password }))
    .toString('base64')
  const map = readCredentialMap()
  map[key] = encrypted
  writeCredentialMap(map)
  return true
}

export function deleteSavedCredentials(key: string): void {
  if (!key) return
  const map = readCredentialMap()
  if (key in map) {
    delete map[key]
    writeCredentialMap(map)
  }
}

export function listSavedCredentialKeys(): string[] {
  return Object.keys(readCredentialMap())
}
