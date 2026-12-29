import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Code2,
  Database,
  Edit3,
  Play,
  Plus,
  RefreshCw,
  Search,
  Terminal,
  Trash2,
  TriangleAlert
} from 'lucide-react'
import { toast } from 'sonner'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Spinner,
  Textarea,
  cn
} from '@/components/ui/Primitives'
import { ConfirmDialog, Modal } from '@/components/ui/Overlay'
import { ApiError, invokeSoftwareAction, manageCall } from '@/lib/api'
import { formatUnixTime } from '@/lib/format'
import { useAppStore } from '@/store/useAppStore'
import type { DataListRow, DiagnosticRecord, SoftwareSummary } from '@shared/types'

export function DataPage({ app }: { app: SoftwareSummary }) {
  const { getCallOptions } = useAppStore()
  const [prefix, setPrefix] = useState('')
  const [rows, setRows] = useState<DataListRow[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [createKey, setCreateKey] = useState('')
  const [createSource, setCreateSource] = useState('{\n  \n}')
  const [saving, setSaving] = useState(false)

  const [editModal, setEditModal] = useState<{ key: string; expected: string; source: string } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{ key: string; expected: string } | null>(null)

  const load = useCallback(
    async (after?: string | null, append = false) => {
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
        const next = Array.isArray(res.rows) ? res.rows : []
        setRows((prev) => (append ? [...prev, ...next] : next))
        setCursor(res.after || null)
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '加载业务数据失败')
      } finally {
        setLoading(false)
        setLoadingMore(false)
      }
    },
    [getCallOptions, app, prefix]
  )

  useEffect(() => {
    const t = window.setTimeout(() => void load(null, false), 180)
    return () => window.clearTimeout(t)
  }, [load])

  const openEditor = async (key: string) => {
    try {
      const res = await manageCall<{ key: string; source: string }>(
        { ...getCallOptions(), scope: app.id },
        { op: 'data_read', id: app.id, revision: app.revision, input: { key } }
      )
      setEditModal({ key: res.key, expected: res.source, source: res.source })
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '读取数据失败')
    }
  }

  const prepareDelete = async (key: string) => {
    try {
      const res = await manageCall<{ key: string; source: string }>(
        { ...getCallOptions(), scope: app.id },
        { op: 'data_read', id: app.id, revision: app.revision, input: { key } }
      )
      setDeleteTarget({ key: res.key, expected: res.source })
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '读取数据失败')
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader
        title="业务数据"
        description="查看、创建或带乐观锁编辑当前软件的 ctx.data 持久键值记录"
        actions={
          <>
            <Button variant="outline" size="sm" loading={loading} onClick={() => void load(null, false)}>
              <RefreshCw className="h-3.5 w-3.5" />
              刷新
            </Button>
            <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              新建数据
            </Button>
          </>
        }
      />

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
        <Input
          value={prefix}
          onChange={(e) => setPrefix(e.target.value)}
          placeholder="按数据键前缀筛选（如 license:）"
          className="pl-8.5 font-mono text-xs"
        />
      </div>

      {error && (
        <Card className="p-4 text-xs text-danger border-danger/30 bg-danger/5">{error}</Card>
      )}

      {loading && rows.length === 0 ? (
        <Spinner label="加载业务数据…" />
      ) : rows.length === 0 ? (
        <EmptyState icon={<Database className="h-5 w-5" />} title="暂无业务数据" />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-border bg-sidebar/60 text-[11px] font-medium text-muted">
                <tr>
                  <th className="px-4 py-2.5">数据键</th>
                  <th className="px-3 py-2.5 w-24">类型</th>
                  <th className="px-3 py-2.5">值预览</th>
                  <th className="px-4 py-2.5 text-right w-32">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((row) => (
                  <tr key={row.key} className="hover:bg-surface-hover/55">
                    <td className="px-4 py-2.5 font-mono text-xs text-fg max-w-[260px] truncate">
                      {row.key}
                    </td>
                    <td className="px-3 py-2.5">
                      <Badge>{row.type}</Badge>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-muted max-w-[360px] truncate">
                      {row.preview}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <Button size="xs" variant="ghost" onClick={() => void openEditor(row.key)}>
                        <Edit3 className="h-3 w-3" />
                        编辑
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        className="text-danger"
                        onClick={() => void prepareDelete(row.key)}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {cursor && (
            <div className="border-t border-border p-3 text-center">
              <Button variant="outline" size="sm" loading={loadingMore} onClick={() => void load(cursor, true)}>
                加载更多
              </Button>
            </div>
          )}
        </Card>
      )}

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建业务数据"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={saving}
              onClick={async () => {
                setSaving(true)
                try {
                  await manageCall(
                    { ...getCallOptions(), scope: app.id },
                    {
                      op: 'data_create',
                      id: app.id,
                      revision: app.revision,
                      input: { key: createKey.trim(), source: createSource }
                    }
                  )
                  toast.success('数据已创建')
                  setCreateOpen(false)
                  setCreateKey('')
                  setCreateSource('{\n  \n}')
                  await load(null, false)
                } catch (err) {
                  toast.error(err instanceof ApiError ? err.message : '创建失败')
                } finally {
                  setSaving(false)
                }
              }}
            >
              创建
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="数据键" required help="1–256 字节 UTF-8 文本">
            <Input
              autoFocus
              value={createKey}
              onChange={(e) => setCreateKey(e.target.value)}
              placeholder="例如 config:banner"
              className="font-mono text-xs"
            />
          </Field>
          <Field label="JSON 值" required help="有限 UTF-8 JSON，最大 64 KiB，根值不可为 null">
            <Textarea
              rows={8}
              value={createSource}
              onChange={(e) => setCreateSource(e.target.value)}
              className="font-mono text-xs"
            />
          </Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(editModal)}
        onClose={() => setEditModal(null)}
        title="编辑业务数据"
        description={editModal?.key}
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setEditModal(null)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={saving}
              onClick={async () => {
                if (!editModal) return
                setSaving(true)
                try {
                  await manageCall(
                    { ...getCallOptions(), scope: app.id },
                    {
                      op: 'data_save',
                      id: app.id,
                      revision: app.revision,
                      input: {
                        key: editModal.key,
                        expected: editModal.expected,
                        source: editModal.source
                      }
                    }
                  )
                  toast.success('数据已保存')
                  setEditModal(null)
                  await load(null, false)
                } catch (err) {
                  toast.error(err instanceof ApiError ? err.message : '保存失败')
                } finally {
                  setSaving(false)
                }
              }}
            >
              保存修改
            </Button>
          </>
        }
      >
        {editModal && (
          <Textarea
            rows={12}
            value={editModal.source}
            onChange={(e) => setEditModal({ ...editModal, source: e.target.value })}
            className="font-mono text-xs"
          />
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return
          try {
            await manageCall(
              { ...getCallOptions(), scope: app.id },
              {
                op: 'data_delete',
                id: app.id,
                revision: app.revision,
                input: { key: deleteTarget.key, expected: deleteTarget.expected }
              }
            )
            toast.success('数据已删除')
            setDeleteTarget(null)
            await load(null, false)
          } catch (err) {
            toast.error(err instanceof ApiError ? err.message : '删除失败')
          }
        }}
        title="删除业务数据"
        description={`确认删除键「${deleteTarget?.key}」？此操作无法撤销。`}
        confirmLabel="删除"
        danger
      />
    </div>
  )
}

