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
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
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

export type AuthMode = 'key' | 'password' | 'mixed'

export interface SoftwareSettings {
  description?: string
  auth_mode?: AuthMode
  register_policy?: 'open' | 'disabled' | 'require_key'
  verify_interval?: number | null
  session_timeout?: number | null
  unbind_policy?: 'clear' | 'reset' | 'add' | 'subtract'
  unbind_hours?: number | null
  unbind_cooldown_hours?: number | null
  fuzzy_device_threshold?: number | null
  block_vm?: boolean
  block_debugger?: boolean
  require_attestation?: boolean
  attestation_action?: 'disconnect' | 'degrade'
  attest_secret?: string
  attest_digests?: string[]
  attest_probes?: Array<{ offset: number; length: number; digest: string }>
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
  serial?: number
  time: number
  level: string
  source: string
  message: string
  operator?: string
}

export interface SecurityAuditItem {
  serial: number
  time: number
  category: string
  action: string
  actor?: string
  ip?: string
  target?: string
  result: string
  detail: string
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
  requires?: 'password' | 'key'
  description?: string
}
