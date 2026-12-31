export type LicenseStatus = 'unused' | 'active' | 'expired' | 'frozen' | 'banned' | 'renewed'

export type SeatMode = 'node_locked' | 'floating' | 'unlimited'

export const SEAT_MODE_LABEL: Record<SeatMode, string> = {
  node_locked: '设备锁定',
  floating: '浮动席位',
  unlimited: '不限'
}

export interface LicenseRecord {
  id: string
  key: string
  owner?: string
  members?: string[]
  max_users: number
  access_role?: 'owner' | 'member'
  seat_mode: SeatMode
  status: LicenseStatus
  created?: number
  activated?: number | null
  expires?: number | null
  permanent?: boolean
  hours?: number | null
  bound?: number
  max_devices: number
  sessions?: number
  unbinds: number
  require_user?: boolean
  online?: boolean
  note?: string
  card_type_id?: string
  card_type_name?: string
  card_type_disabled?: boolean
  renewed_into?: string
  renewed_by?: string
  renewed_at?: number
  entitlements?: string[]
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
  hours?: number
  seat_mode: SeatMode
  max_devices: number
  require_user?: boolean
  entitlements?: string[]
  license_count?: number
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

export function formatUserLimit(maxUsers?: number | null): string {
  if (maxUsers === 0) return '不限成员'
  if (!maxUsers || maxUsers === 1) return '个人独享'
  return `团队 ${maxUsers} 人`
}

export function formatSeatSpec(record: {
  seat_mode: SeatMode
  max_devices: number
}): string {
  if (record.seat_mode === 'unlimited') return '不限席位'
  if (record.seat_mode === 'floating') return `浮动 ${record.max_devices} 席位`
  return `设备 ${record.max_devices} 台`
}

export type DurationUnit = 'hour' | 'day' | 'week' | 'month' | 'year'

export const DURATION_UNIT_HOURS: Record<DurationUnit, number> = {
  hour: 1,
  day: 24,
  week: 168,
  month: 720,
  year: 8760
}

export const DURATION_UNIT_OPTIONS: Array<{ value: DurationUnit; label: string }> = [
  { value: 'hour', label: '小时' },
  { value: 'day', label: '天' },
  { value: 'week', label: '周' },
  { value: 'month', label: '月' },
  { value: 'year', label: '年' }
]

export function splitHoursToDuration(hours?: number | null): {
  value: string
  unit: DurationUnit | 'permanent'
} {
  if (!hours) return { value: '', unit: 'permanent' }
  if (hours % 8760 === 0) return { value: String(hours / 8760), unit: 'year' }
  if (hours % 720 === 0) return { value: String(hours / 720), unit: 'month' }
  if (hours % 168 === 0) return { value: String(hours / 168), unit: 'week' }
  if (hours % 24 === 0) return { value: String(hours / 24), unit: 'day' }
  return { value: String(hours), unit: 'hour' }
}

export function durationToHours(rawValue: string, unit: DurationUnit): number | null {
  const n = parseOptionalNumber(rawValue)
  if (n === undefined || !Number.isInteger(n) || n < 1) return null
  const hours = n * DURATION_UNIT_HOURS[unit]
  if (hours < 1 || hours > 876000) return null
  return hours
}

export function formatCardTypeDuration(hours?: number | null): string {
  if (!hours) return '永久'
  if (hours % 8760 === 0) return `${hours / 8760} 年`
  if (hours % 720 === 0) return `${hours / 720} 月`
  if (hours % 168 === 0) return `${hours / 168} 周`
  if (hours % 24 === 0) return `${hours / 24} 天`
  return `${hours} 小时`
}

export function formatCardTypeSummary(ct: CardTypeRecord): string {
  const parts = [formatCardTypeDuration(ct.hours), formatSeatSpec(ct)]
  if (ct.require_user) parts.push('仅限账号')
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

export function localTimezoneOffsetMinutes(): number {
  return -new Date().getTimezoneOffset()
}

export function formatLicenseExpiry(
  card: Pick<LicenseRecord, 'expires' | 'hours' | 'permanent'>
): string {
  if (card.permanent) return '永久'
  if (card.expires) return formatUnixTime(card.expires)
  if (card.hours) return `${card.hours}h`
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
