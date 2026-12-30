import { useCallback, useEffect, useMemo, useState } from 'react'
import { Activity, AlertCircle, Download, RefreshCw, Search, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { getHost } from '@/host'
import { ApiError, fetchServerLogs, listSecurityAudit } from '@/lib/api'
import { buildCsv, formatLogMillis } from '@/lib/format'
import { useLatestRequest } from '@/lib/useLatestRequest'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store/useAppStore'
import type { SecurityAuditItem, ServerLogItem } from '@shared/types'

const AUDIT_CATEGORY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'auth', label: '认证' },
  { value: 'admin', label: '成员' },
  { value: 'app', label: '软件' },
  { value: 'system', label: '系统' }
]

const AUDIT_CATEGORY_LABELS: Record<string, string> = {
  auth: '认证',
  admin: '成员',
  app: '软件',
  system: '系统'
}

const AUDIT_RANGE_OPTIONS: Array<{ value: string; label: string; ms?: number }> = [
  { value: 'all', label: '全部时间' },
  { value: '24h', label: '近 24 小时', ms: 24 * 60 * 60 * 1000 },
  { value: '7d', label: '近 7 天', ms: 7 * 24 * 60 * 60 * 1000 },
  { value: '30d', label: '近 30 天', ms: 30 * 24 * 60 * 60 * 1000 }
]

function levelBadgeVariant(level: string): 'destructive' | 'secondary' | 'outline' {
  if (level.includes('错')) return 'destructive'
  if (level.includes('警')) return 'secondary'
  return 'outline'
}

function auditResultVariant(result: string): 'destructive' | 'secondary' | 'outline' {
  if (result === 'failed' || result === 'denied' || result === 'error') return 'destructive'
  if (result === 'success') return 'secondary'
  return 'outline'
}

