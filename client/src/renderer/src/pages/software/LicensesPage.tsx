import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Ban,
  Check,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileUp,
  KeyRound,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Snowflake,
  Sun,
  Trash2,
  Unlink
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
  Select,
  Spinner,
  Textarea,
  Toggle,
  type BadgeTone
} from '@/components/ui/Primitives'
import { ConfirmDialog, Drawer, Modal } from '@/components/ui/Overlay'
import { ApiError, hostOpenFile, hostSaveFile, invokeSoftwareAction } from '@/lib/api'
import { buildCsv, copyText, formatUnixDate, formatUnixTime, maskSecret } from '@/lib/format'
import { splitImportContent } from '@/lib/importBatch'
import { useAppStore } from '@/store/useAppStore'
import type { LicenseRecord, SoftwareSummary } from '@shared/types'

const STATUS_META: Record<LicenseRecord['status'], { label: string; tone: BadgeTone }> = {
  unused: { label: '未使用', tone: 'default' },
  active: { label: '使用中', tone: 'success' },
  expired: { label: '已过期', tone: 'warning' },
  frozen: { label: '已冻结', tone: 'info' },
  banned: { label: '已封禁', tone: 'danger' }
}

function optionalNumber(raw: string): number | undefined {
  const t = raw.trim()
  if (!t) return undefined
  const n = Number(t)
  return Number.isFinite(n) ? n : undefined
}

