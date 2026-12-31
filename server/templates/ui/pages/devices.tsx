// @title 设备与在线
// @icon users
// @order 30
// @perm sessions

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Cpu, PlugZap, Search, Unlink, Users, X } from 'lucide-react'
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  ScrollArea,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsList,
  TabsTrigger,
  useTraa
} from '@traa/ui'
import {
  formatUnixTime,
  SESSION_STATUS_META
} from '../lib/format'
import { ConfirmActionDialog, ErrorAlert, TableSkeleton } from '../components/FormFields'

interface SessionRecord {
  id: string
  status: string
  key?: string
  license?: string
  owner?: string
  device?: string
  ip?: string
  started?: number
  touched?: number
  ended?: number
  timeout?: number
  verify_interval?: number
  tainted?: boolean
  taint_reason?: string
  taint_at?: number
}

interface DeviceRecord {
  device: string
  online: boolean
  key?: string
  license: string
  owner?: string
  ip?: string
  uses?: number
  touched?: number
  unbind_effect?: string
}

function formatTaintReason(reason?: string): string {
  if (reason === 'attestation_failed') return '完整性校验失败'
  if (reason === 'env_risk') return '环境风险（调试器/Hook）'
  return reason || '风控异常'
}

function formatSessionSubject(s: SessionRecord): string {
  return s.license || '—'
}