export function LogsTab() {
  const { getCallOptions } = useAppStore()
  const [view, setView] = useState<'logs' | 'audit'>('logs')
  const [items, setItems] = useState<ServerLogItem[]>([])
  const [auditItems, setAuditItems] = useState<SecurityAuditItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [levelFilter, setLevelFilter] = useState('all')
  const [auditCategory, setAuditCategory] = useState('all')
  const [auditRange, setAuditRange] = useState('all')
  const guard = useLatestRequest()

  const load = useCallback(async () => {
    const seq = guard.nextToken()
    setLoading(true)
    setError(null)
    try {
      if (view === 'logs') {
        const data = await fetchServerLogs(getCallOptions())
        if (!guard.isLatest(seq)) return
        setItems([...data.items].reverse())
      } else {
        const rangeDef = AUDIT_RANGE_OPTIONS.find((opt) => opt.value === auditRange)
        const params: { category?: string; from?: number; limit?: number } = { limit: 500 }
        if (auditCategory !== 'all') params.category = auditCategory
        if (rangeDef?.ms) params.from = Date.now() - rangeDef.ms
        const data = await listSecurityAudit(getCallOptions(), params)
        if (!guard.isLatest(seq)) return
        setAuditItems([...data.items].reverse())
      }
    } catch (err) {
      if (!guard.isLatest(seq)) return
      setError(err instanceof ApiError ? err.message : '加载日志失败')
    } finally {
      if (guard.isLatest(seq)) setLoading(false)
    }
  }, [auditCategory, auditRange, getCallOptions, guard, view])

  useEffect(() => {
    void load()
  }, [load])

  const filteredLogs = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter((row) => {
      if (levelFilter !== 'all' && row.level !== levelFilter) return false
      if (!q) return true
      return (
        row.message.toLowerCase().includes(q) ||
        row.source.toLowerCase().includes(q) ||
        row.level.toLowerCase().includes(q) ||
        (row.operator || '').toLowerCase().includes(q)
      )
    })
  }, [items, query, levelFilter])

  const filteredAudit = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return auditItems
    return auditItems.filter(
      (row) =>
        row.action.toLowerCase().includes(q) ||
        row.category.toLowerCase().includes(q) ||
        row.result.toLowerCase().includes(q) ||
        row.detail.toLowerCase().includes(q) ||
        (row.actor || '').toLowerCase().includes(q) ||
        (row.ip || '').toLowerCase().includes(q) ||
        (row.target || '').toLowerCase().includes(q)
    )
  }, [auditItems, query])

  const exportAudit = useCallback(
    async (format: 'csv' | 'json') => {
      if (filteredAudit.length === 0) {
        toast.error('当前没有可导出的安全审计记录')
        return
      }
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
      const content =
        format === 'json'
          ? JSON.stringify(filteredAudit, null, 2)
          : buildCsv(
              ['序号', '时间', '分类', '动作', '结果', '操作人', 'IP', '目标', '详情'],
              filteredAudit.map((row) => [
                row.serial,
                formatLogMillis(row.time),
                row.category,
                row.action,
                row.result,
                row.actor || '',
                row.ip || '',
                row.target || '',
                row.detail || ''
              ])
            )
      const res = await getHost().files.saveFile({
        defaultName: `security-audit-${stamp}.${format}`,
        content
      })
      if (res.error) {
        toast.error(res.error)
      } else if (!res.canceled) {
        toast.success(`已导出 ${filteredAudit.length} 条审计记录（${format.toUpperCase()}）`)
      }
    },
    [filteredAudit]
  )

  const activeEmpty =
    view === 'logs' ? filteredLogs.length === 0 : filteredAudit.length === 0
  const activeRawCount = view === 'logs' ? items.length : auditItems.length

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={view}
            onValueChange={(v) => {
              if (v === 'logs' || v === 'audit') setView(v)
            }}
          >
            <ToggleGroupItem value="logs" className="text-xs">
              运行日志
            </ToggleGroupItem>
            <ToggleGroupItem value="audit" className="text-xs">
              安全审计
            </ToggleGroupItem>
          </ToggleGroup>
          <InputGroup className="w-48">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={view === 'logs' ? '筛选来源或内容…' : '筛选动作、操作人或 IP…'}
              className="text-xs"
            />
          </InputGroup>
          {view === 'logs' ? (
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={levelFilter}
              onValueChange={(v) => v && setLevelFilter(v)}
            >
              <ToggleGroupItem value="all" className="text-xs">
                全部
              </ToggleGroupItem>
              <ToggleGroupItem value="信息" className="text-xs">
                信息
              </ToggleGroupItem>
              <ToggleGroupItem value="警告" className="text-xs">
                警告
              </ToggleGroupItem>
              <ToggleGroupItem value="错误" className="text-xs">
                错误
              </ToggleGroupItem>
            </ToggleGroup>
          ) : (
            <>
              <ToggleGroup
                type="single"
                size="sm"
                variant="outline"
                value={auditCategory}
                onValueChange={(v) => v && setAuditCategory(v)}
              >
                {AUDIT_CATEGORY_OPTIONS.map((opt) => (
                  <ToggleGroupItem key={opt.value} value={opt.value} className="text-xs">
                    {opt.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <ToggleGroup
                type="single"
                size="sm"
                variant="outline"
                value={auditRange}
                onValueChange={(v) => v && setAuditRange(v)}
              >
                {AUDIT_RANGE_OPTIONS.map((opt) => (
                  <ToggleGroupItem key={opt.value} value={opt.value} className="text-xs">
                    {opt.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </>
          )}
        </div>

        <div className="flex items-center gap-1">
          {view === 'audit' && (
            <>
              <Button
                variant="outline"
                size="xs"
                disabled={loading || filteredAudit.length === 0}
                onClick={() => void exportAudit('csv')}
              >
                <Download className="size-3" />
                CSV
              </Button>
              <Button
                variant="outline"
                size="xs"
                disabled={loading || filteredAudit.length === 0}
                onClick={() => void exportAudit('json')}
              >
                <Download className="size-3" />
                JSON
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="刷新"
            disabled={loading}
            onClick={() => void load()}
          >
            <RefreshCw className={cn(loading && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : loading && activeRawCount === 0 ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-8 w-full" />
          ))}
        </div>
      ) : activeEmpty ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              {view === 'logs' ? <Activity /> : <ShieldCheck />}
            </EmptyMedia>
            <EmptyTitle>{view === 'logs' ? '暂无匹配日志' : '暂无匹配安全审计记录'}</EmptyTitle>
            <EmptyDescription>
              {view === 'logs'
                ? '尝试清空搜索关键词或切换日志级别'
                : '尝试清空搜索关键词、时间范围或审计分类'}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : view === 'logs' ? (
        <ScrollArea className="min-h-0 flex-1 rounded-2xl border">
          <div className="flex flex-col divide-y font-mono text-xs">
            {filteredLogs.map((row, idx) => (
              <div
                key={row.serial ?? row.id ?? idx}
                className="flex items-start gap-3 px-3.5 py-2.5 hover:bg-muted/30"
              >
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {formatLogMillis(row.time)}
                </span>
                <Badge variant={levelBadgeVariant(row.level)} className="shrink-0">
                  {row.source}
                </Badge>
                {row.operator && (
                  <Badge variant="outline" className="shrink-0 font-mono text-[11px]">
                    {row.operator}
                  </Badge>
                )}
                <span className="min-w-0 flex-1 break-all font-sans text-foreground">
                  {row.message}
                </span>
              </div>
            ))}
          </div>
        </ScrollArea>
      ) : (
        <ScrollArea className="min-h-0 flex-1 rounded-2xl border">
          <div className="flex flex-col divide-y font-mono text-xs">
            {filteredAudit.map((row) => (
              <div
                key={row.serial}
                className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-3.5 py-2.5 hover:bg-muted/30"
              >
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {formatLogMillis(row.time)}
                </span>
                <Badge variant="outline" className="shrink-0">
                  {AUDIT_CATEGORY_LABELS[row.category] || row.category}
                </Badge>
                <Badge variant={auditResultVariant(row.result)} className="shrink-0">
                  {row.result}
                </Badge>
                <span className="shrink-0 font-medium text-foreground">{row.action}</span>
                {row.actor && (
                  <Badge variant="outline" className="shrink-0 text-[11px]">
                    {row.actor}
                  </Badge>
                )}
                {row.ip && (
                  <span className="shrink-0 tabular-nums text-muted-foreground">{row.ip}</span>
                )}
                {row.target && (
                  <span className="shrink-0 text-muted-foreground">→ {row.target}</span>
                )}
                {row.detail && (
                  <span className="min-w-0 flex-1 break-all font-sans text-foreground">
                    {row.detail}
                  </span>
                )}
              </div>
            ))}
          </div>
        </ScrollArea>
      )}
    </div>
  )
}
