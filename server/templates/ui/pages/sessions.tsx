// @title 在线会话
// @icon users
// @order 30
// @perm sessions

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Bell,
  FileSearch,
  MoreHorizontal,
  PlugZap,
  Search,
  Send,
  Users
} from 'lucide-react'
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  ScrollArea,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Skeleton,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  useTraa
} from '@traa/ui'
import { formatUnixTime, maskSecret, SESSION_STATUS_META } from '../lib/format'

interface SessionRecord {
  id: string
  status: string
  key?: string
  license?: string
  device?: string
  ip?: string
  started?: number
  touched?: number
  ended?: number
  timeout?: number
  verify_interval?: number
}

export default function SessionsPage() {
  const traa = useTraa()
  const licenseFilter = traa.filters.license || ''
  const query = traa.filters.q || ''

  const [items, setItems] = useState<SessionRecord[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [detail, setDetail] = useState<SessionRecord | null>(null)
  const [rpcModal, setRpcModal] = useState<{ mode: 'call' | 'send'; session: SessionRecord } | null>(null)
  const [rpcMethod, setRpcMethod] = useState('')
  const [rpcParams, setRpcParams] = useState('{}')
  const [rpcMethodError, setRpcMethodError] = useState<string | null>(null)
  const [rpcParamsError, setRpcParamsError] = useState<string | null>(null)
  const [rpcBusy, setRpcBusy] = useState(false)
  const [rpcResult, setRpcResult] = useState<unknown>(null)

  const [receiptOpen, setReceiptOpen] = useState(false)
  const [receiptId, setReceiptId] = useState('')
  const [receiptError, setReceiptError] = useState<string | null>(null)
  const [disconnectTarget, setDisconnectTarget] = useState<SessionRecord | null>(null)
  const seqRef = useRef(0)

  const load = useCallback(
    async (after?: string | null, append = false) => {
      const seq = ++seqRef.current
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const input: Record<string, unknown> = { mode: 'sessions' }
        if (licenseFilter.trim()) input.license = licenseFilter.trim()
        if (after) input.after = after
        const res = await traa.invoke<{ items?: SessionRecord[]; after?: string }>('activity', input)
        if (seq !== seqRef.current) return
        const rows = Array.isArray(res.items) ? res.items : []
        setItems((prev) => (append ? [...prev, ...rows] : rows))
        setCursor(res.after || null)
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
    [licenseFilter]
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
    if (!rpcModal) return
    let bad = false
    if (!rpcMethod.trim()) {
      setRpcMethodError('请填写终端函数名')
      bad = true
    } else {
      setRpcMethodError(null)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(rpcParams)
      setRpcParamsError(null)
    } catch {
      setRpcParamsError('参数必须是合法的 JSON')
      bad = true
    }
    if (bad) return
    setRpcBusy(true)
    try {
      const action = rpcModal.mode === 'call' ? 'client_call' : 'client_send'
      const res = await traa.invoke(action, {
        session_id: rpcModal.session.id,
        method: rpcMethod.trim(),
        params: parsed
      })
      void traa.toast(rpcModal.mode === 'call' ? '已发送调用' : '已发送通知', 'success')
      setRpcModal(null)
      setRpcMethod('')
      setRpcParams('{}')
      if (rpcModal.mode === 'call') setRpcResult(res)
    } catch (err) {
      setRpcParamsError(err instanceof Error ? err.message : '发送失败')
    } finally {
      setRpcBusy(false)
    }
  }

  const queryReceipt = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!receiptId.trim()) {
      setReceiptError('请填写调用 ID')
      return
    }
    setReceiptError(null)
    setRpcBusy(true)
    try {
      const res = await traa.invoke('client_result', { id: receiptId.trim() })
      setReceiptOpen(false)
      setRpcResult(res)
    } catch (err) {
      setReceiptError(err instanceof Error ? err.message : '查询失败')
    } finally {
      setRpcBusy(false)
    }
  }

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="w-56">
            <InputGroupAddon align="inline-start">
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              value={query}
              onChange={(e) => traa.setFilter('q', e.target.value)}
              placeholder="设备、IP 或会话 ID"
            />
          </InputGroup>
          <Input
            value={licenseFilter}
            onChange={(e) => traa.setFilter('license', e.target.value)}
            placeholder="卡密 ID"
            className="w-56 font-mono text-xs"
          />
        </div>

        <div className="flex items-center gap-1.5">
          <Button variant="ghost" size="sm" onClick={() => setReceiptOpen(true)}>
            <FileSearch data-icon="inline-start" />
            查询回执
          </Button>
        </div>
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
        <div className="flex flex-col gap-2 rounded-lg border p-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <Empty className="py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Users />
            </EmptyMedia>
            <EmptyTitle>暂无会话记录</EmptyTitle>
            <EmptyDescription>终端连接授权后将在此展示活跃与历史会话</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : filtered.length === 0 ? (
        <Empty className="py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Search />
            </EmptyMedia>
            <EmptyTitle>无匹配会话</EmptyTitle>
            <EmptyDescription>调整筛选条件后重试</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" size="xs" onClick={() => traa.setFilter('q', '')}>
              清空筛选
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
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
                  <TableHead className="w-12 text-right" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((s) => {
                  const st = SESSION_STATUS_META[s.status] || {
                    label: s.status,
                    variant: 'outline' as const
                  }
                  return (
                    <TableRow key={s.id} onClick={() => setDetail(s)} className="cursor-pointer">
                      <TableCell>
                        <Badge variant={st.variant}>{st.label}</Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs" onClick={(e) => e.stopPropagation()}>
                        {s.license ? (
                          <Button
                            variant="link"
                            size="xs"
                            className="h-auto p-0 font-mono text-foreground"
                            onClick={() => void traa.navigate('licenses', { search: s.license! })}
                          >
                            {maskSecret(s.key)}
                          </Button>
                        ) : (
                          <span className="text-muted-foreground">免费会话</span>
                        )}
                      </TableCell>
                      <TableCell className="max-w-[160px] truncate font-mono text-xs">
                        {s.device || '—'}
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                        {s.ip || '—'}
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
                        {formatUnixTime(s.touched)}
                      </TableCell>
                      <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon-xs" aria-label="更多操作">
                              <MoreHorizontal />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-36">
                            <DropdownMenuGroup>
                              <DropdownMenuItem onSelect={() => setDetail(s)}>
                                查看详情
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onSelect={() => {
                                  setRpcMethodError(null)
                                  setRpcParamsError(null)
                                  setRpcModal({ mode: 'call', session: s })
                                }}
                              >
                                <Send />
                                调用终端
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onSelect={() => {
                                  setRpcMethodError(null)
                                  setRpcParamsError(null)
                                  setRpcModal({ mode: 'send', session: s })
                                }}
                              >
                                <Bell />
                                发送通知
                              </DropdownMenuItem>
                            </DropdownMenuGroup>
                            <DropdownMenuSeparator />
                            <DropdownMenuGroup>
                              <DropdownMenuItem
                                variant="destructive"
                                onSelect={() => setDisconnectTarget(s)}
                              >
                                <PlugZap />
                                断开会话
                              </DropdownMenuItem>
                            </DropdownMenuGroup>
                          </DropdownMenuContent>
                        </DropdownMenu>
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
                onClick={() => void load(cursor, true)}
              >
                {loadingMore && <Spinner data-icon="inline-start" />}
                加载更多
              </Button>
            </div>
          )}
        </div>
      )}

      <Dialog open={Boolean(rpcModal)} onOpenChange={(o) => !o && setRpcModal(null)}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>{rpcModal?.mode === 'call' ? '调用终端' : '发送通知'}</DialogTitle>
          </DialogHeader>
          <form onSubmit={submitRpc} className="flex flex-col gap-4">
            <FieldGroup>
              <Field data-invalid={Boolean(rpcMethodError)}>
                <FieldLabel htmlFor="rpc-method">终端函数</FieldLabel>
                <Input
                  id="rpc-method"
                  autoFocus
                  aria-invalid={Boolean(rpcMethodError)}
                  value={rpcMethod}
                  onChange={(e) => {
                    setRpcMethod(e.target.value)
                    setRpcMethodError(null)
                  }}
                />
                {rpcMethodError && <FieldError>{rpcMethodError}</FieldError>}
              </Field>
              <Field data-invalid={Boolean(rpcParamsError)}>
                <FieldLabel htmlFor="rpc-params">参数 JSON</FieldLabel>
                <Textarea
                  id="rpc-params"
                  rows={5}
                  aria-invalid={Boolean(rpcParamsError)}
                  className="font-mono text-xs"
                  value={rpcParams}
                  onChange={(e) => {
                    setRpcParams(e.target.value)
                    setRpcParamsError(null)
                  }}
                />
                {rpcParamsError && <FieldError>{rpcParamsError}</FieldError>}
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRpcModal(null)}>
                取消
              </Button>
              <Button type="submit" disabled={rpcBusy}>
                {rpcBusy && <Spinner data-icon="inline-start" />}
                发送
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={receiptOpen} onOpenChange={setReceiptOpen}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>查询回执</DialogTitle>
          </DialogHeader>
          <form onSubmit={queryReceipt} className="flex flex-col gap-4">
            <FieldGroup>
              <Field data-invalid={Boolean(receiptError)}>
                <FieldLabel htmlFor="receipt-id">调用 ID</FieldLabel>
                <Input
                  id="receipt-id"
                  autoFocus
                  aria-invalid={Boolean(receiptError)}
                  value={receiptId}
                  onChange={(e) => {
                    setReceiptId(e.target.value)
                    setReceiptError(null)
                  }}
                />
                {receiptError && <FieldError>{receiptError}</FieldError>}
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setReceiptOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={rpcBusy}>
                {rpcBusy && <Spinner data-icon="inline-start" />}
                查询
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={rpcResult !== null} onOpenChange={(o) => !o && setRpcResult(null)}>
        <DialogContent className="sm:max-w-[540px]">
          <DialogHeader>
            <DialogTitle>结果</DialogTitle>
          </DialogHeader>
          <ScrollArea className="max-h-96 rounded-md border bg-muted/40">
            <pre className="p-3 font-mono text-xs">{JSON.stringify(rpcResult, null, 2)}</pre>
          </ScrollArea>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRpcResult(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Sheet open={Boolean(detail)} onOpenChange={(o) => !o && setDetail(null)}>
        <SheetContent className="sm:max-w-[420px]">
          <SheetHeader>
            <SheetTitle>会话详情</SheetTitle>
            {detail && <SheetDescription className="font-mono text-xs">{detail.id}</SheetDescription>}
          </SheetHeader>
          {detail && (
            <ScrollArea className="min-h-0 flex-1">
              <div className="divide-y px-4 pb-6 text-xs">
                {[
                  ['状态', SESSION_STATUS_META[detail.status]?.label || detail.status],
                  ['会话 ID', detail.id],
                  ['卡密 ID', detail.license || '—'],
                  ['设备', detail.device || '—'],
                  ['IP', detail.ip || '—'],
                  ['登录时间', formatUnixTime(detail.started, true)],
                  ['最近活动', formatUnixTime(detail.touched, true)],
                  ['结束时间', formatUnixTime(detail.ended, true)],
                  [
                    '验证间隔 / 有效期',
                    `${detail.verify_interval ?? '—'}s / ${detail.timeout ?? '—'}s`
                  ]
                ].map(([k, v]) => (
                  <div key={k} className="flex items-start justify-between gap-4 py-2.5">
                    <span className="shrink-0 text-muted-foreground">{k}</span>
                    <span className="break-all text-right font-mono tabular-nums">{v}</span>
                  </div>
                ))}
              </div>
            </ScrollArea>
          )}
        </SheetContent>
      </Sheet>

      <AlertDialog
        open={Boolean(disconnectTarget)}
        onOpenChange={(o) => !o && setDisconnectTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>断开会话</AlertDialogTitle>
            <AlertDialogDescription>断开会话 {disconnectTarget?.id}？</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={async () => {
                if (!disconnectTarget) return
                try {
                  await traa.invoke('disconnect', { id: disconnectTarget.id })
                  void traa.toast('已断开会话', 'success')
                  setDisconnectTarget(null)
                  await load(null, false)
                } catch (err) {
                  void traa.toast(err instanceof Error ? err.message : '断开失败', 'error')
                }
              }}
            >
              断开
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
