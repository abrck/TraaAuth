// @title 概览
// @icon layout-dashboard
// @order 10

import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import { AlertCircle, BarChart3, Download } from 'lucide-react'
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Progress,
  ScrollArea,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useTraa
} from '@traa/ui'
import {
  buildCsv,
  LICENSE_STATUS_META,
  localTimezoneOffsetMinutes
} from '../lib/format'

interface DashboardData {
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
  items: Array<{ day: string; created: number; activated: number }>
}

export default function OverviewPage() {
  const traa = useTraa()
  const [days, setDays] = useState('30')
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)

  const load = useCallback(async () => {
    const seq = ++seqRef.current
    setLoading(true)
    setError(null)
    try {
      const res = await traa.invoke<DashboardData>('dashboard', {
        days: Number(days),
        offset: localTimezoneOffsetMinutes()
      })
      if (seq !== seqRef.current) return
      setData(res)
    } catch (err) {
      if (seq !== seqRef.current) return
      setError(err instanceof Error ? err.message : '加载概览失败')
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [days])

  useEffect(() => {
    void load()
  }, [load])

  const exportCsv = async () => {
    if (!data?.items?.length) return
    const csv = buildCsv(
      ['日期', '新增', '激活'],
      data.items.map((item) => [item.day, item.created, item.activated])
    )
    const saved = await traa.saveFile(`${traa.software?.name || 'software'}-overview.csv`, csv)
    if (!saved.canceled && !saved.error) void traa.toast('已导出 CSV', 'success')
    else if (saved.error) void traa.toast(saved.error, 'error')
  }

  const totalCards = data?.total || 0
  const statusKeys = ['unused', 'active', 'expired', 'frozen', 'banned'] as const

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger className="w-36" aria-label="时间范围">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectGroup>
              <SelectItem value="7">近 7 天</SelectItem>
              <SelectItem value="30">近 30 天</SelectItem>
              <SelectItem value="90">近 90 天</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void exportCsv()}
          disabled={!data?.items?.length}
        >
          <Download data-icon="inline-start" />
          导出 CSV
        </Button>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>{error}</span>
            <Button variant="outline" size="xs" onClick={() => void load()}>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      ) : loading && !data ? (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-24 w-full rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      ) : data ? (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              { label: '总卡密', value: data.total },
              { label: '已激活', value: data.activated_count },
              { label: '使用中', value: data.status.active },
              { label: '在线会话', value: data.sessions }
            ].map((kpi) => (
              <Card key={kpi.label} size="sm">
                <CardHeader>
                  <CardDescription>{kpi.label}</CardDescription>
                  <CardTitle className="font-mono text-2xl font-semibold tracking-tight tabular-nums">
                    {kpi.value.toLocaleString()}
                  </CardTitle>
                </CardHeader>
              </Card>
            ))}
          </div>

          <Card size="sm">
            <CardHeader>
              <CardTitle>状态分布</CardTitle>
              <CardAction>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  总计 {totalCards.toLocaleString()}
                </span>
              </CardAction>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
                {statusKeys.map((key) => {
                  const meta = LICENSE_STATUS_META[key]
                  const count = data.status[key]
                  const pct = totalCards > 0 ? Math.round((count / totalCards) * 100) : 0
                  return (
                    <div key={key} className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <Badge variant={meta.variant}>{meta.label}</Badge>
                        <span className="font-mono font-medium tabular-nums">{count}</span>
                      </div>
                      <Progress value={pct} className="h-1" />
                    </div>
                  )
                })}
              </div>
            </CardContent>
          </Card>

          <Card size="sm">
            <CardHeader>
              <CardTitle>每日趋势</CardTitle>
              <CardAction>
                <div className="flex items-center gap-4 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="size-2 rounded-full"
                      style={{ backgroundColor: 'var(--chart-1)' }}
                    />
                    新增
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="size-2 rounded-full"
                      style={{ backgroundColor: 'var(--chart-2)' }}
                    />
                    激活
                  </span>
                </div>
              </CardAction>
            </CardHeader>
            <CardContent>
              {(data.items || []).length === 0 ? (
                <Empty className="min-h-52 border-none">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <BarChart3 />
                    </EmptyMedia>
                    <EmptyTitle>暂无趋势数据</EmptyTitle>
                    <EmptyDescription>发卡或激活后将在此展示每日变化</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart
                      data={data.items}
                      margin={{ top: 6, right: 8, left: -18, bottom: 0 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="var(--border)"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="day"
                        tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                        axisLine={{ stroke: 'var(--border)' }}
                        tickLine={false}
                        tickFormatter={(v: string) => (v.length >= 10 ? v.slice(5) : v)}
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: 'var(--popover)',
                          color: 'var(--popover-foreground)',
                          border: '1px solid var(--border)',
                          borderRadius: 'var(--radius)',
                          fontSize: 12
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="created"
                        name="新增"
                        stroke="var(--chart-1)"
                        fill="var(--chart-1)"
                        fillOpacity={0.12}
                        strokeWidth={1.75}
                      />
                      <Area
                        type="monotone"
                        dataKey="activated"
                        name="激活"
                        stroke="var(--chart-2)"
                        fill="var(--chart-2)"
                        fillOpacity={0.12}
                        strokeWidth={1.75}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </CardContent>
          </Card>

          {(data.items || []).length > 0 && (
            <ScrollArea className="max-h-64 rounded-lg border">
              <Table>
                <TableHeader className="bg-muted/30">
                  <TableRow className="hover:bg-transparent">
                    <TableHead>日期</TableHead>
                    <TableHead>新增</TableHead>
                    <TableHead>激活</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...(data.items || [])].reverse().map((row) => (
                    <TableRow key={row.day}>
                      <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                        {row.day}
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums">
                        {row.created}
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums">
                        {row.activated}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </ScrollArea>
          )}
        </>
      ) : null}
    </div>
  )
}
