// @title 卡密管理
// @icon key-round
// @order 20
// @perm licenses

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { KeyRound, Plus } from 'lucide-react'
import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  useTraa
} from '@traa/ui'
import {
  isPasswordAuthEnabled,
  type CardTypeRecord,
  type LicenseRecord
} from '../lib/format'
import { ConfirmActionDialog, ErrorAlert, TableSkeleton } from '../components/FormFields'
import { CardTypesTab } from '../components/CardTypesTab'
import {
  formatLicensesExport,
  LicenseBatchBar,
  LicenseToolbar,
  type BatchConfirmSpec,
  type LicenseExportFormat
} from '../components/LicenseBatchBar'
import { LicenseDetailDrawer } from '../components/LicenseDetailDrawer'
import { CardTypeDialog } from '../components/CardTypeDialog'
import { EditLicenseModal } from '../components/EditLicenseDialog'
import { IssueLicenseModal, IssuedResultModal } from '../components/IssueLicenseDialog'
import { LicenseTable } from '../components/LicenseTable'

export default function LicensesPage() {
  const traa = useTraa()
  const showOwner = isPasswordAuthEnabled(traa.software?.settings)
  const tab = traa.filters.tab === 'types' ? 'types' : 'list'
  const search = traa.filters.search || ''
  const ownerFilter = showOwner ? traa.filters.owner || '' : ''
  const statusFilter = traa.filters.status || ''
  const cardTypeFilter = traa.filters.card_type_id || ''

  const [items, setItems] = useState<LicenseRecord[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [cardTypes, setCardTypes] = useState<CardTypeRecord[]>([])
  const [typesLoading, setTypesLoading] = useState(false)
  const [typesError, setTypesError] = useState<string | null>(null)
  const [typeSearch, setTypeSearch] = useState('')
  const [typeDialogOpen, setTypeDialogOpen] = useState(false)
  const [editingType, setEditingType] = useState<CardTypeRecord | null>(null)
  const [deleteTypeTarget, setDeleteTypeTarget] = useState<CardTypeRecord | null>(null)

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set())
  const [detailCard, setDetailCard] = useState<LicenseRecord | null>(null)
  const [issueOpen, setIssueOpen] = useState(false)
  const [issueCardTypeId, setIssueCardTypeId] = useState<string | undefined>(undefined)
  const [issuedResult, setIssuedResult] = useState<LicenseRecord[] | null>(null)
  const [editCards, setEditCards] = useState<LicenseRecord[] | null>(null)
  const [exporting, setExporting] = useState(false)
  const [confirmBatch, setConfirmBatch] = useState<BatchConfirmSpec | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const seqRef = useRef(0)

  const loadCardTypes = useCallback(async () => {
    setTypesLoading(true)
    setTypesError(null)
    try {
      const res = await traa.invoke<{ items?: CardTypeRecord[] }>('card_types', {})
      setCardTypes(Array.isArray(res.items) ? res.items : [])
    } catch (err) {
      setTypesError(err instanceof Error ? err.message : '加载卡种失败')
    } finally {
      setTypesLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadCardTypes()
  }, [loadCardTypes])

  const filterParams = useCallback(() => {
    const req: Record<string, unknown> = {}
    if (search.trim()) req.search = search.trim()
    if (ownerFilter.trim()) req.owner = ownerFilter.trim()
    if (statusFilter) req.status = statusFilter
    if (cardTypeFilter) req.card_type_id = cardTypeFilter
    return req
  }, [search, ownerFilter, statusFilter, cardTypeFilter])

  const load = useCallback(
    async (nextCursor?: string | null, append = false) => {
      const seq = ++seqRef.current
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const baseInput = filterParams()
        let rows: LicenseRecord[] = []
        let cursorAfter: string | null = nextCursor || null
        let hops = 0
        while (true) {
          const req = cursorAfter ? { ...baseInput, after: cursorAfter } : baseInput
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
    [filterParams]
  )

  useEffect(() => {
    if (tab !== 'list') return
    const timer = window.setTimeout(() => void load(null, false), 160)
    return () => window.clearTimeout(timer)
  }, [tab, load])

  const selectedArray = useMemo(() => Array.from(selectedIds), [selectedIds])
  const hasFilters = Boolean(search.trim() || ownerFilter.trim() || statusFilter || cardTypeFilter)

  const toggleIdInSet = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) => {
    setter((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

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

  const exportLicenses = async (scope: 'selected' | 'all', format: LicenseExportFormat) => {
    setExporting(true)
    try {
      let target: LicenseRecord[]
      if (scope === 'selected') {
        target = items.filter((c) => selectedIds.has(c.id))
      } else {
        target = []
        let after: string | null = null
        const base = filterParams()
        for (let page = 0; page < 500; page++) {
          const res = await traa.invoke<{ items?: LicenseRecord[]; after?: string }>('licenses', {
            ...base,
            limit: 20,
            ...(after ? { after } : {})
          })
          if (Array.isArray(res.items)) target.push(...res.items)
          after = res.after || null
          if (!after) break
        }
      }
      if (target.length === 0) {
        void traa.toast('没有可导出的卡密', 'info')
        return
      }
      const saved = await traa.saveFile(
        `${traa.software?.name || 'software'}-licenses.${format}`,
        formatLicensesExport(target, format, showOwner)
      )
      if (!saved.canceled && !saved.error) {
        void traa.toast(`已导出 ${target.length} 张卡密（${format.toUpperCase()}）`, 'success')
      } else if (saved.error) {
        void traa.toast(saved.error, 'error')
      }
    } catch (err) {
      void traa.toast(err instanceof Error ? err.message : '导出失败', 'error')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <LicenseToolbar
        tab={tab}
        showOwner={showOwner}
        search={search}
        ownerFilter={ownerFilter}
        statusFilter={statusFilter}
        cardTypeFilter={cardTypeFilter}
        typeSearch={typeSearch}
        cardTypes={cardTypes}
        selectedCount={selectedArray.length}
        itemCount={items.length}
        exporting={exporting}
        onTabChange={(v) => traa.setFilter('tab', v)}
        onSearchChange={(v) => traa.setFilter('search', v)}
        onOwnerChange={(v) => traa.setFilter('owner', v)}
        onStatusChange={(v) => traa.setFilter('status', v)}
        onCardTypeChange={(v) => traa.setFilter('card_type_id', v)}
        onTypeSearchChange={setTypeSearch}
        onExport={(scope, format) => void exportLicenses(scope, format)}
        onOpenIssue={() => {
          setIssueCardTypeId(cardTypeFilter || undefined)
          setIssueOpen(true)
        }}
        onOpenCreateType={() => {
          setEditingType(null)
          setTypeDialogOpen(true)
        }}
      />

      {tab === 'types' ? (
        <CardTypesTab
          cardTypes={cardTypes}
          loading={typesLoading}
          error={typesError}
          search={typeSearch}
          onClearSearch={() => setTypeSearch('')}
          onRetry={() => void loadCardTypes()}
          onCreate={() => {
            setEditingType(null)
            setTypeDialogOpen(true)
          }}
          onEdit={(ct) => {
            setEditingType(ct)
            setTypeDialogOpen(true)
          }}
          onDelete={setDeleteTypeTarget}
          onIssue={(ct) => {
            setIssueCardTypeId(ct.id)
            setIssueOpen(true)
          }}
          onChanged={() => void loadCardTypes()}
        />
      ) : (
        <>
          <LicenseBatchBar
            selectedIds={selectedArray}
            onBatchEdit={() => setEditCards(items.filter((c) => selectedIds.has(c.id)))}
            onRunImmediate={(action, ids, msg) => void runChunkedBatch(action, ids, msg)}
            onRequestConfirm={setConfirmBatch}
          />

          {error && <ErrorAlert message={error} onRetry={() => void load(null, false)} />}
          {!error && loading && items.length === 0 && <TableSkeleton rows={6} />}
          {!error && !loading && items.length === 0 && (
            <Empty className="py-16">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <KeyRound />
                </EmptyMedia>
                <EmptyTitle>{hasFilters ? '无匹配卡密' : '还没有卡密'}</EmptyTitle>
                <EmptyDescription>
                  {hasFilters ? '尝试调整搜索关键词或状态筛选' : '按卡种生成第一批授权卡密后即可分发使用'}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                {hasFilters ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      traa.setFilter('search', '')
                      traa.setFilter('owner', '')
                      traa.setFilter('status', '')
                      traa.setFilter('card_type_id', '')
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
          )}
          {!error && items.length > 0 && (
            <LicenseTable
              items={items}
              showOwner={showOwner}
              selectedIds={selectedIds}
              revealedIds={revealedIds}
              cursor={cursor}
              loadingMore={loadingMore}
              onToggleAll={() => {
                const all = items.length > 0 && items.every((c) => selectedIds.has(c.id))
                setSelectedIds(all ? new Set() : new Set(items.map((c) => c.id)))
              }}
              onToggleSelect={(id) => toggleIdInSet(setSelectedIds, id)}
              onToggleReveal={(id) => toggleIdInSet(setRevealedIds, id)}
              onSelectDetail={setDetailCard}
              onEdit={(card) => setEditCards([card])}
              onRunImmediate={(action, ids, msg) => void runChunkedBatch(action, ids, msg)}
              onRequestConfirm={setConfirmBatch}
              onLoadMore={() => void load(cursor, true)}
            />
          )}
        </>
      )}

      <CardTypeDialog
        open={typeDialogOpen}
        editing={editingType}
        onClose={() => setTypeDialogOpen(false)}
        onSaved={() => {
          void loadCardTypes()
          if (tab === 'list') void load(null, false)
        }}
      />

      <LicenseDetailDrawer
        card={detailCard}
        onClose={() => setDetailCard(null)}
        onEdit={(card) => setEditCards([card])}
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
        cardTypes={cardTypes}
        initialCardTypeId={issueCardTypeId}
        onClose={() => setIssueOpen(false)}
        onIssued={(cards) => {
          setIssuedResult(cards)
          if (tab === 'list') void load(null, false)
        }}
      />

      <IssuedResultModal cards={issuedResult} onClose={() => setIssuedResult(null)} />

      <EditLicenseModal
        cards={editCards}
        cardTypes={cardTypes}
        onClose={() => setEditCards(null)}
        onSaved={() => void load(null, false)}
      />

      <ConfirmActionDialog
        open={Boolean(deleteTypeTarget)}
        title={`删除卡种「${deleteTypeTarget?.name || ''}」`}
        description="删除卡种不会删除已发出的卡密；已有卡密将保留原有有效期与权限。"
        confirmLabel="删除"
        danger
        onClose={() => setDeleteTypeTarget(null)}
        onConfirm={async () => {
          if (!deleteTypeTarget) return
          try {
            await traa.invoke('delete_card_type', { id: deleteTypeTarget.id })
            void traa.toast('已删除卡种', 'success')
            setDeleteTypeTarget(null)
            await loadCardTypes()
            if (tab === 'list') await load(null, false)
          } catch (err) {
            void traa.toast(err instanceof Error ? err.message : '删除失败', 'error')
          }
        }}
      />

      <ConfirmActionDialog
        open={Boolean(confirmBatch)}
        title={confirmBatch?.label || '确认操作'}
        description={confirmBatch?.description || ''}
        confirmLabel={confirmBatch?.label || '确认'}
        danger={confirmBatch?.danger}
        busy={batchBusy}
        onClose={() => setConfirmBatch(null)}
        onConfirm={() => {
          if (confirmBatch) {
            void runChunkedBatch(
              confirmBatch.action,
              confirmBatch.ids,
              `${confirmBatch.label}已完成`
            )
          }
        }}
      />
    </div>
  )
}
