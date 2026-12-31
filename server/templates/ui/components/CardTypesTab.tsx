import React, { useMemo, useState } from 'react'
import { MoreHorizontal, Plus, Tag } from 'lucide-react'
import {
  Badge,
  Button,
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useTraa
} from '@traa/ui'
import {
  formatCardTypeDuration,
  formatSeatSpec,
  type CardTypeRecord
} from '../lib/format'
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
  onViewLicenses,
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
  onViewLicenses: (ct: CardTypeRecord) => void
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
        (Array.isArray(ct.entitlements) &&
          ct.entitlements.some((ent) => ent.toLowerCase().includes(q)))
    )
  }, [cardTypes, search])

  const handleToggle = async (ct: CardTypeRecord) => {
    const nextEnabled = ct.enabled === false
    setTogglingId(ct.id)
    try {
      await traa.invoke('toggle_card_type', {
        id: ct.id,
        enabled: nextEnabled
      })
      void traa.toast(
        nextEnabled ? `已启用卡种「${ct.name}」` : `已停用卡种「${ct.name}」`,
        'success'
      )
      onChanged()
    } catch (err) {
      void traa.toast(err instanceof Error ? err.message : '操作失败', 'error')
    } finally {
      setTogglingId(null)
    }
  }

  if (error) return <ErrorAlert message={error} onRetry={onRetry} />
  if (loading && cardTypes.length === 0) return <TableSkeleton rows={4} />

  if (filtered.length === 0) {
    const hasSearch = Boolean(search.trim())
    return (
      <Empty className="rounded-lg border py-14">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Tag />
          </EmptyMedia>
          <EmptyTitle>{hasSearch ? '无匹配卡种' : '还没有卡种'}</EmptyTitle>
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
            <TableHead>时长</TableHead>
            <TableHead>席位</TableHead>
            <TableHead>功能权益</TableHead>
            <TableHead className="text-right">卡密数</TableHead>
            <TableHead className="w-14 text-right">操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {filtered.map((ct) => {
            const active = ct.enabled !== false
            const ents = Array.isArray(ct.entitlements) ? ct.entitlements : []
            const count = ct.license_count ?? 0
            return (
              <ContextMenu key={ct.id}>
                <ContextMenuTrigger asChild>
                  <TableRow
                    className="cursor-default"
                    onDoubleClick={() => onEdit(ct)}
                  >
                    <TableCell>
                      <span
                        className={cn(
                          'font-medium',
                          active ? 'text-foreground' : 'text-muted-foreground'
                        )}
                      >
                        {ct.name}
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge variant={active ? 'outline' : 'secondary'}>
                        {active ? '启用' : '已停用'}
                      </Badge>
                    </TableCell>
                    <TableCell
                      className="whitespace-nowrap font-mono text-xs tabular-nums text-foreground"
                      title={ct.hours ? `${ct.hours} 小时` : '永久有效'}
                    >
                      {formatCardTypeDuration(ct.hours)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs text-muted-foreground">
                          {formatSeatSpec(ct)}
                        </span>
                        {ct.require_user && (
                          <Badge variant="outline" className="text-[11px] font-normal">
                            仅限账号
                          </Badge>
                        )}
                      </div>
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
                    <TableCell className="text-right">
                      <button
                        type="button"
                        onClick={() => onViewLicenses(ct)}
                        className="font-mono text-xs tabular-nums text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
                      >
                        {count}
                      </button>
                    </TableCell>
                    <TableCell
                      className="text-right"
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon-xs" aria-label={`操作 ${ct.name}`}>
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-40">
                          <DropdownMenuGroup>
                            <DropdownMenuItem disabled={!active} onSelect={() => onIssue(ct)}>
                              生成卡密
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => onViewLicenses(ct)}>
                              查看名下卡密
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => onEdit(ct)}>
                              编辑卡种
                            </DropdownMenuItem>
                          </DropdownMenuGroup>
                          <DropdownMenuSeparator />
                          <DropdownMenuGroup>
                            <DropdownMenuItem
                              disabled={togglingId === ct.id}
                              onSelect={() => void handleToggle(ct)}
                            >
                              {active ? '停用卡种' : '启用卡种'}
                            </DropdownMenuItem>
                            <DropdownMenuItem variant="destructive" onSelect={() => onDelete(ct)}>
                              删除卡种
                            </DropdownMenuItem>
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                </ContextMenuTrigger>
                <ContextMenuContent className="w-40">
                  <ContextMenuGroup>
                    <ContextMenuItem disabled={!active} onSelect={() => onIssue(ct)}>
                      生成卡密
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => onViewLicenses(ct)}>
                      查看名下卡密
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => onEdit(ct)}>编辑卡种</ContextMenuItem>
                  </ContextMenuGroup>
                  <ContextMenuSeparator />
                  <ContextMenuGroup>
                    <ContextMenuItem
                      disabled={togglingId === ct.id}
                      onSelect={() => void handleToggle(ct)}
                    >
                      {active ? '停用卡种' : '启用卡种'}
                    </ContextMenuItem>
                    <ContextMenuItem variant="destructive" onSelect={() => onDelete(ct)}>
                      删除卡种
                    </ContextMenuItem>
                  </ContextMenuGroup>
                </ContextMenuContent>
              </ContextMenu>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
