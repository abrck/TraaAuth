export type LicenseStatus = 'unused' | 'active' | 'expired' | 'frozen' | 'banned' | 'renewed'

export type AuthMode = 'key' | 'password' | 'mixed'

export function resolveAuthMode(settings?: Record<string, unknown> | null): AuthMode {
  if (!settings) return 'key'
  if (
    settings.auth_mode === 'key' ||
    settings.auth_mode === 'password' ||
    settings.auth_mode === 'mixed'
  ) {
    return settings.auth_mode
  }
  const legacy = settings.auth_methods as { key?: boolean; password?: boolean } | undefined
  if (legacy && typeof legacy === 'object') {
    if (legacy.key && legacy.password) return 'mixed'
    if (legacy.password) return 'password'
  }
  return 'key'
}

export function isPasswordAuthEnabled(settings?: Record<string, unknown> | null): boolean {
  const mode = resolveAuthMode(settings)
  return mode === 'password' || mode === 'mixed'
}

export interface LicenseRecord {
  id: string
  key: string
  owner?: string
  status: LicenseStatus
  created?: number
  activated?: number | null
  expires?: number | null
  permanent?: boolean
  hours?: number | null
  days?: number | null
  bound?: number
  max_devices?: number
  sessions?: number
  unbinds?: number
  unbind_effect?: string
  online?: boolean
  note?: string
  card_type_id?: string
  card_type_name?: string
  card_type_disabled?: boolean
  renewed_into?: string
  redeemed_by?: string
  redeemed_at?: number
  entitlements?: string[]
  metadata?: Record<string, unknown>
  frozen?: number | null
  banned?: boolean
}

export interface LicenseDeviceInfo {
  device: string
  ip?: string
  uses?: number
  touched?: number
}

export interface OwnedLicenseDetail extends LicenseRecord {
  owner: string
  devices?: LicenseDeviceInfo[]
}

export type UserBestStatus = LicenseStatus | 'none'

export interface UserSummary {
  id: string
  username: string
  status: 'active' | 'banned'
  banned?: boolean
  created?: number
  last_login?: number
  last_ip?: string
  note?: string
  license_count: number
  active_license_count: number
  best_status: UserBestStatus
  best_expires?: number | null
  best_permanent?: boolean
  sessions?: number
  online?: boolean
}

export interface CardTypeRecord {
  id: string
  name: string
  enabled: boolean
  note?: string
  hours?: number
  length?: number
  prefix?: string
  max_devices?: number
  unbinds?: number
  entitlements?: string[]
  created?: number
  updated?: number
}

export type StatusBadgeVariant = 'default' | 'secondary' | 'outline' | 'destructive'

export const LICENSE_STATUS_META: Record<
  string,
  { label: string; variant: StatusBadgeVariant }
> = {
  unused: { label: '未使用', variant: 'outline' },
  active: { label: '使用中', variant: 'default' },
  renewed: { label: '已作续期券', variant: 'secondary' },
  expired: { label: '已过期', variant: 'secondary' },
  frozen: { label: '已冻结', variant: 'secondary' },
  banned: { label: '已封禁', variant: 'destructive' }
}

export const USER_STATUS_META: Record<
  string,
  { label: string; variant: StatusBadgeVariant }
> = {
  active: { label: '正常', variant: 'default' },
  banned: { label: '已封禁', variant: 'destructive' }
}

export const SESSION_STATUS_META: Record<
  string,
  { label: string; variant: StatusBadgeVariant }
> = {
  online: { label: '在线', variant: 'default' },
  offline: { label: '离线', variant: 'outline' },
  expired: { label: '已过期', variant: 'secondary' },
  timeout: { label: '已超时', variant: 'secondary' },
  disconnected: { label: '已断开', variant: 'outline' },
  logout: { label: '已退出', variant: 'outline' },
  attestation_failed: { label: '校验失败', variant: 'destructive' }
}

export function formatDeviceLimit(maxDevices?: number | null): string {
  if (maxDevices === 0) return '不限'
  return `${maxDevices ?? 1} 台`
}

export function formatCardTypeSummary(ct: CardTypeRecord): string {
  const parts = [
    ct.hours ? `${ct.hours} 小时` : '永久',
    `设备上限 ${formatDeviceLimit(ct.max_devices)}`,
    `解绑 ${ct.unbinds ?? 1} 次`
  ]
  if (ct.prefix) parts.push(`前缀 ${ct.prefix}`)
  if (Array.isArray(ct.entitlements) && ct.entitlements.length > 0) {
    parts.push(`权益：${ct.entitlements.join(', ')}`)
  }
  return parts.join(' · ')
}

export function formatUnixTime(seconds?: number | null, withSeconds = false): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return '—'
  const date = new Date(seconds * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  const base = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`
  return withSeconds ? `${base}:${pad(date.getSeconds())}` : base
}

export function formatUnixDate(seconds?: number | null): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return '—'
  const date = new Date(seconds * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function formatLicenseExpiry(
  card: Pick<LicenseRecord, 'expires' | 'hours' | 'days' | 'permanent'>
): string {
  if (card.permanent) return '永久'
  if (card.expires) return formatUnixTime(card.expires)
  if (card.hours) return `${card.hours}h`
  if (card.days) return `${card.days}天`
  return '永久'
}

export function formatUserBestExpiry(
  user: Pick<UserSummary, 'best_permanent' | 'best_expires' | 'best_status'>
): string {
  if (user.best_permanent) return '永久'
  if (user.best_expires) return formatUnixTime(user.best_expires)
  if (user.best_status === 'none') return '无归属卡'
  return '—'
}

export function getBestLicenseStatusMeta(status?: string): {
  label: string
  variant: StatusBadgeVariant
} {
  if (!status || status === 'none') {
    return { label: '无归属卡', variant: 'outline' }
  }
  return LICENSE_STATUS_META[status] || { label: status, variant: 'outline' }
}

export function maskSecret(value?: string | null): string {
  if (!value) return '—'
  const chars = Array.from(value)
  if (chars.length <= 4) return '••••'
  return `•••• ${chars.slice(-4).join('')}`
}

export function localTimezoneOffsetMinutes(): number {
  return -new Date().getTimezoneOffset()
}

export function parseOptionalNumber(raw: string): number | undefined {
  const t = raw.trim()
  if (!t) return undefined
  const n = Number(t)
  return Number.isFinite(n) ? n : undefined
}

export function assignOptionalNumber(
  target: Record<string, unknown>,
  key: string,
  raw: string
): void {
  const n = parseOptionalNumber(raw)
  if (n !== undefined) target[key] = n
}

export function parseEntitlements(raw: string): string[] {
  return raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export function csvEscapeCell(raw: unknown): string {
  if (raw === null || raw === undefined) return ''
  let text = String(raw)
  if (/^[=+\-@\t\r']/.test(text)) {
    text = `'${text}`
  }
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

export function buildCsv(headers: string[], rows: Array<Array<unknown>>): string {
  const lines = [
    headers.map(csvEscapeCell).join(','),
    ...rows.map((row) => row.map(csvEscapeCell).join(','))
  ]
  return `\uFEFF${lines.join('\r\n')}\r\n`
}
