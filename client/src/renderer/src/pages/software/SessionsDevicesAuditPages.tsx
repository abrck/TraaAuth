import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Bell,
  Cpu,
  FileSearch,
  FileText,
  PlugZap,
  RefreshCw,
  Search,
  Send,
  Unlink,
  Users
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
  type BadgeTone
} from '@/components/ui/Primitives'
import { ConfirmDialog, Drawer, Modal } from '@/components/ui/Overlay'
import { ApiError, invokeSoftwareAction } from '@/lib/api'
import { formatUnixTime, maskSecret } from '@/lib/format'
import { useAppStore } from '@/store/useAppStore'
import type { AuditRecord, DeviceRecord, SessionRecord, SoftwareSummary } from '@shared/types'

const SESSION_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  online: { label: '在线', tone: 'success' },
  offline: { label: '离线', tone: 'default' },
  expired: { label: '已过期', tone: 'warning' },
  timeout: { label: '已超时', tone: 'warning' },
  disconnected: { label: '已断开', tone: 'default' },
  logout: { label: '已退出', tone: 'default' }
}

export function SessionsPage({ app }: { app: SoftwareSummary }) {
  const { getCallOptions, pageFilters, setPageFilter, setSoftwarePage } = useAppStore()
  const [licenseFilter, setLicenseFilter] = useState(pageFilters.sessions?.license || '')
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<SessionRecord[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [detail, setDetail] = useState<SessionRecord | null>(null)
  const [rpcModal, setRpcModal] = useState<{ mode: 'call' | 'send'; session: SessionRecord } | null>(null)
  const [rpcMethod, setRpcMethod] = useState('')
  const [rpcParams, setRpcParams] = useState('{}')
  const [rpcBusy, setRpcBusy] = useState(false)
  const [rpcResult, setRpcResult] = useState<unknown>(null)

  const [receiptOpen, setReceiptOpen] = useState(false)
  const [receiptId, setReceiptId] = useState('')
  const [disconnectTarget, setDisconnectTarget] = useState<SessionRecord | null>(null)

  useEffect(() => {
    if (pageFilters.sessions?.license !== undefined) {
      setLicenseFilter(pageFilters.sessions.license)
    }
  }, [pageFilters.sessions?.license])

  const load = useCallback(
    async (after?: string | null, append = false) => {
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const input: Record<string, unknown> = { mode: 'sessions' }
        if (licenseFilter.trim()) input.license = licenseFilter.trim()
        if (after) input.after = after
        const res = await invokeSoftwareAction<{ items?: SessionRecord[]; after?: string }>(
          getCallOptions(),
          app,
          'activity',
          input
        )
        const rows = Array.isArray(res.items) ? res.items : []
        setItems((prev) => (append ? [...prev, ...rows] : rows))
        setCursor(res.after || null)
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '加载会话失败')
      } finally {
        setLoading(false)
        setLoadingMore(false)
      }
    },
    [getCallOptions, app, licenseFilter]
  )

  useEffect(() => {
    const t = window.setTimeout(() => void load(null, false), 150)
    return () => window.clearTimeout(t)
  }, [load])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (s) =>
        s.id.toLowerCase().includes(q) ||
        (s.device || '').toLowerCase().includes(q) ||
        (s.ip || '').toLowerCase().includes(q) ||
        (s.key || '').toLowerCase().includes(q)
    )
  }, [items, query])

  const submitRpc = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!rpcModal || !rpcMethod.trim()) return
    let parsed: unknown
    try {
      parsed = JSON.parse(rpcParams)
    } catch {
      toast.error('参数必须是合法的 JSON')
      return
    }
    setRpcBusy(true)
    try {
      const action = rpcModal.mode === 'call' ? 'client_call' : 'client_send'
      const res = await invokeSoftwareAction(getCallOptions(), app, action, {
        session_id: rpcModal.session.id,
        method: rpcMethod.trim(),
        params: parsed
      })
      toast.success(rpcModal.mode === 'call' ? '已发送终端调用' : '通知已发送')
      setRpcModal(null)
      setRpcMethod('')
      setRpcParams('{}')
      if (rpcModal.mode === 'call') {
        setRpcResult(res)
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '发送失败')
    } finally {
      setRpcBusy(false)
    }
  }

  const queryReceipt = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!receiptId.trim()) return
    setRpcBusy(true)
    try {
      const res = await invokeSoftwareAction(getCallOptions(), app, 'client_result', {
        id: receiptId.trim()
      })
      setReceiptOpen(false)
      setRpcResult(res)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '查询回执失败')
    } finally {
      setRpcBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader
        title="在线会话"
        description="实时监控登录会话，向终端发起函数调用、下发通知或强制断开"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setReceiptOpen(true)}>
              <FileSearch className="h-3.5 w-3.5" />
              查询回执
            </Button>
            <Button variant="outline" size="sm" loading={loading} onClick={() => void load(null, false)}>
              <RefreshCw className="h-3.5 w-3.5" />
              刷新
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap gap-2.5">
        <div className="relative max-w-xs flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选本页设备、IP 或会话 ID…"
            className="pl-8.5"
          />
        </div>
        <Input
          value={licenseFilter}
          onChange={(e) => {
            setLicenseFilter(e.target.value)
            setPageFilter('sessions', 'license', e.target.value)
          }}
          placeholder="按卡密 ID（64位十六进制）筛选"
          className="max-w-sm font-mono text-xs"
        />
      </div>

      {error && (
        <Card className="p-4 text-xs text-danger border-danger/30 bg-danger/5">{error}</Card>
      )}

      {loading && items.length === 0 ? (
        <Spinner label="加载会话记录…" />
      ) : filtered.length === 0 ? (
        <EmptyState icon={<Users className="h-5 w-5" />} title="暂无会话记录" />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-border bg-sidebar/60 text-[11px] font-medium text-muted">
                <tr>
                  <th className="px-4 py-2.5">状态</th>
                  <th className="px-3 py-2.5">关联卡密</th>
                  <th className="px-3 py-2.5">设备</th>
                  <th className="px-3 py-2.5">IP</th>
                  <th className="px-3 py-2.5">最近活动</th>
                  <th className="px-4 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((s) => {
                  const st = SESSION_STATUS[s.status] || { label: s.status, tone: 'default' as BadgeTone }
                  return (
                    <tr key={s.id} className="hover:bg-surface-hover/55 transition-colors">
                      <td className="px-4 py-2.5">
                        <Badge tone={st.tone} dot>
                          {st.label}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-xs">
                        {s.license ? (
                          <button
                            type="button"
                            onClick={() => setSoftwarePage('licenses', { search: s.license! })}
                            className="text-fg hover:text-brand cursor-pointer"
                          >
                            {maskSecret(s.key)}
                          </button>
                        ) : (
                          <span className="text-muted">免费会话</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-xs text-fg-secondary max-w-[160px] truncate">
                        {s.device || '—'}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-xs text-muted">{s.ip || '—'}</td>
                      <td className="px-3 py-2.5 font-mono text-xs text-muted whitespace-nowrap">
                        {formatUnixTime(s.touched)}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => setRpcModal({ mode: 'call', session: s })}
                          >
                            <Send className="h-3 w-3" />
                            调用
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => setRpcModal({ mode: 'send', session: s })}
                          >
                            <Bell className="h-3 w-3" />
                            通知
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            className="text-danger"
                            onClick={() => setDisconnectTarget(s)}
                          >
                            <PlugZap className="h-3 w-3" />
                            断开
                          </Button>
                          <Button size="xs" variant="ghost" onClick={() => setDetail(s)}>
                            详情
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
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
        open={Boolean(rpcModal)}
        onClose={() => setRpcModal(null)}
        title={rpcModal?.mode === 'call' ? '调用终端函数' : '向终端发送通知'}
        description={`目标会话：${rpcModal?.session.id}`}
        footer={
          <>
            <Button variant="outline" onClick={() => setRpcModal(null)}>
              取消
            </Button>
            <Button variant="primary" loading={rpcBusy} onClick={submitRpc}>
              发送
            </Button>
          </>
        }
      >
        <form onSubmit={submitRpc} className="space-y-4">
          <Field label="终端函数名" required>
            <Input
              autoFocus
              value={rpcMethod}
              onChange={(e) => setRpcMethod(e.target.value)}
              placeholder="例如 refresh_config"
            />
          </Field>
          <Field label="参数 JSON">
            <Textarea
              rows={5}
              className="font-mono text-xs"
              value={rpcParams}
              onChange={(e) => setRpcParams(e.target.value)}
            />
          </Field>
        </form>
      </Modal>

      <Modal
        open={receiptOpen}
        onClose={() => setReceiptOpen(false)}
        title="查询终端调用回执"
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setReceiptOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={rpcBusy} onClick={queryReceipt}>
              查询
            </Button>
          </>
        }
      >
        <form onSubmit={queryReceipt}>
          <Field label="调用 ID" required>
            <Input
              autoFocus
              value={receiptId}
              onChange={(e) => setReceiptId(e.target.value)}
              placeholder="输入 client_call 返回的调用 ID"
            />
          </Field>
        </form>
      </Modal>

      <Drawer
        open={rpcResult !== null}
        onClose={() => setRpcResult(null)}
        title="执行结果"
      >
        <pre className="rounded-xl border border-border bg-sidebar p-4 font-mono text-xs text-fg overflow-x-auto">
          {JSON.stringify(rpcResult, null, 2)}
        </pre>
      </Drawer>

      <Drawer open={Boolean(detail)} onClose={() => setDetail(null)} title="会话详情" subtitle={detail?.id}>
        {detail && (
          <div className="grid grid-cols-1 gap-2.5 text-xs">
            {[
              ['状态', SESSION_STATUS[detail.status]?.label || detail.status],
              ['会话 ID', detail.id],
              ['卡密 ID', detail.license || '—'],
              ['设备标识', detail.device || '—'],
              ['IP 地址', detail.ip || '—'],
              ['登录时间', formatUnixTime(detail.started, true)],
              ['最近活动', formatUnixTime(detail.touched, true)],
              ['结束时间', formatUnixTime(detail.ended, true)],
              ['验证间隔 / 有效期', `${detail.verify_interval ?? '—'}s / ${detail.timeout ?? '—'}s`]
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border border-border p-2.5">
                <div className="text-[11px] text-muted">{k}</div>
                <div className="mt-0.5 font-mono text-fg break-all">{v}</div>
              </div>
            ))}
          </div>
        )}
      </Drawer>

      <ConfirmDialog
        open={Boolean(disconnectTarget)}
        onClose={() => setDisconnectTarget(null)}
        onConfirm={async () => {
          if (!disconnectTarget) return
          try {
            await invokeSoftwareAction(getCallOptions(), app, 'disconnect', { id: disconnectTarget.id })
            toast.success('会话已断开')
            setDisconnectTarget(null)
            await load(null, false)
          } catch (err) {
            toast.error(err instanceof ApiError ? err.message : '断开会话失败')
          }
        }}
        title="断开会话"
        description={`确认强制断开会话 ${disconnectTarget?.id}？`}
        confirmLabel="断开"
        danger
      />
    </div>
  )
}

