export type ThemePreference = 'system' | 'light' | 'dark'

export interface SavedServer {
  url: string
  name?: string
  brand?: string
  username?: string
  lastConnectedAt?: number
}

export interface SavedCredentials {
  username: string
  password: string
}

export interface HostPreferences {
  servers: SavedServer[]
  lastAccountKey?: string
  autoLogin?: boolean
  theme: ThemePreference
  sidebarCollapsed: boolean
  pinnedSoftware?: Record<string, string[]>
  softwareLastOpened?: Record<string, Record<string, number>>
}

export type PermissionCapability =
  | 'licenses'
  | 'sessions'
  | 'settings'
  | 'resources'
  | 'software_manage'

export interface MemberPermissions {
  all_apps: boolean
  app_ids: string[]
  licenses: boolean
  sessions: boolean
  settings: boolean
  resources: boolean
  software_manage: boolean
}

export interface AdminUser {
  id: string
  username: string
  role: 'owner' | 'admin'
  enabled: boolean
  created_at?: number
  updated_at?: number
  permissions?: MemberPermissions
}

export interface AuthSessionResult {
  token: string
  expires_at?: number
  user: AdminUser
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
  needs_setup?: boolean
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
  indexes: Array<{
    name: string
    type: string
    primary?: boolean
    unique?: boolean
    parts?: Array<{
      field: number
      type: string
      path?: string
      order?: string
    }>
  }>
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
  brand?: string
  project_error?: string
}

export interface SoftwarePageMeta {
  id: `page:${string}`
  slug: string
  path: string
  title: string
  icon: string
  order: number
  perm?: PermissionCapability | 'licenses_or_sessions'
  description?: string
  kind: 'tsx' | 'html'
}
