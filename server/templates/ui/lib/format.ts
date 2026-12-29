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

export type StatusBadgeVariant = 'default' | 'secondary' | 'outline' | 'destructive'

export const LICENSE_STATUS_META: Record<
  string,
  { label: string; variant: StatusBadgeVariant }
> = {
  unused: { label: '未使用', variant: 'outline' },
  active: { label: '使用中', variant: 'default' },
  expired: { label: '已过期', variant: 'secondary' },
  frozen: { label: '已冻结', variant: 'secondary' },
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
  logout: { label: '已退出', variant: 'outline' }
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
