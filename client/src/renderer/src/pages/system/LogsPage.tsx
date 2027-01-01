import { useCallback, useEffect, useMemo, useState } from 'react'
import { Activity, AlertCircle, Download, Search, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { getHost } from '@/host'
import { fetchServerLogs, getApiErrorMessage, listSecurityAudit } from '@/lib/api'
import { buildCsv, formatLogMillis } from '@/lib/format'
import { useLatestRequest } from '@/lib/useLatestRequest'
import { useAppStore } from '@/store/useAppStore'
import type { SecurityAuditItem, ServerLogItem } from '@shared/types'

const AUDIT_CATEGORY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'auth', label: '认证' },
  { value: 'admin', label: '成员' },
  { value: 'app', label: '软件' },
  { value: 'system', label: '系统' }
]

const AUDIT_CATEGORY_LABELS: Record<string, string> = Object.fromEntries(
  AUDIT_CATEGORY_OPTIONS.filter((opt) => opt.value !== 'all').map((opt) => [opt.value, opt.label])
)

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

export function LogsPage({ refreshKey = 0 }: { refreshKey?: number }) {
  const getCallOptions = useAppStore((s) => s.getCallOptions)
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
      setError(getApiErrorMessage(err, '加载日志失败'))
    } finally {
      if (guard.isLatest(seq)) setLoading(false)
    }
  }, [auditCategory, auditRange, getCallOptions, guard, view])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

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
    <div className="flex h-full min-h-0 w-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={view} onValueChange={(v) => setView(v as 'logs' | 'audit')}>
            <TabsList>
              <TabsTrigger value="logs">运行日志</TabsTrigger>
              <TabsTrigger value="audit">安全审计</TabsTrigger>
            </TabsList>
          </Tabs>
          <InputGroup className="w-60">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={view === 'logs' ? '搜索来源、操作人或内容…' : '搜索动作、操作人、IP 或目标…'}
              className="text-xs"
            />
          </InputGroup>
          {view === 'logs' ? (
            <Select value={levelFilter} onValueChange={setLevelFilter}>
              <SelectTrigger className="w-28" aria-label="日志级别">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectGroup>
                  <SelectItem value="all">全部级别</SelectItem>
                  <SelectItem value="信息">信息</SelectItem>
                  <SelectItem value="警告">警告</SelectItem>
                  <SelectItem value="错误">错误</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          ) : (
            <>
              <Select value={auditCategory} onValueChange={setAuditCategory}>
                <SelectTrigger className="w-28" aria-label="审计分类">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    {AUDIT_CATEGORY_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Select value={auditRange} onValueChange={setAuditRange}>
                <SelectTrigger className="w-32" aria-label="时间范围">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    {AUDIT_RANGE_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </>
          )}
        </div>

        {view === 'audit' && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" disabled={loading || filteredAudit.length === 0}>
                <Download data-icon="inline-start" />
                导出
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-32">
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => void exportAudit('csv')}>
                  导出 CSV
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void exportAudit('json')}>
                  导出 JSON
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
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
        <Empty className="rounded-lg border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              {view === 'logs' ? <Activity /> : <ShieldCheck />}
            </EmptyMedia>
            <EmptyTitle>{view === 'logs' ? '暂无匹配日志' : '暂无匹配安全审计记录'}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : view === 'logs' ? (
        <ScrollArea className="min-h-0 flex-1 rounded-lg border">
          <div className="flex flex-col divide-y font-mono text-xs">
            {filteredLogs.map((row, idx) => (
              <div
                key={row.serial ?? idx}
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
        <ScrollArea className="min-h-0 flex-1 rounded-lg border">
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