export function LicensesPage({ app }: { app: SoftwareSummary }) {
  const { getCallOptions, pageFilters, setPageFilter, setSoftwarePage } = useAppStore()
  const initialSearch = pageFilters.licenses?.search || ''

  const [search, setSearch] = useState(initialSearch)
  const [statusFilter, setStatusFilter] = useState('')
  const [items, setItems] = useState<LicenseRecord[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set())
  const [detailCard, setDetailCard] = useState<LicenseRecord | null>(null)

  // 生成卡密状态
  const [issueOpen, setIssueOpen] = useState(false)
  const [issueForm, setIssueForm] = useState({
    count: '1',
    key: '',
    hours: '',
    length: '16',
    prefix: '',
    charset: 'alnum',
    max_devices: '',
    max_sessions: '',
    unbinds: '',
    note: ''
  })
  const [issuing, setIssuing] = useState(false)
  const [issuedResult, setIssuedResult] = useState<LicenseRecord[] | null>(null)

  // 导入卡密状态
  const [importOpen, setImportOpen] = useState(false)
  const [importForm, setImportForm] = useState({
    fileName: '',
    text: '',
    hours: '',
    max_devices: '',
    max_sessions: '',
    unbinds: '',
    note: '',
    include_expired: false,
    infer: false
  })
  const [importPreview, setImportPreview] = useState<{
    batches: string[]
    plans: string[]
    count: number
    skipped: number
  } | null>(null)
  const [importing, setImporting] = useState(false)

  // 编辑单卡状态
  const [editCard, setEditCard] = useState<LicenseRecord | null>(null)
  const [editForm, setEditForm] = useState({
    adjust: 'keep',
    amount: '',
    max_devices: '',
    max_sessions: '',
    unbinds: '',
    note: ''
  })
  const [savingEdit, setSavingEdit] = useState(false)

  // 批量确认
  const [confirmBatch, setConfirmBatch] = useState<{
    action: string
    label: string
    ids: string[]
    danger?: boolean
    description: string
  } | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)

  useEffect(() => {
    if (pageFilters.licenses?.search !== undefined && pageFilters.licenses.search !== search) {
      setSearch(pageFilters.licenses.search)
    }
  }, [pageFilters.licenses?.search])

  const load = useCallback(
    async (nextCursor?: string | null, append = false) => {
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const input: Record<string, unknown> = {}
        if (search.trim()) input.search = search.trim()
        if (statusFilter) input.status = statusFilter
        if (nextCursor) input.after = nextCursor
        const res = await invokeSoftwareAction<{ items?: LicenseRecord[]; after?: string }>(
          getCallOptions(),
          app,
          'licenses',
          input
        )
        const nextRows = Array.isArray(res.items) ? res.items : []
        setItems((prev) => (append ? [...prev, ...nextRows] : nextRows))
        setCursor(res.after || null)
        if (!append) setSelectedIds(new Set())
      } catch (err) {
        setError(err instanceof ApiError ? err.message : '加载卡密列表失败')
      } finally {
        setLoading(false)
        setLoadingMore(false)
      }
    },
    [getCallOptions, app, search, statusFilter]
  )

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load(null, false)
    }, 180)
    return () => window.clearTimeout(timer)
  }, [load])

  const allSelected = items.length > 0 && items.every((c) => selectedIds.has(c.id))
  const toggleSelectAll = () => {
    if (allSelected) setSelectedIds(new Set())
    else setSelectedIds(new Set(items.map((c) => c.id)))
  }
  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const runChunkedBatch = async (action: string, ids: string[], successMsg: string) => {
    setBatchBusy(true)
    try {
      let changed = 0
      for (let i = 0; i < ids.length; i += 20) {
        const chunk = ids.slice(i, i + 20)
        const res = await invokeSoftwareAction<{ changed?: number }>(getCallOptions(), app, action, {
          ids: chunk
        })
        changed += res.changed ?? chunk.length
      }
      toast.success(`${successMsg}（共处理 ${changed} 张）`)
      setConfirmBatch(null)
      setSelectedIds(new Set())
      await load(null, false)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '批量操作失败')
    } finally {
      setBatchBusy(false)
    }
  }

  const handleIssue = async (e: React.FormEvent) => {
    e.preventDefault()
    const count = optionalNumber(issueForm.count)
    if (!count || count < 1) {
      toast.error('请填写有效的发卡数量')
      return
    }
    setIssuing(true)
    try {
      const input: Record<string, unknown> = {
        count,
        charset: issueForm.charset
      }
      if (issueForm.key.trim()) input.key = issueForm.key.trim()
      const hours = optionalNumber(issueForm.hours)
      if (hours !== undefined) input.hours = hours
      const length = optionalNumber(issueForm.length)
      if (length !== undefined) input.length = length
      if (issueForm.prefix.trim()) input.prefix = issueForm.prefix.trim()
      const maxDevices = optionalNumber(issueForm.max_devices)
      if (maxDevices !== undefined) input.max_devices = maxDevices
      const maxSessions = optionalNumber(issueForm.max_sessions)
      if (maxSessions !== undefined) input.max_sessions = maxSessions
      const unbinds = optionalNumber(issueForm.unbinds)
      if (unbinds !== undefined) input.unbinds = unbinds
      if (issueForm.note.trim()) input.note = issueForm.note.trim()

      const res = await invokeSoftwareAction<{ items?: LicenseRecord[] }>(
        getCallOptions(),
        app,
        'issue_many',
        input
      )
      const generated = Array.isArray(res.items) ? res.items : []
      setIssuedResult(generated)
      setIssueOpen(false)
      toast.success(`成功生成 ${generated.length} 张卡密`)
      await load(null, false)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '生成卡密失败')
    } finally {
      setIssuing(false)
    }
  }

  const handleImportPreflight = async () => {
    let batches: string[]
    try {
      batches = splitImportContent(importForm.text)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导入内容无效')
      return
    }
    setImporting(true)
    try {
      let totalCount = 0
      let totalSkipped = 0
      const plans: string[] = []
      for (const batchText of batches) {
        const input = buildImportInput(batchText)
        const res = await invokeSoftwareAction<{
          count?: number
          skipped?: number
          plan?: string
        }>(getCallOptions(), app, 'import_text_preview', input)
        totalCount += res.count ?? 0
        totalSkipped += res.skipped ?? 0
        if (res.plan) plans.push(res.plan)
      }
      setImportPreview({ batches, plans, count: totalCount, skipped: totalSkipped })
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '预估导入失败')
    } finally {
      setImporting(false)
    }
  }

  const buildImportInput = (batchText: string, plan?: string): Record<string, unknown> => {
    const input: Record<string, unknown> = {
      text: batchText,
      include_expired: importForm.include_expired,
      infer: importForm.infer
    }
    const hours = optionalNumber(importForm.hours)
    if (hours !== undefined) input.hours = hours
    const maxDevices = optionalNumber(importForm.max_devices)
    if (maxDevices !== undefined) input.max_devices = maxDevices
    const maxSessions = optionalNumber(importForm.max_sessions)
    if (maxSessions !== undefined) input.max_sessions = maxSessions
    const unbinds = optionalNumber(importForm.unbinds)
    if (unbinds !== undefined) input.unbinds = unbinds
    if (importForm.note.trim()) input.note = importForm.note.trim()
    if (plan) input.plan = plan
    return input
  }

  const handleImportConfirm = async () => {
    if (!importPreview) return
    setImporting(true)
    try {
      for (let i = 0; i < importPreview.batches.length; i++) {
        const input = buildImportInput(importPreview.batches[i], importPreview.plans[i])
        await invokeSoftwareAction(getCallOptions(), app, 'import_text', input)
      }
      toast.success(`导入完成（共导入 ${importPreview.count} 张）`)
      setImportPreview(null)
      setImportOpen(false)
      setImportForm((f) => ({ ...f, fileName: '', text: '' }))
      await load(null, false)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '导入执行失败')
      setImportPreview(null)
    } finally {
      setImporting(false)
    }
  }

  const openEditModal = (card: LicenseRecord) => {
    setEditCard(card)
    setEditForm({
      adjust: 'keep',
      amount: '',
      max_devices: card.max_devices !== undefined ? String(card.max_devices) : '',
      max_sessions: card.session_limit !== undefined ? String(card.session_limit) : '',
      unbinds: card.unbinds !== undefined ? String(card.unbinds) : '',
      note: card.note || ''
    })
  }

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editCard) return
    setSavingEdit(true)
    try {
      const input: Record<string, unknown> = {
        ids: [editCard.id],
        adjust: editForm.adjust
      }
      const amount = optionalNumber(editForm.amount)
      if (amount !== undefined && editForm.adjust !== 'keep') input.amount = amount
      const maxDevices = optionalNumber(editForm.max_devices)
      if (maxDevices !== undefined) input.max_devices = maxDevices
      const maxSessions = optionalNumber(editForm.max_sessions)
      if (maxSessions !== undefined) input.max_sessions = maxSessions
      const unbinds = optionalNumber(editForm.unbinds)
      if (unbinds !== undefined) input.unbinds = unbinds
      input.note = editForm.note
      await invokeSoftwareAction(getCallOptions(), app, 'edit_license', input)
      toast.success('卡密已更新')
      setEditCard(null)
      await load(null, false)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '保存卡密失败')
    } finally {
      setSavingEdit(false)
    }
  }

  const exportCsv = async () => {
    if (items.length === 0) return
    const csv = buildCsv(
      ['卡密', '状态', '激活时间', '到期时间', '已用设备', '在线会话', '备注', 'ID'],
      items.map((c) => [
        c.key,
        STATUS_META[c.status]?.label || c.status,
        formatUnixTime(c.activated),
        formatUnixTime(c.expires),
        c.bound ?? 0,
        c.sessions ?? 0,
        c.note || '',
        c.id
      ])
    )
    const saved = await hostSaveFile({ defaultName: `${app.name}-licenses.csv`, content: csv })
    if (!saved.canceled && !saved.error) toast.success('已导出卡密 CSV')
  }

  const selectedArray = useMemo(() => Array.from(selectedIds), [selectedIds])

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader
        title="卡密管理"
        description="生成、批量导入、筛选、续期、冻结或封禁卡密"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => void exportCsv()} disabled={items.length === 0}>
              <Download className="h-3.5 w-3.5" />
              导出本页
            </Button>
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
              <FileUp className="h-3.5 w-3.5" />
              导入卡密
            </Button>
            <Button variant="primary" size="sm" onClick={() => setIssueOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              生成卡密
            </Button>
          </>
        }
      />

      {/* 筛选工具栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]">
          <div className="relative max-w-xs flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setPageFilter('licenses', 'search', e.target.value)
              }}
              placeholder="搜索卡密、ID 或备注…"
              className="pl-8.5"
            />
          </div>
          <Select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="状态筛选"
          >
            <option value="">全部状态</option>
            <option value="unused">未使用</option>
            <option value="active">使用中</option>
            <option value="expired">已过期</option>
            <option value="frozen">已冻结</option>
            <option value="banned">已封禁</option>
          </Select>
        </div>
        <Button variant="outline" size="sm" loading={loading} onClick={() => void load(null, false)}>
          <RefreshCw className="h-3.5 w-3.5" />
          刷新
        </Button>
      </div>

      {/* 选中项批量操作悬浮条 */}
      {selectedArray.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand/35 bg-brand-soft/60 px-4 py-2.5">
          <span className="text-xs font-medium text-fg">
            已选中 <strong>{selectedArray.length}</strong> 张卡密
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                setConfirmBatch({
                  action: 'freeze',
                  label: '冻结',
                  ids: selectedArray,
                  description: `确认冻结选中的 ${selectedArray.length} 张卡密？`
                })
              }
            >
              <Snowflake className="h-3 w-3" />
              冻结
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void runChunkedBatch('thaw', selectedArray, '所选卡密已解冻')}
            >
              <Sun className="h-3 w-3" />
              解冻
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                setConfirmBatch({
                  action: 'ban',
                  label: '封禁',
                  ids: selectedArray,
                  danger: true,
                  description: `封禁选中的 ${selectedArray.length} 张卡密并断开在线会话？`
                })
              }
            >
              <Ban className="h-3 w-3" />
              封禁
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void runChunkedBatch('unban', selectedArray, '所选卡密已解封')}
            >
              <Check className="h-3 w-3" />
              解封
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                setConfirmBatch({
                  action: 'unbind',
                  label: '解绑',
                  ids: selectedArray,
                  description: `解除选中 ${selectedArray.length} 张卡密的全部绑定设备并结束会话？`
                })
              }
            >
              <Unlink className="h-3 w-3" />
              解绑
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                setConfirmBatch({
                  action: 'reset_first',
                  label: '重置首次绑定',
                  ids: selectedArray,
                  description: `重置选中 ${selectedArray.length} 张卡密的首次绑定记录？`
                })
              }
            >
              <RotateCcw className="h-3 w-3" />
              重置首次绑定
            </Button>
            <Button
              size="xs"
              variant="danger"
              onClick={() =>
                setConfirmBatch({
                  action: 'revoke',
                  label: '删除卡密',
                  ids: selectedArray,
                  danger: true,
                  description: `永久删除选中的 ${selectedArray.length} 张卡密？此操作无法撤销。`
                })
              }
            >
              <Trash2 className="h-3 w-3" />
              删除
            </Button>
          </div>
        </div>
      )}

      {error && (
        <Card className="p-4 text-xs text-danger border-danger/30 bg-danger/5">{error}</Card>
      )}

      {/* 卡密列表 */}
      {loading && items.length === 0 ? (
        <Spinner label="加载卡密列表…" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<KeyRound className="h-5 w-5" />}
          title="暂无卡密记录"
          description="点击右上角「生成卡密」或「导入卡密」开始发卡。"
          action={
            <Button variant="primary" onClick={() => setIssueOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              生成卡密
            </Button>
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-border bg-sidebar/60 text-[11px] font-medium text-muted">
                <tr>
                  <th className="w-10 px-3.5 py-2.5">
                    <input
                      type="checkbox"
                      aria-label="全选"
                      checked={allSelected}
                      onChange={toggleSelectAll}
                      className="h-3.5 w-3.5 rounded accent-brand cursor-pointer"
                    />
                  </th>
                  <th className="px-3 py-2.5">卡密</th>
                  <th className="px-3 py-2.5">状态</th>
                  <th className="px-3 py-2.5">激活 / 到期</th>
                  <th className="px-3 py-2.5">设备 / 会话</th>
                  <th className="px-3 py-2.5">备注</th>
                  <th className="px-3.5 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((card) => {
                  const st = STATUS_META[card.status] || { label: card.status, tone: 'default' as BadgeTone }
                  const revealed = revealedIds.has(card.id)
                  return (
                    <tr
                      key={card.id}
                      className="group hover:bg-surface-hover/55 transition-colors"
                    >
                      <td className="px-3.5 py-2.5">
                        <input
                          type="checkbox"
                          aria-label={`选择卡密 ${card.id}`}
                          checked={selectedIds.has(card.id)}
                          onChange={() => toggleSelectOne(card.id)}
                          className="h-3.5 w-3.5 rounded accent-brand cursor-pointer"
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDetailCard(card)}
                            className="font-mono text-xs font-medium text-fg hover:text-brand cursor-pointer"
                          >
                            {revealed ? card.key : maskSecret(card.key)}
                          </button>
                          <button
                            type="button"
                            title={revealed ? '隐藏卡密' : '显示完整卡密'}
                            aria-label={revealed ? '隐藏卡密' : '显示完整卡密'}
                            onClick={() =>
                              setRevealedIds((prev) => {
                                const next = new Set(prev)
                                if (next.has(card.id)) next.delete(card.id)
                                else next.add(card.id)
                                return next
                              })
                            }
                            className="rounded p-0.5 text-muted hover:bg-surface-hover hover:text-fg cursor-pointer"
                          >
                            {revealed ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                          </button>
                          <button
                            type="button"
                            title="复制卡密"
                            aria-label="复制卡密"
                            onClick={async () => {
                              if (await copyText(card.key)) toast.success('已复制卡密')
                            }}
                            className="rounded p-0.5 text-muted hover:bg-surface-hover hover:text-fg cursor-pointer"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge tone={st.tone} dot>
                          {st.label}
                        </Badge>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-xs text-fg-secondary whitespace-nowrap">
                        <div>{card.activated ? formatUnixDate(card.activated) : '未激活'}</div>
                        <div className="text-[11px] text-muted">
                          {card.expires ? formatUnixTime(card.expires) : card.hours ? `${card.hours}h` : '永久'}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-xs text-fg-secondary whitespace-nowrap">
                        <span>
                          {card.bound ?? 0}/{card.max_devices ?? 1} 设备
                        </span>
                        <span className="mx-1.5 text-border-strong">·</span>
                        <span className={card.sessions ? 'text-success font-medium' : ''}>
                          {card.sessions ?? 0}/{card.session_limit ?? 1} 在线
                        </span>
                      </td>
                      <td className="px-3 py-2.5 max-w-[180px] truncate text-xs text-muted">
                        {card.note || '—'}
                      </td>
                      <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <Button size="xs" variant="ghost" onClick={() => openEditModal(card)}>
                            <Edit3 className="h-3 w-3" />
                            编辑
                          </Button>
                          <Button size="xs" variant="ghost" onClick={() => setDetailCard(card)}>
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
              <Button
                variant="outline"
                size="sm"
                loading={loadingMore}
                onClick={() => void load(cursor, true)}
              >
                加载更多
              </Button>
            </div>
          )}
        </Card>
      )}

      {/* 卡密详情抽屉 */}
      <Drawer
        open={Boolean(detailCard)}
        onClose={() => setDetailCard(null)}
        title="卡密详情"
        subtitle={detailCard?.id}
      >
        {detailCard && (
          <div className="space-y-5 text-xs">
            <div className="rounded-xl border border-border bg-sidebar/50 p-3.5">
              <div className="text-[11px] text-muted">完整卡密</div>
              <div className="mt-1 flex items-center justify-between gap-2">
                <code className="break-all font-mono text-[13px] font-semibold text-fg">
                  {detailCard.key}
                </code>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={async () => {
                    if (await copyText(detailCard.key)) toast.success('已复制卡密')
                  }}
                >
                  <Copy className="h-3 w-3" />
                  复制
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              {[
                ['状态', STATUS_META[detailCard.status]?.label || detailCard.status],
                ['创建时间', formatUnixTime(detailCard.created)],
                ['激活时间', formatUnixTime(detailCard.activated)],
                ['到期时间', detailCard.expires ? formatUnixTime(detailCard.expires) : '永久 / 首次登录起计'],
                ['绑定设备', `${detailCard.bound ?? 0} / ${detailCard.max_devices ?? 1}`],
                ['在线会话', `${detailCard.sessions ?? 0} / ${detailCard.session_limit ?? 1}`],
                ['剩余自助解绑', String(detailCard.unbinds ?? 0)],
                ['备注', detailCard.note || '—']
              ].map(([k, v]) => (
                <div key={k} className="rounded-lg border border-border p-2.5">
                  <div className="text-[11px] text-muted">{k}</div>
                  <div className="mt-0.5 font-medium text-fg break-all">{v}</div>
                </div>
              ))}
            </div>

            {detailCard.unbind_effect && (
              <div className="rounded-lg border border-border bg-sidebar/40 p-3 text-fg-secondary">
                <div className="text-[11px] text-muted">解绑后影响</div>
                <div className="mt-1">{detailCard.unbind_effect}</div>
              </div>
            )}

            <div className="space-y-2 border-t border-border pt-4">
              <div className="text-[11px] font-medium text-muted">关联查看</div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const id = detailCard.id
                    setDetailCard(null)
                    setSoftwarePage('sessions', { license: id })
                  }}
                >
                  查看会话
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const id = detailCard.id
                    setDetailCard(null)
                    setSoftwarePage('devices', { license: id })
                  }}
                >
                  查看设备
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const id = detailCard.id
                    setDetailCard(null)
                    setSoftwarePage('audit', { license: id })
                  }}
                >
                  查看操作记录
                </Button>
              </div>
            </div>

            <div className="space-y-2 border-t border-border pt-4">
              <div className="text-[11px] font-medium text-muted">快捷操作</div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const c = detailCard
                    setDetailCard(null)
                    openEditModal(c)
                  }}
                >
                  编辑时长 / 限额
                </Button>
                {detailCard.status === 'frozen' ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const id = detailCard.id
                      setDetailCard(null)
                      void runChunkedBatch('thaw', [id], '卡密已解冻')
                    }}
                  >
                    解冻
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const id = detailCard.id
                      setDetailCard(null)
                      setConfirmBatch({
                        action: 'freeze',
                        label: '冻结',
                        ids: [id],
                        description: '确认冻结这张卡密？'
                      })
                    }}
                  >
                    冻结
                  </Button>
                )}
                {detailCard.status === 'banned' ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const id = detailCard.id
                      setDetailCard(null)
                      void runChunkedBatch('unban', [id], '卡密已解封')
                    }}
                  >
                    解封
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    variant="danger"
                    onClick={() => {
                      const id = detailCard.id
                      setDetailCard(null)
                      setConfirmBatch({
                        action: 'ban',
                        label: '封禁',
                        ids: [id],
                        danger: true,
                        description: '确认封禁这张卡密并断开会话？'
                      })
                    }}
                  >
                    封禁
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </Drawer>

      {/* 生成卡密弹窗 */}
      <Modal
        open={issueOpen}
        onClose={() => setIssueOpen(false)}
        title="生成卡密"
        description="限时卡从首次成功登录开始计时；有效时长留空则为永久卡。"
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setIssueOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={issuing} onClick={handleIssue}>
              确认生成
            </Button>
          </>
        }
      >
        <form onSubmit={handleIssue} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="发卡数量" required>
            <Input
              type="number"
              min={1}
              max={100}
              value={issueForm.count}
              onChange={(e) => setIssueForm((f) => ({ ...f, count: e.target.value }))}
            />
          </Field>
          <Field label="有效时长（小时）" help="留空为永久卡">
            <Input
              type="number"
              min={1}
              value={issueForm.hours}
              onChange={(e) => setIssueForm((f) => ({ ...f, hours: e.target.value }))}
              placeholder="例如 720（30 天）"
            />
          </Field>
          <Field label="指定卡密" help="可选，填写后只能生成一张">
            <Input
              value={issueForm.key}
              onChange={(e) => setIssueForm((f) => ({ ...f, key: e.target.value }))}
              placeholder="留空随机生成"
            />
          </Field>
          <Field label="随机前缀">
            <Input
              value={issueForm.prefix}
              onChange={(e) => setIssueForm((f) => ({ ...f, prefix: e.target.value }))}
              placeholder="例如 PRO-"
            />
          </Field>
          <Field label="含前缀总长度">
            <Input
              type="number"
              min={8}
              max={64}
              value={issueForm.length}
              onChange={(e) => setIssueForm((f) => ({ ...f, length: e.target.value }))}
            />
          </Field>
          <Field label="字符集">
            <Select
              value={issueForm.charset}
              onChange={(e) => setIssueForm((f) => ({ ...f, charset: e.target.value }))}
            >
              <option value="alnum">字母和数字</option>
              <option value="upper">大写字母和数字</option>
              <option value="lower">小写字母和数字</option>
              <option value="letters">仅字母</option>
              <option value="digits">仅数字</option>
            </Select>
          </Field>
          <Field label="设备上限">
            <Input
              type="number"
              min={1}
              max={200}
              value={issueForm.max_devices}
              onChange={(e) => setIssueForm((f) => ({ ...f, max_devices: e.target.value }))}
              placeholder="默认 1"
            />
          </Field>
          <Field label="并发会话上限">
            <Input
              type="number"
              min={1}
              max={9999}
              value={issueForm.max_sessions}
              onChange={(e) => setIssueForm((f) => ({ ...f, max_sessions: e.target.value }))}
              placeholder="默认 1"
            />
          </Field>
          <Field label="自助解绑次数">
            <Input
              type="number"
              min={0}
              value={issueForm.unbinds}
              onChange={(e) => setIssueForm((f) => ({ ...f, unbinds: e.target.value }))}
              placeholder="默认 1"
            />
          </Field>
          <Field label="备注">
            <Input
              value={issueForm.note}
              onChange={(e) => setIssueForm((f) => ({ ...f, note: e.target.value }))}
              placeholder="可选"
            />
          </Field>
        </form>
      </Modal>

      {/* 生成结果弹窗 */}
      <Modal
        open={Boolean(issuedResult)}
        onClose={() => setIssuedResult(null)}
        title={`已生成 ${issuedResult?.length || 0} 张卡密`}
        size="md"
        footer={
          <>
            <Button
              variant="outline"
              onClick={async () => {
                if (!issuedResult) return
                const text = issuedResult.map((c) => c.key).join('\n')
                if (await copyText(text)) toast.success('已复制全部生成的卡密')
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              复制全部
            </Button>
            <Button variant="primary" onClick={() => setIssuedResult(null)}>
              完成
            </Button>
          </>
        }
      >
        <pre className="max-h-72 overflow-y-auto rounded-xl border border-border bg-sidebar p-3.5 font-mono text-xs text-fg">
          {issuedResult?.map((c) => c.key).join('\n')}
        </pre>
      </Modal>

      {/* 导入卡密弹窗 */}
      <Modal
        open={importOpen}
        onClose={() => {
          setImportOpen(false)
          setImportPreview(null)
        }}
        title="导入卡密"
        description="支持 TXT、CSV、TSV 或 JSON，总计最多 2 MiB，自动按每批 ≤1000 条且 ≤24 KiB 切片提交。"
        size="lg"
        footer={
          importPreview ? (
            <>
              <Button variant="outline" onClick={() => setImportPreview(null)} disabled={importing}>
                返回修改
              </Button>
              <Button variant="primary" loading={importing} onClick={() => void handleImportConfirm()}>
                确认导入 {importPreview.count} 张
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => setImportOpen(false)}>
                取消
              </Button>
              <Button variant="primary" loading={importing} onClick={() => void handleImportPreflight()}>
                预估导入
              </Button>
            </>
          )
        }
      >
        {importPreview ? (
          <div className="space-y-3 rounded-xl border border-brand/30 bg-brand-soft/40 p-4 text-sm">
            <div className="font-semibold text-fg">预估完成，确认提交？</div>
            <div className="grid grid-cols-3 gap-3 text-xs">
              <div className="rounded-lg bg-surface p-3 border border-border">
                <div className="text-muted">可导入</div>
                <div className="mt-1 font-mono text-lg font-semibold text-success">
                  {importPreview.count}
                </div>
              </div>
              <div className="rounded-lg bg-surface p-3 border border-border">
                <div className="text-muted">将跳过</div>
                <div className="mt-1 font-mono text-lg font-semibold text-warning">
                  {importPreview.skipped}
                </div>
              </div>
              <div className="rounded-lg bg-surface p-3 border border-border">
                <div className="text-muted">分批次数</div>
                <div className="mt-1 font-mono text-lg font-semibold text-fg">
                  {importPreview.batches.length}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={async () => {
                  const res = await hostOpenFile({
                    maxBytes: 2 * 1024 * 1024,
                    filters: [{ name: '卡密文件', extensions: ['txt', 'csv', 'tsv', 'json'] }]
                  })
                  if (res.error) {
                    toast.error(res.error)
                  } else if (!res.canceled && res.text !== undefined) {
                    setImportForm((f) => ({ ...f, fileName: res.name || '', text: res.text || '' }))
                  }
                }}
              >
                <FileUp className="h-3.5 w-3.5" />
                从本地选择文件
              </Button>
              {importForm.fileName && (
                <span className="text-xs text-muted font-mono">{importForm.fileName}</span>
              )}
            </div>

            <Field label="卡密内容" required>
              <Textarea
                rows={6}
                className="font-mono text-xs"
                value={importForm.text}
                onChange={(e) => setImportForm((f) => ({ ...f, text: e.target.value }))}
                placeholder="每行一张卡密，或带表头的 CSV / TSV，或 JSON 数组"
              />
            </Field>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Field label="默认时长（小时）">
                <Input
                  type="number"
                  value={importForm.hours}
                  onChange={(e) => setImportForm((f) => ({ ...f, hours: e.target.value }))}
                  placeholder="永久"
                />
              </Field>
              <Field label="设备上限">
                <Input
                  type="number"
                  value={importForm.max_devices}
                  onChange={(e) => setImportForm((f) => ({ ...f, max_devices: e.target.value }))}
                />
              </Field>
              <Field label="会话上限">
                <Input
                  type="number"
                  value={importForm.max_sessions}
                  onChange={(e) => setImportForm((f) => ({ ...f, max_sessions: e.target.value }))}
                />
              </Field>
              <Field label="自助解绑次数">
                <Input
                  type="number"
                  value={importForm.unbinds}
                  onChange={(e) => setImportForm((f) => ({ ...f, unbinds: e.target.value }))}
                />
              </Field>
            </div>

            <Field label="默认备注">
              <Input
                value={importForm.note}
                onChange={(e) => setImportForm((f) => ({ ...f, note: e.target.value }))}
              />
            </Field>

            <div className="flex flex-wrap gap-6 pt-1">
              <label className="flex items-center gap-2 text-xs text-fg-secondary cursor-pointer">
                <Toggle
                  checked={importForm.include_expired}
                  onChange={(v) => setImportForm((f) => ({ ...f, include_expired: v }))}
                />
                包含已过期卡密
              </label>
              <label className="flex items-center gap-2 text-xs text-fg-secondary cursor-pointer">
                <Toggle
                  checked={importForm.infer}
                  onChange={(v) => setImportForm((f) => ({ ...f, infer: v }))}
                />
                推算激活时间
              </label>
            </div>
          </div>
        )}
      </Modal>

      {/* 编辑卡密弹窗 */}
      <Modal
        open={Boolean(editCard)}
        onClose={() => setEditCard(null)}
        title="编辑卡密"
        description="字段留空保留原值；调整时长或限额会使该卡密当前在线会话失效。"
        footer={
          <>
            <Button variant="outline" onClick={() => setEditCard(null)}>
              取消
            </Button>
            <Button variant="primary" loading={savingEdit} onClick={handleSaveEdit}>
              保存修改
            </Button>
          </>
        }
      >
        <form onSubmit={handleSaveEdit} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="时长调整">
            <Select
              value={editForm.adjust}
              onChange={(e) => setEditForm((f) => ({ ...f, adjust: e.target.value }))}
            >
              <option value="keep">保留时长</option>
              <option value="add">续期</option>
              <option value="subtract">减时</option>
              <option value="set">重设时长</option>
            </Select>
          </Field>
          <Field label="调整时长（小时）">
            <Input
              type="number"
              disabled={editForm.adjust === 'keep'}
              value={editForm.amount}
              onChange={(e) => setEditForm((f) => ({ ...f, amount: e.target.value }))}
              placeholder={editForm.adjust === 'keep' ? '无需填写' : '小时数'}
            />
          </Field>
          <Field label="设备上限">
            <Input
              type="number"
              value={editForm.max_devices}
              onChange={(e) => setEditForm((f) => ({ ...f, max_devices: e.target.value }))}
            />
          </Field>
          <Field label="会话上限">
            <Input
              type="number"
              value={editForm.max_sessions}
              onChange={(e) => setEditForm((f) => ({ ...f, max_sessions: e.target.value }))}
            />
          </Field>
          <Field label="自助解绑次数">
            <Input
              type="number"
              value={editForm.unbinds}
              onChange={(e) => setEditForm((f) => ({ ...f, unbinds: e.target.value }))}
            />
          </Field>
          <Field label="备注">
            <Input
              value={editForm.note}
              onChange={(e) => setEditForm((f) => ({ ...f, note: e.target.value }))}
            />
          </Field>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmBatch)}
        onClose={() => setConfirmBatch(null)}
        onConfirm={() =>
          confirmBatch
            ? runChunkedBatch(confirmBatch.action, confirmBatch.ids, `${confirmBatch.label}已完成`)
            : undefined
        }
        title={confirmBatch?.label || '确认操作'}
        description={confirmBatch?.description || ''}
        confirmLabel={confirmBatch?.label || '确认'}
        danger={confirmBatch?.danger}
        loading={batchBusy}
      />
    </div>
  )
}