export default function DevicesPage() {
  const traa = useTraa()
  const licenseFilter = traa.filters.license || ''
  const query = traa.filters.q || ''
  const tab = traa.filters.tab === 'devices' ? 'devices' : 'sessions'

  const [sessions, setSessions] = useState<SessionRecord[]>([])
  const [sessionsCursor, setSessionsCursor] = useState<string | null>(null)
  const [devices, setDevices] = useState<DeviceRecord[]>([])
  const [devicesCursor, setDevicesCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [detail, setDetail] = useState<SessionRecord | null>(null)
  const [disconnectTarget, setDisconnectTarget] = useState<SessionRecord | null>(null)
  const [unbindTarget, setUnbindTarget] = useState<DeviceRecord | null>(null)
  const seqRef = useRef(0)

  const queryTrimmed = query.trim()
  const queryIsLicenseId = /^[0-9a-f]{64}$/i.test(queryTrimmed)
  const effectiveLicenseFilter = licenseFilter.trim() || (queryIsLicenseId ? queryTrimmed.toLowerCase() : '')

  const loadSessions = useCallback(
    async (after?: string | null, append = false) => {
      const seq = ++seqRef.current
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const input: Record<string, unknown> = {}
        if (effectiveLicenseFilter) input.license = effectiveLicenseFilter
        if (after) input.after = after
        const res = await traa.invoke<{ items?: SessionRecord[]; after?: string }>('sessions', input)
        if (seq !== seqRef.current) return
        const rows = Array.isArray(res.items) ? res.items : []
        setSessions((prev) => (append ? [...prev, ...rows] : rows))
        setSessionsCursor(res.after || null)
      } catch (err) {
        if (seq !== seqRef.current) return
        setError(err instanceof Error ? err.message : '加载会话失败')
      } finally {
        if (seq === seqRef.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [effectiveLicenseFilter]
  )

  const loadDevices = useCallback(
    async (after?: string | null, append = false) => {
      const seq = ++seqRef.current
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const input: Record<string, unknown> = {}
        if (effectiveLicenseFilter) input.license = effectiveLicenseFilter
        if (after) input.after = after
        const res = await traa.invoke<{ items?: DeviceRecord[]; after?: string }>('devices', input)
        if (seq !== seqRef.current) return
        const rows = Array.isArray(res.items) ? res.items : []
        setDevices((prev) => (append ? [...prev, ...rows] : rows))
        setDevicesCursor(res.after || null)
      } catch (err) {
        if (seq !== seqRef.current) return
        setError(err instanceof Error ? err.message : '加载设备失败')
      } finally {
        if (seq === seqRef.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [effectiveLicenseFilter]
  )

  const reload = useCallback(
    async (after?: string | null, append = false) => {
      if (tab === 'devices') await loadDevices(after, append)
      else await loadSessions(after, append)
    },
    [tab, loadDevices, loadSessions]
  )

  useEffect(() => {
    const t = window.setTimeout(() => void reload(null, false), 150)
    return () => window.clearTimeout(t)
  }, [reload])

  const filteredSessions = useMemo(() => {
    const q = queryTrimmed.toLowerCase()
    if (!q || queryIsLicenseId) return sessions
    return sessions.filter(
      (s) =>
        s.id.toLowerCase().includes(q) ||
        (s.device || '').toLowerCase().includes(q) ||
        (s.ip || '').toLowerCase().includes(q) ||
        (s.key || '').toLowerCase().includes(q) ||
        (s.owner || '').toLowerCase().includes(q)
    )
  }, [sessions, queryTrimmed, queryIsLicenseId])

  const filteredDevices = useMemo(() => {
    const q = queryTrimmed.toLowerCase()
    if (!q || queryIsLicenseId) return devices
    return devices.filter(
      (d) =>
        d.device.toLowerCase().includes(q) ||
        (d.ip || '').toLowerCase().includes(q) ||
        (d.key || '').toLowerCase().includes(q) ||
        (d.owner || '').toLowerCase().includes(q)
    )
  }, [devices, queryTrimmed, queryIsLicenseId])

  const renderSubject = (s: SessionRecord) => {
    if (!s.license) return <span className="text-muted-foreground">—</span>
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          variant="link"
          size="xs"
          className="h-auto p-0 font-mono text-foreground"
          onClick={() => void traa.navigate('licenses', { search: s.license! })}
        >
          {s.key || '—'}
        </Button>
        {s.owner && (
          <Badge
            variant="secondary"
            className="cursor-pointer font-mono text-[11px]"
            onClick={() => void traa.navigate('users', { search: s.owner! })}
          >
            {s.owner}
          </Badge>
        )}
      </div>
    )
  }

  const rawItems = tab === 'devices' ? devices : sessions
  const filteredItems = tab === 'devices' ? filteredDevices : filteredSessions
  const cursor = tab === 'devices' ? devicesCursor : sessionsCursor

  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={tab} onValueChange={(v) => traa.setFilter('tab', v)}>
            <TabsList>
              <TabsTrigger value="sessions">
                在线会话{sessions.length > 0 ? ` (${sessions.length})` : ''}
              </TabsTrigger>
              <TabsTrigger value="devices">
                绑定设备{devices.length > 0 ? ` (${devices.length})` : ''}
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <InputGroup className="w-60">
            <InputGroupAddon align="inline-start">
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              value={query}
              onChange={(e) => traa.setFilter('q', e.target.value)}
              placeholder="搜索设备、IP、账号或卡密 ID"
            />
          </InputGroup>
          {licenseFilter && (
            <Badge variant="secondary" className="gap-1 font-mono text-xs font-normal">
              卡密: {licenseFilter.slice(0, 10)}…
              <button
                type="button"
                aria-label="清除卡密筛选"
                onClick={() => traa.setFilter('license', '')}
                className="ml-0.5 rounded-xs hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </Badge>
          )}
        </div>
      </div>

      {error && <ErrorAlert message={error} onRetry={() => void reload(null, false)} />}
      {!error && loading && rawItems.length === 0 && <TableSkeleton rows={5} />}
      {!error && !loading && rawItems.length === 0 && (
        <Empty className="rounded-lg border py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              {tab === 'devices' ? <Cpu /> : <Users />}
            </EmptyMedia>
            <EmptyTitle>{tab === 'devices' ? '暂无绑定设备' : '暂无会话记录'}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      )}
      {!error && !loading && rawItems.length > 0 && filteredItems.length === 0 && (
        <Empty className="rounded-lg border py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Search />
            </EmptyMedia>
            <EmptyTitle>{tab === 'devices' ? '无匹配设备' : '无匹配会话'}</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" size="xs" onClick={() => traa.setFilter('q', '')}>
              清空筛选
            </Button>
          </EmptyContent>
        </Empty>
      )}

      {!error && tab === 'sessions' && filteredSessions.length > 0 && (
        <div className="flex flex-col gap-3">
          <div className="overflow-hidden rounded-lg border">
            <Table>
              <TableHeader className="bg-muted/30">
                <TableRow className="hover:bg-transparent">
                  <TableHead>状态</TableHead>
                  <TableHead>关联卡密</TableHead>
                  <TableHead>设备</TableHead>
                  <TableHead>IP</TableHead>
                  <TableHead>最近活动</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredSessions.map((s) => {
                  const st = SESSION_STATUS_META[s.status] || {
                    label: s.status,
                    variant: 'outline' as const
                  }
                  return (
                    <TableRow key={s.id} onClick={() => setDetail(s)} className="cursor-pointer">
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant={st.variant}>{st.label}</Badge>
                          {s.tainted && (
                            <Badge variant="destructive" className="text-[11px]">
                              已标脏
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="font-mono text-xs" onClick={(e) => e.stopPropagation()}>
                        {renderSubject(s)}
                      </TableCell>
                      <TableCell className="max-w-[200px] truncate font-mono text-xs">
                        {s.device || '—'}
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                        {s.ip || '—'}
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
                        {formatUnixTime(s.touched)}
                      </TableCell>
                      <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                        <Button
                          size="xs"
                          variant="ghost"
                          className="text-destructive hover:text-destructive"
                          onClick={() => setDisconnectTarget(s)}
                        >
                          <PlugZap data-icon="inline-start" />
                          断开
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
          {cursor && (
            <div className="flex justify-center">
              <Button
                variant="outline"
                size="sm"
                disabled={loadingMore}
                onClick={() => void reload(cursor, true)}
              >
                {loadingMore && <Spinner data-icon="inline-start" />}
                加载更多
              </Button>
            </div>
          )}
        </div>
      )}

      {!error && tab === 'devices' && filteredDevices.length > 0 && (
        <div className="flex flex-col gap-3">
          <div className="overflow-hidden rounded-lg border">
            <Table>
              <TableHeader className="bg-muted/30">
                <TableRow className="hover:bg-transparent">
                  <TableHead>设备</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>关联卡密</TableHead>
                  <TableHead>最近 IP</TableHead>
                  <TableHead>使用次数</TableHead>
                  <TableHead>最近使用</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredDevices.map((d) => (
                  <TableRow key={`${d.license}-${d.device}`}>
                    <TableCell className="font-mono text-xs">{d.device}</TableCell>
                    <TableCell>
                      <Badge variant={d.online ? 'default' : 'outline'}>
                        {d.online ? '在线' : '离线'}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          variant="link"
                          size="xs"
                          className="h-auto p-0 font-mono text-foreground"
                          onClick={() => void traa.navigate('licenses', { search: d.license })}
                        >
                          {d.key || '—'}
                        </Button>
                        {d.owner && (
                          <Badge
                            variant="secondary"
                            className="cursor-pointer font-mono text-[11px]"
                            onClick={() => void traa.navigate('users', { search: d.owner! })}
                          >
                            {d.owner}
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                      {d.ip || '—'}
                    </TableCell>
                    <TableCell className="font-mono text-xs tabular-nums">{d.uses ?? 0}</TableCell>
                    <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
                      {formatUnixTime(d.touched)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="xs"
                        variant="ghost"
                        className="text-destructive hover:text-destructive"
                        onClick={() => setUnbindTarget(d)}
                      >
                        <Unlink data-icon="inline-start" />
                        解绑
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {cursor && (
            <div className="flex justify-center">
              <Button
                variant="outline"
                size="sm"
                disabled={loadingMore}
                onClick={() => void reload(cursor, true)}
              >
                {loadingMore && <Spinner data-icon="inline-start" />}
                加载更多
              </Button>
            </div>
          )}
        </div>
      )}

      <Dialog open={Boolean(detail)} onOpenChange={(o) => !o && setDetail(null)}>
        <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle>会话详情</DialogTitle>
            {detail && <DialogDescription className="font-mono text-xs">{detail.id}</DialogDescription>}
          </DialogHeader>
          {detail && (
            <ScrollArea className="-mx-1 min-h-0 flex-1 px-1">
              <div className="divide-y py-1 text-xs">
                {[
                  ['状态', SESSION_STATUS_META[detail.status]?.label || detail.status],
                  ...(detail.tainted
                    ? [
                        ['风控状态', '已标脏（静默降级）'],
                        ['标脏原因', formatTaintReason(detail.taint_reason)],
                        ['标脏时间', formatUnixTime(detail.taint_at, true)]
                      ]
                    : []),
                  ['会话 ID', detail.id],
                  ['关联主体', formatSessionSubject(detail)],
                  ...(detail.owner ? [['归属账号', detail.owner]] : []),
                  ['设备', detail.device || '—'],
                  ['IP', detail.ip || '—'],
                  ['登录时间', formatUnixTime(detail.started, true)],
                  ['最近活动', formatUnixTime(detail.touched, true)],
                  ['结束时间', formatUnixTime(detail.ended, true)],
                  ['验证间隔 / 有效期', `${detail.verify_interval ?? '—'}s / ${detail.timeout ?? '—'}s`]
                ].map(([k, v]) => (
                  <div key={k} className="flex items-start justify-between gap-4 py-2.5">
                    <span className="shrink-0 text-muted-foreground">{k}</span>
                    <span className="break-all text-right font-mono tabular-nums">{v}</span>
                  </div>
                ))}
              </div>
            </ScrollArea>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmActionDialog
        open={Boolean(disconnectTarget)}
        title="断开会话"
        description={`断开会话 ${disconnectTarget?.id || ''}？`}
        confirmLabel="断开"
        danger
        onClose={() => setDisconnectTarget(null)}
        onConfirm={async () => {
          if (!disconnectTarget) return
          try {
            await traa.invoke('disconnect', { id: disconnectTarget.id })
            void traa.toast('已断开会话', 'success')
            setDisconnectTarget(null)
            await reload(null, false)
          } catch (err) {
            void traa.toast(err instanceof Error ? err.message : '断开失败', 'error')
          }
        }}
      />

      <ConfirmActionDialog
        open={Boolean(unbindTarget)}
        title="解绑设备"
        description={`解绑 ${unbindTarget?.device || ''} 并结束其会话？${
          unbindTarget?.unbind_effect ? `（${unbindTarget.unbind_effect}）` : ''
        }`}
        confirmLabel="解绑"
        danger
        onClose={() => setUnbindTarget(null)}
        onConfirm={async () => {
          if (!unbindTarget) return
          try {
            await traa.invoke('unbind', {
              ids: [unbindTarget.license],
              device: unbindTarget.device
            })
            void traa.toast('已解绑', 'success')
            setUnbindTarget(null)
            await reload(null, false)
          } catch (err) {
            void traa.toast(err instanceof Error ? err.message : '解绑失败', 'error')
          }
        }}
      />
    </div>
  )
}
