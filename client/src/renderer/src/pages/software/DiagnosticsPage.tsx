import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertCircle, Code2, Search, Trash2, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle
} from '@/components/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { ApiError, clearDiagnostics, listDiagnostics } from '@/lib/api'
import { formatUnixTime } from '@/lib/format'
import { useLatestRequest } from '@/lib/useLatestRequest'
import { useAppStore } from '@/store/useAppStore'
import type { DiagnosticRecord, SoftwareSummary } from '@shared/types'

export function DiagnosticsPage({
  app,
  refreshKey = 0
}: {
  app: SoftwareSummary
  refreshKey?: number
}) {
  const { getCallOptions, openResourceAt, pageFilters, setPageFilter } = useAppStore()
  const query = pageFilters.diagnostics?.q || ''
  const [items, setItems] = useState<DiagnosticRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [clearing, setClearing] = useState(false)
  const [clearConfirm, setClearConfirm] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const guard = useLatestRequest()

  const load = useCallback(async () => {
    const seq = guard.nextToken()
    setLoading(true)
    setError(null)
    try {
      const res = await listDiagnostics(getCallOptions(), app)
      if (!guard.isLatest(seq)) return
      setItems(res.items)
    } catch (err) {
      if (!guard.isLatest(seq)) return
      setError(err instanceof ApiError ? err.message : '加载诊断记录失败')
    } finally {
      if (guard.isLatest(seq)) setLoading(false)
    }
  }, [getCallOptions, app, guard])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (d) =>
        d.message.toLowerCase().includes(q) ||
        (d.action || '').toLowerCase().includes(q) ||
        (d.path || '').toLowerCase().includes(q)
    )
  }, [items, query])

  const handleClear = async () => {
    setClearing(true)
    try {
      await clearDiagnostics(getCallOptions(), app.id)
      setItems([])
      setClearConfirm(false)
      toast.success('已清空诊断记录')
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '清空失败')
    } finally {
      setClearing(false)
    }
  }

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <InputGroup className="w-64">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            value={query}
            onChange={(e) => setPageFilter('diagnostics', 'q', e.target.value)}
            placeholder="搜索操作、文件或错误内容"
            className="text-xs"
          />
        </InputGroup>

        {items.length > 0 && (
          <Button
            size="xs"
            variant="outline"
            disabled={clearing}
            onClick={() => setClearConfirm(true)}
          >
            <Trash2 data-icon="inline-start" />
            清空诊断
          </Button>
        )}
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
      ) : loading && items.length === 0 ? (
        <div className="flex flex-col gap-2 rounded-2xl border p-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <TriangleAlert />
            </EmptyMedia>
            <EmptyTitle>运行正常，无异常诊断</EmptyTitle>
            <EmptyDescription>Lua 业务脚本发生异常时将记录堆栈与源码行号</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : filtered.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Search />
            </EmptyMedia>
            <EmptyTitle>无匹配诊断</EmptyTitle>
            <EmptyDescription>尝试清空搜索关键词查看全部诊断记录</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              variant="outline"
              size="xs"
              onClick={() => setPageFilter('diagnostics', 'q', '')}
            >
              清空筛选
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="flex flex-col divide-y overflow-hidden rounded-2xl border">
          {filtered.map((item, idx) => (
            <div
              key={item.serial ?? idx}
              className="flex flex-wrap items-start justify-between gap-3 p-4"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="destructive">{item.action || '异常'}</Badge>
                  {item.count && item.count > 1 && (
                    <Badge variant="secondary">{item.count} 次</Badge>
                  )}
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    {formatUnixTime(item.time, true)}
                  </span>
                </div>
                <p className="break-all font-mono text-xs">{item.message}</p>
                {item.path && (
                  <p className="font-mono text-xs text-muted-foreground">
                    {item.path}
                    {item.line ? `:${item.line}` : ''}
                  </p>
                )}
              </div>
              {item.path && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => openResourceAt(item.path!, item.line)}
                >
                  <Code2 data-icon="inline-start" />
                  定位源码
                </Button>
              )}
            </div>
          ))}
        </div>
      )}

      <AlertDialog open={clearConfirm} onOpenChange={setClearConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>清空运行诊断</AlertDialogTitle>
            <AlertDialogDescription>
              清空「{app.name}」的全部历史诊断记录？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={clearing}
              onClick={() => void handleClear()}
            >
              {clearing && <Spinner data-icon="inline-start" />}
              清空
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
