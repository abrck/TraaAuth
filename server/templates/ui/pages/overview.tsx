// @title 概览
// @icon layout-dashboard
// @order 10

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import {
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  cn,
  Input,
  Skeleton,
  Spinner,
  ToggleGroup,
  ToggleGroupItem,
  useTraa
} from '@traa/ui'
import {
  LICENSE_STATUS_META,
  localTimezoneOffsetMinutes
} from '../lib/format'
import { ErrorAlert } from '../components/FormFields'
import { TrendLineChart, type TrendSeriesConfig } from '../components/TrendLineChart'

interface DashboardData {
  total: number
  activated_count: number
  sessions: number
  online_licenses: number
  expiring_7d: number
  users_total: number
  status: {
    unused: number
    active: number
    expired: number
    frozen: number
    banned: number
    renewed: number
  }
  range: {
    from: string
    to: string
    days: number
    today: string
  }
  period: {
    created: number
    activated: number
    users: number
    prev_created: number
    prev_activated: number
    prev_users: number
    today_created: number
    today_activated: number
    today_users: number
  }
  series: Array<{
    day: string
    created: number
    activated: number
    users: number
  }>
}

type RangePreset = '7' | '30' | '90' | 'custom'

const STATUS_COLORS: Record<string, string> = {
  active: 'bg-emerald-500',
  unused: 'bg-sky-500',
  renewed: 'bg-zinc-400 dark:bg-zinc-500',
  expired: 'bg-amber-500',
  frozen: 'bg-slate-400 dark:bg-slate-600',
  banned: 'bg-destructive'
}

function formatDateInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function defaultCustomRange(): { from: string; to: string } {
  const end = new Date()
  const start = new Date(end.getTime() - 29 * 86400 * 1000)
  return { from: formatDateInput(start), to: formatDateInput(end) }
}

function formatDelta(current: number, previous: number): { text: string; positive: boolean } | null {
  if (previous === 0) {
    return current > 0 ? { text: `+${current}`, positive: true } : null
  }
  const pct = ((current - previous) / previous) * 100
  const rounded = Math.abs(pct) >= 100 ? Math.round(pct) : Math.round(pct * 10) / 10
  if (rounded === 0) return null
  return {
    text: rounded > 0 ? `+${rounded}%` : `${rounded}%`,
    positive: rounded > 0
  }
}

