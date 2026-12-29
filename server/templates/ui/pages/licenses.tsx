// @title 卡密管理
// @icon key-round
// @order 20
// @perm licenses

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Ban,
  Check,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileUp,
  KeyRound,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Search,
  Snowflake,
  Sun,
  Trash2,
  Unlink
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
  Checkbox,
  cn,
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
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useTraa
} from '@traa/ui'
import {
  buildCsv,
  formatUnixDate,
  formatUnixTime,
  LICENSE_STATUS_META,
  maskSecret,
  type LicenseRecord
} from '../lib/format'
import { LicenseDetailDrawer } from '../components/LicenseDetailDrawer'
import {
  EditLicenseModal,
  ImportLicenseModal,
  IssueLicenseModal,
  IssuedResultModal
} from '../components/LicenseDialogs'

export default function LicensesPage() {
  const traa = useTraa()
  const search = traa.filters.search || ''
  const statusFilter = traa.filters.status || ''

  const [items, setItems] = useState<LicenseRecord[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set())
  const [detailCard, setDetailCard] = useState<LicenseRecord | null>(null)
  const [issueOpen, setIssueOpen] = useState(false)
  const [issuedResult, setIssuedResult] = useState<LicenseRecord[] | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [editCard, setEditCard] = useState<LicenseRecord | null>(null)

  const [confirmBatch, setConfirmBatch] = useState<{
    action: string
    label: string
    ids: string[]
    danger?: boolean
    description: string
  } | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const seqRef = useRef(0)

  const load = useCallback(
    async (nextCursor?: string | null, append = false) => {
      const seq = ++seqRef.current
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const baseInput: Record<string, unknown> = {}
        if (search.trim()) baseInput.search = search.trim()
        if (statusFilter) baseInput.status = statusFilter
        let rows: LicenseRecord[] = []
        let cursorAfter: string | null = nextCursor || null
        let hops = 0
        while (true) {
          const req: Record<string, unknown> = { ...baseInput }
          if (cursorAfter) req.after = cursorAfter
          const res = await traa.invoke<{ items?: LicenseRecord[]; after?: string }>('licenses', req)
          if (seq !== seqRef.current) return
          rows = Array.isArray(res.items) ? res.items : []
          cursorAfter = res.after || null
          if (append || rows.length > 0 || !cursorAfter || hops >= 8) break
          hops++
        }
        setItems((prev) => (append ? [...prev, ...rows] : rows))
        setCursor(cursorAfter)
        if (!append) setSelectedIds(new Set())
      } catch (err) {
        if (seq !== seqRef.current) return
        setError(err instanceof Error ? err.message : '加载卡密失败')
      } finally {
        if (seq === seqRef.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [search, statusFilter]
  )

  useEffect(() => {
    const timer = window.setTimeout(() => void load(null, false), 160)
    return () => window.clearTimeout(timer)
  }, [load])

  const allSelected = items.length > 0 && items.every((c) => selectedIds.has(c.id))
  const selectedArray = useMemo(() => Array.from(selectedIds), [selectedIds])
  const hasFilters = Boolean(search.trim() || statusFilter)

  const runChunkedBatch = async (action: string, ids: string[], successMsg: string) => {
    setBatchBusy(true)
    let changed = 0
    let doneChunks = 0
    try {
      for (let i = 0; i < ids.length; i += 20) {
        const chunk = ids.slice(i, i + 20)
        const res = await traa.invoke<{ changed?: number }>(action, { ids: chunk })
        changed += res.changed ?? chunk.length
        doneChunks++
      }
      void traa.toast(`${successMsg}（${changed} 张）`, 'success')
      setConfirmBatch(null)
      setSelectedIds(new Set())
      await load(null, false)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '操作失败'
      if (doneChunks > 0) {
        void traa.toast(
          `已提交 ${doneChunks} 批共 ${changed} 张，第 ${doneChunks + 1} 批失败：${msg}`,
          'error'
        )
        setConfirmBatch(null)
        setSelectedIds(new Set())
        await load(null, false)
      } else {
        void traa.toast(msg, 'error')
      }
    } finally {
      setBatchBusy(false)
    }
  }

  const exportCsv = async () => {
    if (items.length === 0) return
    const csv = buildCsv(
      ['卡密', '状态', '激活时间', '到期时间', '已用设备', '在线会话', '备注', 'ID'],
      items.map((c) => [
        c.key,
        LICENSE_STATUS_META[c.status]?.label || c.status,
        formatUnixTime(c.activated),
        formatUnixTime(c.expires),
        c.bound ?? 0,
        c.sessions ?? 0,
        c.note || '',
        c.id
      ])
    )
    const saved = await traa.saveFile(`${traa.software?.name || 'software'}-licenses.csv`, csv)
    if (!saved.canceled && !saved.error) void traa.toast('已导出 CSV', 'success')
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
              value={search}
              onChange={(e) => traa.setFilter('search', e.target.value)}
              placeholder="搜索卡密、ID 或备注"
            />
          </InputGroup>
          <Select
            value={statusFilter || 'all'}
            onValueChange={(v) => traa.setFilter('status', v === 'all' ? '' : v)}
          >
            <SelectTrigger className="w-36" aria-label="卡密状态">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectGroup>
                <SelectItem value="all">全部状态</SelectItem>
                <SelectItem value="unused">未使用</SelectItem>
                <SelectItem value="active">使用中</SelectItem>
                <SelectItem value="expired">已过期</SelectItem>
                <SelectItem value="frozen">已冻结</SelectItem>
                <SelectItem value="banned">已封禁</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void exportCsv()}
            disabled={items.length === 0}
          >
            <Download data-icon="inline-start" />
            导出
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setImportOpen(true)}>
            <FileUp data-icon="inline-start" />
            导入
          </Button>
          <Button size="sm" onClick={() => setIssueOpen(true)}>
            <Plus data-icon="inline-start" />
            生成卡密
          </Button>
        </div>
      </div>

      {selectedArray.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-1.5">
          <span className="text-xs font-medium tabular-nums">已选 {selectedArray.length} 张</span>
          <div className="flex flex-wrap items-center gap-1">
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                setConfirmBatch({
                  action: 'freeze',
                  label: '冻结',
                  ids: selectedArray,
                  description: `冻结选中的 ${selectedArray.length} 张卡密？`
                })
              }
            >
              <Snowflake data-icon="inline-start" />
              冻结
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void runChunkedBatch('thaw', selectedArray, '已解冻')}
            >
              <Sun data-icon="inline-start" />
              解冻
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                setConfirmBatch({
                  action: 'ban',
                  label: '封禁',
                  ids: selectedArray,
                  danger: true,
                  description: `封禁选中的 ${selectedArray.length} 张卡密并断开会话？`
                })
              }
            >
              <Ban data-icon="inline-start" />
              封禁
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void runChunkedBatch('unban', selectedArray, '已解封')}
            >
              <Check data-icon="inline-start" />
              解封
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                setConfirmBatch({
                  action: 'unbind',
                  label: '解绑',
                  ids: selectedArray,
                  description: `解除选中 ${selectedArray.length} 张卡密的全部设备并断开会话？`
                })
              }
            >
              <Unlink data-icon="inline-start" />
              解绑
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                setConfirmBatch({
                  action: 'reset_first',
                  label: '重置首次绑定',
                  ids: selectedArray,
                  description: `重置选中 ${selectedArray.length} 张卡密的首次绑定记录？`
                })
              }
            >
              <RotateCcw data-icon="inline-start" />
              重置首次绑定
            </Button>
            <Button
              size="xs"
              variant="destructive"
              onClick={() =>
                setConfirmBatch({
                  action: 'revoke',
                  label: '删除',
                  ids: selectedArray,
                  danger: true,
                  description: `删除选中的 ${selectedArray.length} 张卡密？此操作无法撤销。`
                })
              }
            >
              <Trash2 data-icon="inline-start" />
              删除
            </Button>
          </div>
        </div>
      )}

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
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <Empty className="py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <KeyRound />
            </EmptyMedia>
            <EmptyTitle>{hasFilters ? '无匹配卡密' : '还没有卡密'}</EmptyTitle>
            <EmptyDescription>
              {hasFilters ? '尝试调整搜索关键词或状态筛选' : '生成第一批授权卡密后即可分发使用'}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            {hasFilters ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  traa.setFilter('search', '')
                  traa.setFilter('status', '')
                }}
              >
                清空筛选
              </Button>
            ) : (
              <Button size="sm" onClick={() => setIssueOpen(true)}>
                <Plus data-icon="inline-start" />
                生成卡密
              </Button>
            )}
          </EmptyContent>
        </Empty>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="overflow-hidden rounded-lg border">
            <Table>
              <TableHeader className="bg-muted/30">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label="全选"
                      checked={allSelected}
                      onCheckedChange={() =>
                        setSelectedIds(allSelected ? new Set() : new Set(items.map((c) => c.id)))
                      }
                    />
                  </TableHead>
                  <TableHead>卡密</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>激活 / 到期</TableHead>
                  <TableHead>设备 / 会话</TableHead>
                  <TableHead>备注</TableHead>
                  <TableHead className="w-12 text-right" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((card) => {
                  const st = LICENSE_STATUS_META[card.status] || {
                    label: card.status,
                    variant: 'outline' as const
                  }
                  const revealed = revealedIds.has(card.id)
                  return (
                    <TableRow
                      key={card.id}
                      onClick={() => setDetailCard(card)}
                      className="cursor-pointer"
                    >
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          aria-label={`选择 ${card.id}`}
                          checked={selectedIds.has(card.id)}
                          onCheckedChange={() =>
                            setSelectedIds((prev) => {
                              const next = new Set(prev)
                              if (next.has(card.id)) next.delete(card.id)
                              else next.add(card.id)
                              return next
                            })
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <span className="font-mono text-xs font-medium text-foreground">
                            {revealed ? card.key : maskSecret(card.key)}
                          </span>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={revealed ? '隐藏卡密' : '显示卡密'}
                            onClick={(e) => {
                              e.stopPropagation()
                              setRevealedIds((prev) => {
                                const next = new Set(prev)
                                if (next.has(card.id)) next.delete(card.id)
                                else next.add(card.id)
                                return next
                              })
                            }}
                          >
                            {revealed ? <EyeOff /> : <Eye />}
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label="复制卡密"
                            onClick={async (e) => {
                              e.stopPropagation()
                              if (await traa.copy(card.key)) void traa.toast('已复制', 'success')
                            }}
                          >
                            <Copy />
                          </Button>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={st.variant}>{st.label}</Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums">
                        <div>{card.activated ? formatUnixDate(card.activated) : '未激活'}</div>
                        <div className="text-muted-foreground">
                          {card.expires
                            ? formatUnixTime(card.expires)
                            : card.hours
                              ? `${card.hours}h`
                              : '永久'}
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
                        <span>
                          {card.bound ?? 0}/{card.max_devices ?? 1} 设备 ·{' '}
                        </span>
                        <span className={cn(Boolean(card.sessions) && 'font-medium text-foreground')}>
                          {card.sessions ?? 0}/{card.session_limit ?? 1}
                        </span>
                      </TableCell>
                      <TableCell className="max-w-[160px] truncate text-xs text-muted-foreground">
                        {card.note || '—'}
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
                              <DropdownMenuItem onSelect={() => setDetailCard(card)}>
                                查看详情
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => setEditCard(card)}>
                                <Edit3 />
                                编辑
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onSelect={async () => {
                                  if (await traa.copy(card.key)) {
                                    void traa.toast('已复制', 'success')
                                  }
                                }}
                              >
                                <Copy />
                                复制卡密
                              </DropdownMenuItem>
                            </DropdownMenuGroup>
                            <DropdownMenuSeparator />
                            <DropdownMenuGroup>
                              {card.status === 'frozen' ? (
                                <DropdownMenuItem
                                  onSelect={() =>
                                    void runChunkedBatch('thaw', [card.id], '已解冻')
                                  }
                                >
                                  <Sun />
                                  解冻
                                </DropdownMenuItem>
                              ) : (
                                <DropdownMenuItem
                                  onSelect={() =>
                                    setConfirmBatch({
                                      action: 'freeze',
                                      label: '冻结',
                                      ids: [card.id],
                                      description: '冻结这张卡密？'
                                    })
                                  }
                                >
                                  <Snowflake />
                                  冻结
                                </DropdownMenuItem>
                              )}
                              {card.status === 'banned' ? (
                                <DropdownMenuItem
                                  onSelect={() =>
                                    void runChunkedBatch('unban', [card.id], '已解封')
                                  }
                                >
                                  <Check />
                                  解封
                                </DropdownMenuItem>
                              ) : (
                                <DropdownMenuItem
                                  variant="destructive"
                                  onSelect={() =>
                                    setConfirmBatch({
                                      action: 'ban',
                                      label: '封禁',
                                      ids: [card.id],
                                      danger: true,
                                      description: '封禁这张卡密并断开会话？'
                                    })
                                  }
                                >
                                  <Ban />
                                  封禁
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuItem
                                variant="destructive"
                                onSelect={() =>
                                  setConfirmBatch({
                                    action: 'revoke',
                                    label: '删除',
                                    ids: [card.id],
                                    danger: true,
                                    description: '删除这张卡密？此操作无法撤销。'
                                  })
                                }
                              >
                                <Trash2 />
                                删除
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

      <LicenseDetailDrawer
        card={detailCard}
        onClose={() => setDetailCard(null)}
        onEdit={(card) => setEditCard(card)}
        onQuickAction={(action, card) => {
          if (action === 'thaw' || action === 'unban') {
            void runChunkedBatch(action, [card.id], action === 'thaw' ? '已解冻' : '已解封')
          } else {
            setConfirmBatch({
              action,
              label: action === 'freeze' ? '冻结' : '封禁',
              ids: [card.id],
              danger: action === 'ban',
              description: action === 'freeze' ? '冻结这张卡密？' : '封禁这张卡密并断开会话？'
            })
          }
        }}
      />

      <IssueLicenseModal
        open={issueOpen}
        onClose={() => setIssueOpen(false)}
        onIssued={(cards) => {
          setIssuedResult(cards)
          void load(null, false)
        }}
      />

      <IssuedResultModal cards={issuedResult} onClose={() => setIssuedResult(null)} />

      <ImportLicenseModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={() => void load(null, false)}
      />

      <EditLicenseModal
        card={editCard}
        onClose={() => setEditCard(null)}
        onSaved={() => void load(null, false)}
      />

      <AlertDialog
        open={Boolean(confirmBatch)}
        onOpenChange={(open) => !open && setConfirmBatch(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmBatch?.label || '确认操作'}</AlertDialogTitle>
            <AlertDialogDescription>{confirmBatch?.description || ''}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant={confirmBatch?.danger ? 'destructive' : 'default'}
              disabled={batchBusy}
              onClick={() =>
                confirmBatch &&
                void runChunkedBatch(
                  confirmBatch.action,
                  confirmBatch.ids,
                  `${confirmBatch.label}已完成`
                )
              }
            >
              {batchBusy && <Spinner data-icon="inline-start" />}
              {confirmBatch?.label || '确认'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
