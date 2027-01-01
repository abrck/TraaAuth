import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertCircle, Code2, Copy, Search, Trash2, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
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
  EmptyHeader,
  EmptyMedia,
  EmptyTitle
} from '@/components/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { clearDiagnostics, getApiErrorMessage, listDiagnostics } from '@/lib/api'
import { copyText, formatUnixTime } from '@/lib/format'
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
  const { getCallOptions, openResourceAt, pageFilters, setPageFilter } = useAppStore(
    useShallow((s) => ({
      getCallOptions: s.getCallOptions,
      openResourceAt: s.openResourceAt,
      pageFilters: s.pageFilters,
      setPageFilter: s.setPageFilter
    }))
  )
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
      setError(getApiErrorMessage(err, '加载诊断记录失败'))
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
      toast.error(getApiErrorMessage(err, '清空失败'))
    } finally {
      setClearing(false)
    }
  }

  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <InputGroup className="w-60">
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
            size="sm"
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
        <div className="flex flex-col gap-2 rounded-lg border p-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <Empty className="rounded-lg border py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <TriangleAlert />
            </EmptyMedia>
            <EmptyTitle>运行正常，无异常诊断</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : filtered.length === 0 ? (
        <Empty className="rounded-lg border py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Search />
            </EmptyMedia>
            <EmptyTitle>无匹配诊断</EmptyTitle>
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
        <div className="flex flex-col divide-y overflow-hidden rounded-lg border">
          {filtered.map((item, idx) => (
            <div
              key={item.serial ?? idx}
              className="flex flex-wrap items-start justify-between gap-3 p-4"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="destructive">{item.action || '异常'}</Badge>
                  {item.count && item.count > 1 && (
                    <Badge variant="secondary">{item.count} 次</Badge>
                  )}
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    {formatUnixTime(item.time, true)}
                  </span>
                </div>
                <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-foreground">
                  {item.message}
                </pre>
                {item.path && (
                  <p className="font-mono text-xs text-muted-foreground">
                    {item.path}
                    {item.line ? `:${item.line}` : ''}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={async () => {
                    const summary = [
                      `[${item.action || '异常'}] ${formatUnixTime(item.time, true)}`,
                      item.path ? `${item.path}${item.line ? `:${item.line}` : ''}` : '',
                      item.message
                    ]
                      .filter(Boolean)
                      .join('\n')
                    if (await copyText(summary)) toast.success('已复制诊断信息')
                  }}
                >
                  <Copy data-icon="inline-start" />
                  复制
                </Button>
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