export default function OverviewPage() {
  const traa = useTraa()
  const canLicenses = traa.permissions.canManageLicenses
  const canSessions = traa.permissions.canManageSessions

  const [preset, setPreset] = useState<RangePreset>('30')
  const [customRange, setCustomRange] = useState(defaultCustomRange)
  const [appliedCustom, setAppliedCustom] = useState<{ from: string; to: string } | null>(null)
  const [rangeError, setRangeError] = useState<string | null>(null)
  const [visibleSeries, setVisibleSeries] = useState<Record<string, boolean>>({
    activated: true,
    created: true,
    users: true
  })

  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)

  const load = useCallback(async () => {
    const seq = ++seqRef.current
    setLoading(true)
    setError(null)
    try {
      const payload: Record<string, unknown> = { offset: localTimezoneOffsetMinutes() }
      if (preset === 'custom' && appliedCustom) {
        payload.from = appliedCustom.from
        payload.to = appliedCustom.to
      } else {
        payload.days = preset === 'custom' ? 30 : Number(preset)
      }
      const res = await traa.invoke<DashboardData>('dashboard', payload)
      if (seq !== seqRef.current) return
      setData(res)
    } catch (err) {
      if (seq !== seqRef.current) return
      setError(err instanceof Error ? err.message : '加载概览失败')
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [preset, appliedCustom])

  useEffect(() => {
    void load()
  }, [load])

  const handlePresetChange = (value: string) => {
    if (!value) return
    setRangeError(null)
    if (value === 'custom') {
      const base = data?.range
        ? { from: data.range.from, to: data.range.to }
        : defaultCustomRange()
      setCustomRange(base)
      setAppliedCustom(base)
      setPreset('custom')
      return
    }
    setPreset(value as RangePreset)
  }

  const handleApplyCustom = (e: React.FormEvent) => {
    e.preventDefault()
    if (!customRange.from || !customRange.to || customRange.from > customRange.to) {
      setRangeError('请选择有效的起止日期')
      return
    }
    const span =
      Math.round(
        (new Date(customRange.to).getTime() - new Date(customRange.from).getTime()) / 86400000
      ) + 1
    if (span > 365) {
      setRangeError('最多支持 365 天')
      return
    }
    setRangeError(null)
    setAppliedCustom({ ...customRange })
  }

  const allSeries = useMemo<Array<TrendSeriesConfig & { total: number }>>(() => {
    return [
      { key: 'activated', label: '激活', color: '#10b981', total: data?.period.activated ?? 0 },
      { key: 'created', label: '发卡', color: '#3b82f6', total: data?.period.created ?? 0 },
      { key: 'users', label: '用户', color: '#f59e0b', total: data?.period.users ?? 0 }
    ]
  }, [data])

  const activeSeries = useMemo(() => {
    const list = allSeries.filter((s) => visibleSeries[s.key] !== false)
    return list.length > 0 ? list : allSeries.slice(0, 1)
  }, [allSeries, visibleSeries])

  const toggleSeries = (key: string) => {
    setVisibleSeries((prev) => {
      const next = { ...prev, [key]: prev[key] === false }
      return allSeries.some((s) => next[s.key] !== false) ? next : prev
    })
  }

  const totalCards = data?.total || 0
  const statusKeys = ['active', 'unused', 'renewed', 'expired', 'frozen', 'banned'] as const
  const rangeDays = data?.range.days || (preset === 'custom' ? 30 : Number(preset))
  const actDelta = data ? formatDelta(data.period.activated, data.period.prev_activated) : null
  const creDelta = data ? formatDelta(data.period.created, data.period.prev_created) : null

  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={preset}
            onValueChange={handlePresetChange}
          >
            <ToggleGroupItem value="7" className="px-2.5 text-xs">
              7 天
            </ToggleGroupItem>
            <ToggleGroupItem value="30" className="px-2.5 text-xs">
              30 天
            </ToggleGroupItem>
            <ToggleGroupItem value="90" className="px-2.5 text-xs">
              90 天
            </ToggleGroupItem>
            <ToggleGroupItem value="custom" className="px-2.5 text-xs">
              自定义
            </ToggleGroupItem>
          </ToggleGroup>

          {preset === 'custom' && (
            <form
              onSubmit={handleApplyCustom}
              className="flex flex-wrap items-center gap-2 text-xs"
            >
              <Input
                type="date"
                value={customRange.from}
                max={customRange.to || undefined}
                onChange={(e) => setCustomRange((r) => ({ ...r, from: e.target.value }))}
                className="h-8 w-36 font-mono text-xs"
              />
              <span className="text-muted-foreground">–</span>
              <Input
                type="date"
                value={customRange.to}
                min={customRange.from || undefined}
                onChange={(e) => setCustomRange((r) => ({ ...r, to: e.target.value }))}
                className="h-8 w-36 font-mono text-xs"
              />
              <Button type="submit" size="sm" variant="secondary">
                应用
              </Button>
              {rangeError && <span className="text-destructive">{rangeError}</span>}
            </form>
          )}

          {loading && data && <Spinner className="size-3.5 text-muted-foreground" />}
        </div>
      </div>

      {error && <ErrorAlert message={error} onRetry={() => void load()} />}

      {!error && loading && !data && (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-28 w-full rounded-lg" />
            ))}
          </div>
          <Skeleton className="h-80 w-full rounded-lg" />
          <Skeleton className="h-28 w-full rounded-lg" />
        </div>
      )}

      {!error && data && (
        <>
          {/* 核心指标：左侧 2 项实时存量，右侧 2 项周期增量 */}
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Card
              size="sm"
              className={cn(canSessions && 'cursor-pointer transition-colors hover:border-foreground/20')}
              onClick={
                canSessions ? () => void traa.navigate('devices', { tab: 'sessions' }) : undefined
              }
            >
              <CardHeader>
                <CardDescription>在线会话</CardDescription>
                <CardTitle className="font-mono text-2xl font-semibold tracking-tight tabular-nums">
                  {data.sessions.toLocaleString()}
                </CardTitle>
              </CardHeader>
              <CardFooter className="text-xs text-muted-foreground tabular-nums">
                {data.online_licenses > 0 ? `${data.online_licenses} 张卡在线` : '当前无在线会话'}
              </CardFooter>
            </Card>

            <Card
              size="sm"
              className={cn(canLicenses && 'cursor-pointer transition-colors hover:border-foreground/20')}
              onClick={
                canLicenses ? () => void traa.navigate('licenses', { status: 'active' }) : undefined
              }
            >
              <CardHeader>
                <CardDescription>有效使用中</CardDescription>
                <CardTitle className="font-mono text-2xl font-semibold tracking-tight tabular-nums">
                  {data.status.active.toLocaleString()}
                </CardTitle>
              </CardHeader>
              <CardFooter className="text-xs text-muted-foreground tabular-nums">
                {data.expiring_7d > 0 ? (
                  <span className="text-amber-600 dark:text-amber-400">
                    {data.expiring_7d} 张 7 天内到期
                  </span>
                ) : (
                  `共 ${totalCards.toLocaleString()} 张 · ${data.users_total.toLocaleString()} 用户`
                )}
              </CardFooter>
            </Card>

            <Card
              size="sm"
              className={cn(canLicenses && 'cursor-pointer transition-colors hover:border-foreground/20')}
              onClick={
                canLicenses ? () => void traa.navigate('licenses', { status: 'active' }) : undefined
              }
            >
              <CardHeader>
                <CardDescription>
                  {preset === 'custom' ? '区间激活' : `近 ${rangeDays} 天激活`}
                </CardDescription>
                <CardTitle className="font-mono text-2xl font-semibold tracking-tight tabular-nums">
                  {data.period.activated.toLocaleString()}
                </CardTitle>
                {actDelta && (
                  <CardAction>
                    <span
                      title={`对比前 ${rangeDays} 天（${data.period.prev_activated}）`}
                      className={cn(
                        'font-mono text-xs tabular-nums',
                        actDelta.positive
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-muted-foreground'
                      )}
                    >
                      {actDelta.text}
                    </span>
                  </CardAction>
                )}
              </CardHeader>
              <CardFooter className="text-xs text-muted-foreground tabular-nums">
                今日 +{data.period.today_activated}
              </CardFooter>
            </Card>

            <Card
              size="sm"
              className={cn(canLicenses && 'cursor-pointer transition-colors hover:border-foreground/20')}
              onClick={
                canLicenses ? () => void traa.navigate('licenses', { status: 'unused' }) : undefined
              }
            >
              <CardHeader>
                <CardDescription>
                  {preset === 'custom' ? '区间发卡' : `近 ${rangeDays} 天发卡`}
                </CardDescription>
                <CardTitle className="font-mono text-2xl font-semibold tracking-tight tabular-nums">
                  {data.period.created.toLocaleString()}
                </CardTitle>
                {creDelta && (
                  <CardAction>
                    <span
                      title={`对比前 ${rangeDays} 天（${data.period.prev_created}）`}
                      className={cn(
                        'font-mono text-xs tabular-nums',
                        creDelta.positive
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-muted-foreground'
                      )}
                    >
                      {creDelta.text}
                    </span>
                  </CardAction>
                )}
              </CardHeader>
              <CardFooter className="text-xs text-muted-foreground tabular-nums">
                今日 +{data.period.today_created} · 待激活 {data.status.unused.toLocaleString()}
              </CardFooter>
            </Card>
          </div>

          {/* 趋势折线图 */}
          <Card size="sm">
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <CardTitle>授权趋势</CardTitle>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                {allSeries.map((s) => {
                  const on = visibleSeries[s.key] !== false
                  return (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => toggleSeries(s.key)}
                      className={cn(
                        'inline-flex items-center gap-1.5 transition-opacity',
                        on ? 'opacity-100' : 'opacity-35 hover:opacity-65'
                      )}
                    >
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: s.color }}
                      />
                      <span className="text-muted-foreground">{s.label}</span>
                      <span className="font-mono font-medium tabular-nums">
                        {s.total.toLocaleString()}
                      </span>
                    </button>
                  )
                })}
              </div>
            </CardHeader>

            <CardContent>
              <TrendLineChart data={data.series} series={activeSeries} height={248} />
            </CardContent>
          </Card>

          {/* 状态分布 */}
          <Card size="sm">
            <CardHeader>
              <CardTitle>状态分布</CardTitle>
              <CardAction>
                <div className="flex items-center gap-3">
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    总计 {totalCards.toLocaleString()}
                  </span>
                  {canLicenses && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => void traa.navigate('licenses', {})}
                    >
                      <Plus data-icon="inline-start" />
                      管理卡密
                    </Button>
                  )}
                </div>
              </CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
                {totalCards > 0 &&
                  statusKeys.map((key) => {
                    const count = data.status[key] ?? 0
                    if (count <= 0) return null
                    return (
                      <div
                        key={key}
                        className={cn(STATUS_COLORS[key], 'h-full')}
                        style={{ width: `${(count / totalCards) * 100}%` }}
                        title={`${LICENSE_STATUS_META[key]?.label || key}: ${count}`}
                      />
                    )
                  })}
              </div>

              <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-6">
                {statusKeys.map((key) => {
                  const meta = LICENSE_STATUS_META[key]
                  const count = data.status[key] ?? 0
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={!canLicenses}
                      onClick={
                        canLicenses
                          ? () => void traa.navigate('licenses', { status: key })
                          : undefined
                      }
                      className={cn(
                        'flex items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors',
                        canLicenses && 'cursor-pointer hover:bg-muted/50',
                        count === 0 && 'opacity-50'
                      )}
                    >
                      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                        <span className={cn('size-1.5 rounded-full', STATUS_COLORS[key])} />
                        {meta.label}
                      </span>
                      <span className="font-mono font-medium tabular-nums">
                        {count.toLocaleString()}
                      </span>
                    </button>
                  )
                })}
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}