export function DevicesPage({ app }: { app: SoftwareSummary }) {
  const { getCallOptions, pageFilters, setPageFilter, setSoftwarePage } = useAppStore()
  const [licenseFilter, setLicenseFilter] = useState(pageFilters.devices?.license || '')
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<DeviceRecord[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unbindTarget, setUnbindTarget] = useState<DeviceRecord | null>(null)

  useEffect(() => {
    if (pageFilters.devices?.license !== undefined) {
      setLicenseFilter(pageFilters.devices.license)
    }
  }, [pageFilters.devices?.license])

  const load = useCallback(
    async (after?: string | null, append = false) => {
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const input: Record<string, unknown> = {}
        if (licenseFilter.trim()) input.license = licenseFilter.trim()
        if (after) input.after = after
        const res = await invokeSoftwareAction<{ items?: DeviceRecord[]; after?: string }>(
          getCallOptions(),
          app,
          'devices',
          input
        )
        const rows = Array.isArray(res.items) ? res.items : []
        setItems((prev) => (append ? [...prev, ...rows] : rows))
        setCursor(res.after || null)
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '加载设备失败')
      } finally {
        setLoading(false)
        setLoadingMore(false)
      }
    },
    [getCallOptions, app, licenseFilter]
  )

  useEffect(() => {
    const t = window.setTimeout(() => void load(null, false), 150)
    return () => window.clearTimeout(t)
  }, [load])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (d) =>
        d.device.toLowerCase().includes(q) ||
        (d.ip || '').toLowerCase().includes(q) ||
        (d.key || '').toLowerCase().includes(q)
    )
  }, [items, query])

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader
        title="绑定设备"
        description="查看卡密已绑定的终端设备，支持按单台设备精准解绑"
        actions={
          <Button variant="outline" size="sm" loading={loading} onClick={() => void load(null, false)}>
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </Button>
        }
      />

      <div className="flex flex-wrap gap-2.5">
        <div className="relative max-w-xs flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选设备标识或 IP…"
            className="pl-8.5"
          />
        </div>
        <Input
          value={licenseFilter}
          onChange={(e) => {
            setLicenseFilter(e.target.value)
            setPageFilter('devices', 'license', e.target.value)
          }}
          placeholder="按卡密 ID 筛选"
          className="max-w-sm font-mono text-xs"
        />
      </div>

      {error && (
        <Card className="p-4 text-xs text-danger border-danger/30 bg-danger/5">{error}</Card>
      )}

      {loading && items.length === 0 ? (
        <Spinner label="加载设备列表…" />
      ) : filtered.length === 0 ? (
        <EmptyState icon={<Cpu className="h-5 w-5" />} title="暂无绑定设备" />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-border bg-sidebar/60 text-[11px] font-medium text-muted">
                <tr>
                  <th className="px-4 py-2.5">设备</th>
                  <th className="px-3 py-2.5">状态</th>
                  <th className="px-3 py-2.5">关联卡密</th>
                  <th className="px-3 py-2.5">最近 IP</th>
                  <th className="px-3 py-2.5">使用次数</th>
                  <th className="px-3 py-2.5">最近使用</th>
                  <th className="px-4 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((d) => (
                  <tr key={`${d.license}-${d.device}`} className="hover:bg-surface-hover/55">
                    <td className="px-4 py-2.5 font-mono text-xs text-fg">{d.device}</td>
                    <td className="px-3 py-2.5">
                      <Badge tone={d.online ? 'success' : 'default'} dot>
                        {d.online ? '在线' : '离线'}
                      </Badge>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs">
                      <button
                        type="button"
                        onClick={() => setSoftwarePage('licenses', { search: d.license })}
                        className="text-fg hover:text-brand cursor-pointer"
                      >
                        {maskSecret(d.key)}
                      </button>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-muted">{d.ip || '—'}</td>
                    <td className="px-3 py-2.5 font-mono text-xs text-fg-secondary">{d.uses ?? 0}</td>
                    <td className="px-3 py-2.5 font-mono text-xs text-muted">
                      {formatUnixTime(d.touched)}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Button
                        size="xs"
                        variant="ghost"
                        className="text-danger"
                        onClick={() => setUnbindTarget(d)}
                      >
                        <Unlink className="h-3 w-3" />
                        解绑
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

      <ConfirmDialog
        open={Boolean(unbindTarget)}
        onClose={() => setUnbindTarget(null)}
        onConfirm={async () => {
          if (!unbindTarget) return
          try {
            await invokeSoftwareAction(getCallOptions(), app, 'unbind', {
              ids: [unbindTarget.license],
              device: unbindTarget.device
            })
            toast.success('设备已解绑')
            setUnbindTarget(null)
            await load(null, false)
          } catch (err) {
            toast.error(err instanceof ApiError ? err.message : '解绑设备失败')
          }
        }}
        title="解绑设备"
        description={`解除设备 ${unbindTarget?.device} 的绑定并结束它的会话？${unbindTarget?.unbind_effect ? `（${unbindTarget.unbind_effect}）` : ''}`}
        confirmLabel="解绑"
        danger
      />
    </div>
  )
}

