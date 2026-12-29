import React, { useCallback, useEffect, useState } from 'react'
import { Download, KeyRound, RefreshCw, ShieldCheck, Users, Zap } from 'lucide-react'
import { toast } from 'sonner'
import {
  Button,
  Card,
  PageHeader,
  Select,
  Spinner,
  cn
} from '@/components/ui/Primitives'
import { AreaTrendChart } from '@/components/ui/AreaTrendChart'
import { ApiError, hostSaveFile, invokeSoftwareAction } from '@/lib/api'
import { buildCsv, localTimezoneOffsetMinutes } from '@/lib/format'
import { useAppStore } from '@/store/useAppStore'
import type { DashboardData, SoftwareSummary } from '@shared/types'

export function OverviewPage({ app }: { app: SoftwareSummary }) {
  const { getCallOptions } = useAppStore()
  const [days, setDays] = useState('30')
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await invokeSoftwareAction<DashboardData>(getCallOptions(), app, 'dashboard', {
        days: Number(days),
        offset: localTimezoneOffsetMinutes()
      })
      setData(res)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载概览数据失败')
    } finally {
      setLoading(false)
    }
  }, [getCallOptions, app, days])

  useEffect(() => {
    void load()
  }, [load])

  const exportCsv = async () => {
    if (!data?.items?.length) return
    const csv = buildCsv(
      ['日期', '新增', '激活'],
      data.items.map((item) => [item.day, item.created, item.activated])
    )
    const saved = await hostSaveFile({ defaultName: `${app.name}-overview.csv`, content: csv })
    if (!saved.canceled && !saved.error) {
      toast.success('已导出概览 CSV')
    } else if (saved.error) {
      toast.error(saved.error)
    }
  }

  const totalCards = data?.total || 0
  const statusItems = data
    ? [
        { key: 'unused', label: '未使用', count: data.status.unused, color: 'bg-muted/50' },
        { key: 'active', label: '使用中', count: data.status.active, color: 'bg-success' },
        { key: 'expired', label: '已过期', count: data.status.expired, color: 'bg-warning' },
        { key: 'frozen', label: '已冻结', count: data.status.frozen, color: 'bg-info' },
        { key: 'banned', label: '已封禁', count: data.status.banned, color: 'bg-danger' }
      ]
    : []

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader
        title="概览"
        description={`${app.name} 的运行概况、卡密分布与每日趋势`}
        actions={
          <>
            <Select value={days} onChange={(e) => setDays(e.target.value)} aria-label="统计时间范围">
              <option value="7">近 7 天</option>
              <option value="30">近 30 天</option>
              <option value="90">近 90 天</option>
            </Select>
            <Button variant="outline" size="sm" onClick={() => void exportCsv()} disabled={!data?.items?.length}>
              <Download className="h-3.5 w-3.5" />
              导出 CSV
            </Button>
            <Button variant="outline" size="sm" loading={loading} onClick={() => void load()}>
              <RefreshCw className="h-3.5 w-3.5" />
              刷新
            </Button>
          </>
        }
      />

      {error && (
        <Card className="p-4 text-xs text-danger border-danger/30 bg-danger/5">{error}</Card>
      )}

      {loading && !data ? (
        <Spinner label="正在汇总统计数据…" />
      ) : data ? (
        <>
          {/* 顶部 4 张核心 KPI 卡片 */}
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              { label: '总卡密', value: data.total, icon: <KeyRound className="h-4 w-4 text-brand" /> },
              { label: '已激活', value: data.activated_count, icon: <Zap className="h-4 w-4 text-info" /> },
              { label: '使用中', value: data.status.active, icon: <ShieldCheck className="h-4 w-4 text-success" /> },
              { label: '在线会话', value: data.sessions, icon: <Users className="h-4 w-4 text-warning" /> }
            ].map((kpi) => (
              <Card key={kpi.label} className="p-4">
                <div className="flex items-center justify-between text-xs text-muted">
                  <span>{kpi.label}</span>
                  {kpi.icon}
                </div>
                <div className="mt-2 font-mono text-2xl font-semibold tracking-tight text-fg">
                  {kpi.value.toLocaleString()}
                </div>
              </Card>
            ))}
          </div>

          {/* 卡密状态占比条 */}
          <Card className="p-5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold text-fg">卡密状态分布</h2>
              <span className="text-xs text-muted">共 {totalCards.toLocaleString()} 张</span>
            </div>
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-hover">
              {statusItems.map((st) => {
                const pct = totalCards > 0 ? (st.count / totalCards) * 100 : 0
                if (pct <= 0) return null
                return (
                  <div
                    key={st.key}
                    style={{ width: `${pct}%` }}
                    className={cn('h-full transition-all', st.color)}
                    title={`${st.label}：${st.count}`}
                  />
                )
              })}
            </div>
            <div className="mt-3.5 grid grid-cols-2 gap-3 sm:grid-cols-5">
              {statusItems.map((st) => (
                <div key={st.key} className="flex items-center justify-between rounded-lg bg-sidebar/60 px-3 py-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 text-fg-secondary">
                    <span className={cn('h-2 w-2 rounded-full', st.color)} />
                    {st.label}
                  </span>
                  <span className="font-mono font-semibold text-fg">{st.count}</span>
                </div>
              ))}
            </div>
          </Card>

          {/* 趋势图 */}
          <Card className="p-5">
            <div className="mb-2">
              <h2 className="text-sm font-semibold text-fg">卡密趋势</h2>
              <p className="text-xs text-muted">按本地日历日统计新增与首次激活的卡密数量</p>
            </div>
            <AreaTrendChart items={data.items || []} />
          </Card>

          {/* 每日明细折叠表 */}
          <Card className="overflow-hidden">
            <div className="border-b border-border px-5 py-3 text-sm font-semibold text-fg">
              每日明细
            </div>
            <div className="max-h-72 overflow-y-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="sticky top-0 border-b border-border bg-sidebar text-[11px] font-medium text-muted">
                  <tr>
                    <th className="px-5 py-2">日期</th>
                    <th className="px-5 py-2">新增</th>
                    <th className="px-5 py-2">激活</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {[...(data.items || [])].reverse().map((row) => (
                    <tr key={row.day} className="hover:bg-surface-hover/50">
                      <td className="px-5 py-2 font-mono text-xs text-fg">{row.day}</td>
                      <td className="px-5 py-2 font-mono text-xs text-fg-secondary">{row.created}</td>
                      <td className="px-5 py-2 font-mono text-xs text-fg-secondary">{row.activated}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      ) : null}
    </div>
  )
}