export function ModulesPage({ app }: { app: SoftwareSummary }) {
  const { getCallOptions } = useAppStore()
  const [manageActions, setManageActions] = useState<string[]>([])
  const [publicActions, setPublicActions] = useState<string[]>([])
  const [runInput, setRunInput] = useState('')
  const [runOutput, setRunOutput] = useState<string | null>(null)
  const [running, setRunning] = useState(false)

  const [selectedAction, setSelectedAction] = useState('')
  const [argsJson, setArgsJson] = useState('{}')
  const [invokeOutput, setInvokeOutput] = useState<string | null>(null)
  const [invoking, setInvoking] = useState(false)

  useEffect(() => {
    void manageCall<{ manage?: string[]; public?: string[] }>(
      { ...getCallOptions(), scope: app.id },
      { op: 'actions', id: app.id }
    )
      .then((res) => {
        const m = Array.isArray(res.manage) ? res.manage : []
        const p = Array.isArray(res.public) ? res.public : []
        setManageActions(m)
        setPublicActions(p)
        if (m[0] && !selectedAction) setSelectedAction(m[0])
      })
      .catch(() => {})
  }, [getCallOptions, app.id, app.revision])

  const executeRun = async (e: React.FormEvent) => {
    e.preventDefault()
    setRunning(true)
    try {
      const res = await manageCall<{ output?: string }>(
        { ...getCallOptions(), scope: app.id },
        { op: 'run', id: app.id, input: runInput }
      )
      setRunOutput(res.output ?? JSON.stringify(res, null, 2))
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '运行失败')
    } finally {
      setRunning(false)
    }
  }

  const executeInvoke = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedAction.trim()) {
      toast.error('请选择或输入管理操作名')
      return
    }
    let parsed: Record<string, unknown>
    try {
      const val = JSON.parse(argsJson)
      if (!val || typeof val !== 'object' || Array.isArray(val)) {
        toast.error('参数必须是 JSON 对象')
        return
      }
      parsed = val as Record<string, unknown>
    } catch {
      toast.error('参数 JSON 格式无效')
      return
    }
    setInvoking(true)
    try {
      const res = await invokeSoftwareAction(getCallOptions(), app, selectedAction.trim(), parsed)
      setInvokeOutput(JSON.stringify(res, null, 2))
      toast.success('操作执行完成')
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '执行失败')
    } finally {
      setInvoking(false)
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader
        title="业务模块测试台"
        description="调试 backend/main.lua 的 run 预览入口与已注册的 manage 操作"
      />

      {/* run 入口 */}
      <Card className="p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-fg">
          <Terminal className="h-4 w-4 text-brand" />
          run(ctx) 入口预览
        </div>
        <form onSubmit={executeRun} className="flex gap-2.5">
          <Input
            value={runInput}
            onChange={(e) => setRunInput(e.target.value)}
            placeholder="输入测试文本（留空默认返回就绪提示）"
            className="flex-1"
          />
          <Button type="submit" variant="primary" loading={running}>
            <Play className="h-3.5 w-3.5" />
            运行
          </Button>
        </form>
        {runOutput !== null && (
          <pre className="rounded-xl border border-border bg-sidebar p-3.5 font-mono text-xs text-fg overflow-x-auto">
            {runOutput}
          </pre>
        )}
      </Card>

      {/* manage 操作调试 */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <Card className="p-4 lg:col-span-4 space-y-3">
          <div className="text-xs font-semibold text-fg">
            已注册管理动作 ({manageActions.length})
          </div>
          <div className="max-h-72 space-y-1 overflow-y-auto">
            {manageActions.map((act) => (
              <button
                key={act}
                type="button"
                onClick={() => setSelectedAction(act)}
                className={cn(
                  'w-full rounded-lg px-2.5 py-1.5 text-left font-mono text-xs transition-colors cursor-pointer',
                  selectedAction === act
                    ? 'bg-brand-soft text-brand font-medium'
                    : 'text-fg-secondary hover:bg-surface-hover'
                )}
              >
                {act}
              </button>
            ))}
          </div>
          {publicActions.length > 0 && (
            <div className="border-t border-border pt-3">
              <div className="mb-1.5 text-[11px] font-medium text-muted">
                公开终端动作 ({publicActions.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {publicActions.map((p) => (
                  <Badge key={p}>{p}</Badge>
                ))}
              </div>
            </div>
          )}
        </Card>

        <Card className="p-5 lg:col-span-8 space-y-4">
          <form onSubmit={executeInvoke} className="space-y-4">
            <Field label="管理动作名" required>
              <Input
                value={selectedAction}
                onChange={(e) => setSelectedAction(e.target.value)}
                placeholder="从左侧点选或手动输入"
                className="font-mono text-xs"
              />
            </Field>
            <Field label="输入参数 JSON（对象）">
              <Textarea
                rows={6}
                value={argsJson}
                onChange={(e) => setArgsJson(e.target.value)}
                className="font-mono text-xs"
              />
            </Field>
            <Button type="submit" variant="primary" loading={invoking}>
              <Play className="h-3.5 w-3.5" />
              执行管理动作
            </Button>
          </form>

          {invokeOutput !== null && (
            <div>
              <div className="mb-1.5 text-xs font-medium text-muted">返回结果</div>
              <pre className="max-h-72 overflow-auto rounded-xl border border-border bg-sidebar p-3.5 font-mono text-xs text-fg">
                {invokeOutput}
              </pre>
            </div>
          )}
        </Card>
      </div>
    </div>
  )
}

export function DiagnosticsPage({ app }: { app: SoftwareSummary }) {
  const { getCallOptions, openResourceAt } = useAppStore()
  const [items, setItems] = useState<DiagnosticRecord[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    async (after?: string | null, append = false) => {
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
        const next = Array.isArray(res.items) ? res.items : []
        setItems((prev) => (append ? [...prev, ...next] : next))
        setCursor(res.after || null)
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '加载诊断记录失败')
      } finally {
        setLoading(false)
      }
    },
    [getCallOptions, app]
  )

  useEffect(() => {
    void load(null, false)
  }, [load])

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
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader
        title="运行诊断"
        description="记录业务 Lua 运行异常，可直接一键定位到源码文件和具体行号"
        actions={
          <Button variant="outline" size="sm" loading={loading} onClick={() => void load(null, false)}>
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </Button>
        }
      />

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="筛选错误信息、操作名或文件路径…"
          className="pl-8.5"
        />
      </div>

      {error && (
        <Card className="p-4 text-xs text-danger border-danger/30 bg-danger/5">{error}</Card>
      )}

      {loading && items.length === 0 ? (
        <Spinner label="加载运行诊断…" />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<TriangleAlert className="h-5 w-5" />}
          title="暂无运行诊断记录"
          description="业务 Lua 运行正常，没有未处理的错误记录。"
        />
      ) : (
        <div className="space-y-3">
          {filtered.map((item, idx) => (
            <Card key={item.serial ?? idx} className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge tone="danger">{item.action || 'Lua 异常'}</Badge>
                    {item.count && item.count > 1 && <Badge tone="warning">发生 {item.count} 次</Badge>}
                    <span className="font-mono text-muted">{formatUnixTime(item.time, true)}</span>
                  </div>
                  <p className="font-mono text-xs text-fg break-all">{item.message}</p>
                  {item.path && (
                    <div className="font-mono text-[11px] text-muted">
                      位置：{item.path}
                      {item.line ? `:${item.line}` : ''}
                    </div>
                  )}
                </div>
                {item.path && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => openResourceAt(item.path!, item.line)}
                  >
                    <Code2 className="h-3 w-3" />
                    定位源码
                  </Button>
                )}
              </div>
            </Card>
          ))}
          {cursor && (
            <div className="text-center pt-2">
              <Button variant="outline" size="sm" onClick={() => void load(cursor, true)}>
                加载更多
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
