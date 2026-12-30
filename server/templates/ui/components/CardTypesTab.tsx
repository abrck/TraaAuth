import React, { useMemo, useState } from 'react'
import { Pencil, Plus, Tag, Trash2 } from 'lucide-react'
import {
  Badge,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useTraa
} from '@traa/ui'
import { formatDeviceLimit, type CardTypeRecord } from '../lib/format'
import { ErrorAlert, TableSkeleton } from './FormFields'

export function CardTypesTab({
  cardTypes,
  loading,
  error,
  search,
  onClearSearch,
  onRetry,
  onCreate,
  onEdit,
  onDelete,
  onIssue,
  onChanged
}: {
  cardTypes: CardTypeRecord[]
  loading: boolean
  error: string | null
  search: string
  onClearSearch: () => void
  onRetry: () => void
  onCreate: () => void
  onEdit: (ct: CardTypeRecord) => void
  onDelete: (ct: CardTypeRecord) => void
  onIssue: (ct: CardTypeRecord) => void
  onChanged: () => void
}) {
  const traa = useTraa()
  const [togglingId, setTogglingId] = useState<string | null>(null)

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return cardTypes
    return cardTypes.filter(
      (ct) =>
        ct.name.toLowerCase().includes(q) ||
        (ct.note || '').toLowerCase().includes(q) ||
        (ct.prefix || '').toLowerCase().includes(q)
    )
  }, [cardTypes, search])

  if (error) return <ErrorAlert message={error} onRetry={onRetry} />
  if (loading && cardTypes.length === 0) return <TableSkeleton rows={4} />

  if (filtered.length === 0) {
    const hasSearch = Boolean(search.trim())
    return (
      <Empty className="py-16">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Tag />
          </EmptyMedia>
          <EmptyTitle>{hasSearch ? '无匹配卡种' : '还没有卡种'}</EmptyTitle>
          <EmptyDescription>
            {hasSearch
              ? '尝试调整搜索关键词'
              : '创建天卡、月卡或永久卡等卡种后，即可按卡种发卡与管理功能权益'}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          {hasSearch ? (
            <Button variant="outline" size="sm" onClick={onClearSearch}>
              清空搜索
            </Button>
          ) : (
            <Button size="sm" onClick={onCreate}>
              <Plus data-icon="inline-start" />
              新建卡种
            </Button>
          )}
        </EmptyContent>
      </Empty>
    )
  }

  return (
    <div className="overflow-hidden rounded-lg border">
      <Table>
        <TableHeader className="bg-muted/30">
          <TableRow className="hover:bg-transparent">
            <TableHead>卡种名称</TableHead>
            <TableHead>状态</TableHead>
            <TableHead>规格</TableHead>
            <TableHead>功能权益</TableHead>
            <TableHead>备注</TableHead>
            <TableHead className="text-right">操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {filtered.map((ct) => {
            const active = ct.enabled !== false
            const specParts = [
              ct.hours ? `${ct.hours} 小时` : '永久',
              `设备 ${formatDeviceLimit(ct.max_devices)}`,
              `解绑 ${ct.unbinds ?? 1} 次`,
              ...(ct.prefix ? [`前缀 ${ct.prefix}`] : [])
            ]
            const ents = Array.isArray(ct.entitlements) ? ct.entitlements : []
            return (
              <TableRow key={ct.id}>
                <TableCell>
                  <div className="flex flex-col">
                    <span className="font-medium text-foreground">{ct.name}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{ct.id}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <Switch
                      aria-label={`启停卡种 ${ct.name}`}
                      checked={active}
                      disabled={togglingId === ct.id}
                      onCheckedChange={async (checked) => {
                        setTogglingId(ct.id)
                        try {
                          await traa.invoke('toggle_card_type', {
                            id: ct.id,
                            enabled: Boolean(checked)
                          })
                          void traa.toast(
                            checked ? `已启用卡种「${ct.name}」` : `已停用卡种「${ct.name}」`,
                            'success'
                          )
                          onChanged()
                        } catch (err) {
                          void traa.toast(err instanceof Error ? err.message : '操作失败', 'error')
                        } finally {
                          setTogglingId(null)
                        }
                      }}
                    />
                    <Badge variant={active ? 'default' : 'secondary'}>
                      {active ? '启用' : '已停用'}
                    </Badge>
                  </div>
                </TableCell>
                <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground">
                  {specParts.join(' · ')}
                </TableCell>
                <TableCell>
                  {ents.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1">
                      {ents.slice(0, 3).map((e) => (
                        <Badge key={e} variant="secondary" className="font-mono text-[11px]">
                          {e}
                        </Badge>
                      ))}
                      {ents.length > 3 && (
                        <Badge variant="outline" className="font-mono text-[11px]">
                          +{ents.length - 3}
                        </Badge>
                      )}
                    </div>
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="max-w-[180px] truncate text-xs text-muted-foreground">
                  {ct.note || '—'}
                </TableCell>
                <TableCell className="text-right">
                  <div className="inline-flex items-center gap-1">
                    <Button size="xs" variant="outline" disabled={!active} onClick={() => onIssue(ct)}>
                      <Plus data-icon="inline-start" />
                      发卡
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`编辑 ${ct.name}`}
                      onClick={() => onEdit(ct)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      className="text-destructive hover:text-destructive"
                      aria-label={`删除 ${ct.name}`}
                      onClick={() => onDelete(ct)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