export function AuditPage({ app }: { app: SoftwareSummary }) {
  const { getCallOptions, pageFilters, setPageFilter, setSoftwarePage } = useAppStore()
  const [licenseFilter, setLicenseFilter] = useState(pageFilters.audit?.license || '')
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<AuditRecord[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (pageFilters.audit?.license !== undefined) {
      setLicenseFilter(pageFilters.audit.license)
    }
  }, [pageFilters.audit?.license])

  const load = useCallback(
    async (after?: string | null, append = false) => {
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const input: Record<string, unknown> = { mode: 'audit' }
        if (licenseFilter.trim()) input.license = licenseFilter.trim()
        if (after) input.after = after
        const res = await invokeSoftwareAction<{ items?: AuditRecord[]; after?: string }>(
          getCallOptions(),
          app,
          'activity',
          input
        )
        const rows = Array.isArray(res.items) ? res.items : []
        setItems((prev) => (append ? [...prev, ...rows] : rows))
        setCursor(res.after || null)
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '加载操作记录失败')
      } finally {
        setLoading(false)
        setLoadingMore(false)
      }
    },
    [getCallOptions, app, licenseFilter]
  )

  useEffect(() => {
    const t = window.setTimeout(() => void load(null, false), 150)
    return () => window.clearTimeout(t)
  }, [load])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (r) =>
        r.action.toLowerCase().includes(q) ||
        (r.device || '').toLowerCase().includes(q) ||
        (r.ip || '').toLowerCase().includes(q) ||
        (r.key || '').toLowerCase().includes(q)
    )
  }, [items, query])

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader
        title="操作记录"
        description="卡密管理、绑定解绑与会话审计记录"
        actions={
          <Button variant="outline" size="sm" loading={loading} onClick={() => void load(null, false)}>
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </Button>
        }
      />

      <div className="flex flex-wrap gap-2.5">
        <div className="relative max-w-xs flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选操作类型、设备或 IP…"
            className="pl-8.5"
          />
        </div>
        <Input
          value={licenseFilter}
          onChange={(e) => {
            setLicenseFilter(e.target.value)
            setPageFilter('audit', 'license', e.target.value)
          }}
          placeholder="按卡密 ID 筛选"
          className="max-w-sm font-mono text-xs"
        />
      </div>

      {error && (
        <Card className="p-4 text-xs text-danger border-danger/30 bg-danger/5">{error}</Card>
      )}

      {loading && items.length === 0 ? (
        <Spinner label="加载操作记录…" />
      ) : filtered.length === 0 ? (
        <EmptyState icon={<FileText className="h-5 w-5" />} title="暂无操作记录" />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-border bg-sidebar/60 text-[11px] font-medium text-muted">
                <tr>
                  <th className="px-4 py-2.5">时间</th>
                  <th className="px-3 py-2.5">操作</th>
                  <th className="px-3 py-2.5">关联卡密</th>
                  <th className="px-3 py-2.5">设备</th>
                  <th className="px-3 py-2.5">来源 IP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((row, idx) => (
                  <tr key={row.serial ?? idx} className="hover:bg-surface-hover/55">
                    <td className="px-4 py-2.5 font-mono text-xs text-muted whitespace-nowrap">
                      {formatUnixTime(row.time, true)}
                    </td>
                    <td className="px-3 py-2.5 font-medium text-fg">{row.action}</td>
                    <td className="px-3 py-2.5 font-mono text-xs">
                      {row.license ? (
                        <button
                          type="button"
                          onClick={() => setSoftwarePage('licenses', { search: row.license! })}
                          className="text-fg hover:text-brand cursor-pointer"
                        >
                          {maskSecret(row.key)}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-fg-secondary">
                      {row.device || '—'}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-muted">{row.ip || '—'}</td>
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
    </div>
  )
}
