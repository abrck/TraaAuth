import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  Braces,
  Code2,
  Database,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  TriangleAlert
} from 'lucide-react'
import { cn } from 'cn'
import { toast } from 'sonner'
import { CodeEditor } from '@/components/editor/CodeEditor'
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
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle
} from '@/components/ui/empty'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, manageCall } from '@/lib/api'
import { formatUnixTime } from '@/lib/format'
import { useLatestRequest } from '@/lib/useLatestRequest'
import { selectEffectiveDark, useAppStore } from '@/store/useAppStore'
import type { DataListRow, DiagnosticRecord, SoftwareSummary } from '@shared/types'

export function DataPage({
  app,
  breadcrumb
}: {
  app: SoftwareSummary
  breadcrumb?: React.ReactNode
}) {
  const dark = useAppStore(selectEffectiveDark)
  const { getCallOptions, pageFilters, setPageFilter } = useAppStore()
  const prefix = pageFilters.data?.prefix || ''

  const [rows, setRows] = useState<DataListRow[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [originalSource, setOriginalSource] = useState('')
  const [draftSource, setDraftSource] = useState('')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const [createOpen, setCreateOpen] = useState(false)
  const [createKey, setCreateKey] = useState('')
  const [createSource, setCreateSource] = useState('{\n  \n}')
  const [createError, setCreateError] = useState<string | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState(false)

  const listGuard = useLatestRequest()
  const detailGuard = useLatestRequest()

  const loadList = useCallback(
    async (after?: string | null, append = false) => {
      const seq = listGuard.nextToken()
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const input: Record<string, unknown> = { prefix }
        if (after) input.after = after
        const res = await manageCall<{ rows?: DataListRow[]; after?: string }>(
          { ...getCallOptions(), scope: app.id },
          { op: 'data_list', id: app.id, revision: app.revision, input }
        )
        if (!listGuard.isLatest(seq)) return
        const next = Array.isArray(res.rows) ? res.rows : []
        setRows((prev) => (append ? [...prev, ...next] : next))
        setCursor(res.after || null)
      } catch (err) {
        if (!listGuard.isLatest(seq)) return
        setError(err instanceof ApiError ? err.message : '加载业务数据失败')
      } finally {
        if (listGuard.isLatest(seq)) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [getCallOptions, app, prefix, listGuard]
  )

  useEffect(() => {
    setSelectedKey(null)
    setOriginalSource('')
    setDraftSource('')
    setSaveError(null)
  }, [app.id])

  useEffect(() => {
    const t = window.setTimeout(() => void loadList(null, false), 160)
    return () => window.clearTimeout(t)
  }, [loadList])

  const selectKey = useCallback(
    async (key: string) => {
      setSelectedKey(key)
      setDetailLoading(true)
      setSaveError(null)
      const seq = detailGuard.nextToken()
      try {
        const res = await manageCall<{ key: string; source: string }>(
          { ...getCallOptions(), scope: app.id },
          { op: 'data_read', id: app.id, revision: app.revision, input: { key } }
        )
        if (!detailGuard.isLatest(seq)) return
        setOriginalSource(res.source)
        setDraftSource(res.source)
      } catch (err) {
        if (!detailGuard.isLatest(seq)) return
        setSaveError(err instanceof ApiError ? err.message : '读取数据失败')
      } finally {
        if (detailGuard.isLatest(seq)) setDetailLoading(false)
      }
    },
    [getCallOptions, app, detailGuard]
  )

  const isDirty = selectedKey !== null && draftSource !== originalSource

  const handleFormatJson = () => {
    try {
      const parsed = JSON.parse(draftSource)
      setDraftSource(JSON.stringify(parsed, null, 2))
      setSaveError(null)
    } catch {
      setSaveError('JSON 格式无效，无法格式化')
    }
  }

  const handleSave = async () => {
    if (!selectedKey || !isDirty) return
    setSaving(true)
    setSaveError(null)
    try {
      await manageCall(
        { ...getCallOptions(), scope: app.id },
        {
          op: 'data_save',
          id: app.id,
          revision: app.revision,
          input: { key: selectedKey, expected: originalSource, source: draftSource }
        }
      )
      setOriginalSource(draftSource)
      toast.success('已保存')
      await loadList(null, false)
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-5">
        <div className="flex min-w-0 items-center gap-1.5">
          {breadcrumb ?? (
            <>
              <span className="truncate text-xs text-muted-foreground">{app.name}</span>
              <span className="text-xs text-muted-foreground/40">/</span>
              <span className="text-sm font-medium tracking-tight text-foreground">业务数据</span>
            </>
          )}
          <Badge variant="secondary" className="font-mono tabular-nums">
            {rows.length}
          </Badge>
        </div>

        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setCreateError(null)
              setCreateOpen(true)
            }}
          >
            <Plus data-icon="inline-start" />
            新建数据
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="刷新"
            title="刷新"
            disabled={loading}
            onClick={() => void loadList(null, false)}
          >
            <RefreshCw className={cn(loading && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {error && (
        <div className="p-3 pb-0">
          <Alert variant="destructive">
            <AlertCircle />
            <AlertDescription className="flex items-center justify-between gap-3">
              <span>{error}</span>
              <Button variant="outline" size="xs" onClick={() => void loadList(null, false)}>
                重试
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex w-72 shrink-0 flex-col border-r border-border/60 bg-background">
          <div className="border-b border-border/60 p-2">
            <InputGroup className="h-7">
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                value={prefix}
                onChange={(e) => setPageFilter('data', 'prefix', e.target.value)}
                placeholder="按键前缀筛选…"
                className="font-mono text-xs"
              />
            </InputGroup>
          </div>
          <ScrollArea className="min-h-0 flex-1">
            {loading && rows.length === 0 ? (
              <div className="flex flex-col gap-2 p-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-11 w-full" />
                ))}
              </div>
            ) : rows.length === 0 ? (
              <Empty className="px-4 py-12">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Database />
                  </EmptyMedia>
                  <EmptyTitle>{prefix.trim() ? '无匹配数据键' : '暂无业务数据'}</EmptyTitle>
                  <EmptyDescription>
                    {prefix.trim() ? '尝试调整前缀筛选条件' : '点击右上角新建第一条业务数据'}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="flex flex-col gap-0.5 p-1.5">
                {rows.map((row) => {
                  const active = selectedKey === row.key
                  return (
                    <Button
                      key={row.key}
                      type="button"
                      variant={active ? 'secondary' : 'ghost'}
                      onClick={() => void selectKey(row.key)}
                      className="h-auto w-full flex-col items-stretch gap-0.5 px-2.5 py-2 text-left font-normal"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs font-medium">{row.key}</span>
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                          {row.type}
                        </span>
                      </div>
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {row.preview}
                      </span>
                    </Button>
                  )
                })}
                {cursor && (
                  <div className="flex justify-center pt-2">
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={loadingMore}
                      onClick={() => void loadList(cursor, true)}
                    >
                      {loadingMore && <Spinner data-icon="inline-start" />}
                      加载更多
                    </Button>
                  </div>
                )}
              </div>
            )}
          </ScrollArea>
        </div>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          {!selectedKey ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Database />
                </EmptyMedia>
                <EmptyTitle>选择一条数据</EmptyTitle>
                <EmptyDescription>选择左侧数据键查看或编辑 JSON 内容</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : detailLoading ? (
            <div className="flex flex-1 items-center justify-center">
              <Spinner className="size-5 text-muted-foreground" />
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-mono text-xs font-medium">{selectedKey}</span>
                  {isDirty && <Badge variant="secondary">未保存</Badge>}
                </div>
                <div className="flex items-center gap-1">
                  <Button size="xs" variant="ghost" onClick={handleFormatJson}>
                    <Braces data-icon="inline-start" />
                    格式化
                  </Button>
                  {isDirty && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setDraftSource(originalSource)
                        setSaveError(null)
                      }}
                    >
                      <RotateCcw data-icon="inline-start" />
                      还原
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant={isDirty ? 'default' : 'ghost'}
                    disabled={!isDirty || saving}
                    onClick={() => void handleSave()}
                  >
                    {saving ? <Spinner data-icon="inline-start" /> : <Save data-icon="inline-start" />}
                    保存
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                    aria-label="删除此数据键"
                    onClick={() => setDeleteConfirm(true)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </div>

              {saveError && (
                <div className="px-3 pt-2.5">
                  <Alert variant="destructive">
                    <AlertCircle />
                    <AlertDescription>{saveError}</AlertDescription>
                  </Alert>
                </div>
              )}

              <div className="min-h-0 flex-1 overflow-hidden">
                <CodeEditor
                  path={`${selectedKey}.json`}
                  value={draftSource}
                  dark={dark}
                  onChange={(next) => {
                    setDraftSource(next)
                    setSaveError(null)
                  }}
                  onSave={() => void handleSave()}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>新建数据</DialogTitle>
          </DialogHeader>
          <FieldGroup className="gap-4">
            <Field data-invalid={Boolean(createError) || undefined}>
              <FieldLabel htmlFor="create-data-key">数据键</FieldLabel>
              <Input
                id="create-data-key"
                autoFocus
                aria-invalid={Boolean(createError) || undefined}
                value={createKey}
                onChange={(e) => {
                  setCreateKey(e.target.value)
                  setCreateError(null)
                }}
                className="font-mono"
              />
            </Field>

            <Field data-invalid={Boolean(createError) || undefined}>
              <FieldLabel htmlFor="create-data-source">JSON 值</FieldLabel>
              <Textarea
                id="create-data-source"
                rows={8}
                aria-invalid={Boolean(createError) || undefined}
                value={createSource}
                onChange={(e) => {
                  setCreateSource(e.target.value)
                  setCreateError(null)
                }}
                className="font-mono text-xs"
              />
              {createError && <FieldError>{createError}</FieldError>}
            </Field>
          </FieldGroup>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">取消</Button>
            </DialogClose>
            <Button
              disabled={saving}
              onClick={async () => {
                if (!createKey.trim()) {
                  setCreateError('请填写数据键')
                  return
                }
                setSaving(true)
                setCreateError(null)
                try {
                  const key = createKey.trim()
                  await manageCall(
                    { ...getCallOptions(), scope: app.id },
                    {
                      op: 'data_create',
                      id: app.id,
                      revision: app.revision,
                      input: { key, source: createSource }
                    }
                  )
                  toast.success('已创建')
                  setCreateOpen(false)
                  setCreateKey('')
                  setCreateSource('{\n  \n}')
                  await loadList(null, false)
                  void selectKey(key)
                } catch (err) {
                  setCreateError(err instanceof ApiError ? err.message : '创建失败')
                } finally {
                  setSaving(false)
                }
              }}
            >
              {saving && <Spinner data-icon="inline-start" />}
              创建
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteConfirm} onOpenChange={setDeleteConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除数据</AlertDialogTitle>
            <AlertDialogDescription>
              删除键「{selectedKey}」？此操作无法撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={async () => {
                if (!selectedKey) return
                try {
                  await manageCall(
                    { ...getCallOptions(), scope: app.id },
                    {
                      op: 'data_delete',
                      id: app.id,
                      revision: app.revision,
                      input: { key: selectedKey, expected: originalSource }
                    }
                  )
                  toast.success('已删除')
                  setSelectedKey(null)
                  setOriginalSource('')
                  setDraftSource('')
                  setDeleteConfirm(false)
                  await loadList(null, false)
                } catch (err) {
                  toast.error(err instanceof ApiError ? err.message : '删除失败')
                }
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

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
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const guard = useLatestRequest()

  const load = useCallback(
    async (after?: string | null, append = false) => {
      const seq = guard.nextToken()
      setLoading(true)
      setError(null)
      try {
        const res = await manageCall<{ items?: DiagnosticRecord[]; after?: string }>(
          { ...getCallOptions(), scope: app.id },
          {
            op: 'diagnostics_list',
            id: app.id,
            revision: app.revision,
            input: after ? { after } : {}
          }
        )
        if (!guard.isLatest(seq)) return
        const next = Array.isArray(res.items) ? res.items : []
        setItems((prev) => (append ? [...prev, ...next] : next))
        setCursor(res.after || null)
      } catch (err) {
        if (!guard.isLatest(seq)) return
        setError(err instanceof ApiError ? err.message : '加载诊断记录失败')
      } finally {
        if (guard.isLatest(seq)) setLoading(false)
      }
    },
    [getCallOptions, app, guard]
  )

  useEffect(() => {
    void load(null, false)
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
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>{error}</span>
            <Button variant="outline" size="xs" onClick={() => void load(null, false)}>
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
            <div key={item.serial ?? idx} className="flex flex-wrap items-start justify-between gap-3 p-4">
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

      {cursor && (
        <div className="flex justify-center pt-1">
          <Button variant="outline" size="xs" onClick={() => void load(cursor, true)}>
            加载更多
          </Button>
        </div>
      )}
    </div>
  )
}
