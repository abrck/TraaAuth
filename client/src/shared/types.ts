export type ThemePreference = 'system' | 'light' | 'dark'
export type DensityPreference = 'comfortable' | 'compact'

export interface SavedServer {
  url: string
  brand?: string
  note?: string
  lastConnectedAt?: number
}

export interface HostPreferences {
  servers: SavedServer[]
  lastServerUrl?: string
  theme: ThemePreference
  density: DensityPreference
  sidebarCollapsed: boolean
}

export interface HttpRequestOptions {
  url: string
  method: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
}

export interface HttpResponsePayload {
  ok: boolean
  status: number
  body: string
  networkError?: string
}

export interface OpenedFileResult {
  canceled: boolean
  name?: string
  size?: number
  text?: string
  base64?: string
  error?: string
}

export interface SaveFileResult {
  canceled: boolean
  path?: string
  error?: string
}

export interface SoftwareSettings {
  description?: string
  verify_device?: boolean
  free_mode?: boolean
  verify_interval?: number | null
  session_timeout?: number | null
  unbind_policy?: 'clear' | 'reset' | 'add' | 'subtract'
  unbind_hours?: number | null
  auto_update?: boolean
  version?: string
  update_url?: string
  [key: string]: unknown
}

export interface SoftwareSummary {
  id: string
  name: string
  enabled: boolean
  revision: number
  created?: number
  updated?: number
  settings: SoftwareSettings
}

export interface LoginDescriptor {
  brand: string
}

export interface ServerLogItem {
  id?: number
  time: number
  level: string
  source: string
  message: string
}

export interface DatabaseSpace {
  name: string
  system: boolean
  fields: Array<{ name: string; type: string }>
  indexes: Array<{ name: string; type: string }>
}

export interface DashboardDailyItem {
  day: string
  created: number
  activated: number
}

export interface DashboardData {
  total: number
  activated_count: number
  sessions: number
  status: {
    unused: number
    active: number
    expired: number
    frozen: number
    banned: number
  }
  items: DashboardDailyItem[]
}

export interface LicenseRecord {
  id: string
  key: string
  status: 'unused' | 'active' | 'expired' | 'frozen' | 'banned'
  created?: number
  activated?: number | null
  expires?: number | null
  hours?: number | null
  days?: number | null
  bound?: number
  max_devices?: number
  sessions?: number
  session_limit?: number
  max_sessions?: number
  unbinds?: number
  unbind_effect?: string
  online?: boolean
  note?: string
  frozen?: number | null
  banned?: boolean
}

export interface SessionRecord {
  id: string
  status: string
  key?: string
  license?: string
  device?: string
  ip?: string
  started?: number
  touched?: number
  ended?: number
  timeout?: number
  verify_interval?: number
  retained_until?: number
}

export interface DeviceRecord {
  device: string
  online: boolean
  key?: string
  license: string
  ip?: string
  uses?: number
  touched?: number
  unbind_effect?: string
}

export interface AuditRecord {
  serial?: number
  time: number
  action: string
  key?: string
  license?: string
  device?: string
  session_id?: string
  ip?: string
}

export interface DataListRow {
  key: string
  type: string
  preview: string
}

export interface DiagnosticRecord {
  serial?: number
  time: number
  first?: number
  count?: number
  action?: string
  path?: string
  line?: number
  revision?: number
  message: string
}

export interface RuntimeConfigSnapshot {
  version?: string
  entries?: string[]
  stamps?: Record<string, string>
  brand?: string
  maintenance?: boolean
  writable?: string[]
  writableFiles?: string[]
  protected?: string[]
  coreEffect?: string
  project_error?: string
}

export interface CustomPageMeta {
  id: string
  path: string
  title: string
  icon?: string
  description?: string
  replace?: string
  kind: 'tsx' | 'html'
  source?: string
}
