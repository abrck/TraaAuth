import React from 'react'
import {
  Ban,
  Check,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  MoreHorizontal,
  Snowflake,
  Sun,
  Trash2
} from 'lucide-react'
import {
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
  formatDeviceLimit,
  formatLicenseExpiry,
  formatUnixDate,
  LICENSE_STATUS_META,
  maskSecret,
  type LicenseRecord
} from '../lib/format'
import type { BatchConfirmSpec } from './LicenseBatchBar'

export function LicenseTable({
  items,
  showOwner,
  selectedIds,
  revealedIds,
  cursor,
  loadingMore,
  onToggleAll,
  onToggleSelect,
  onToggleReveal,
  onSelectDetail,
  onEdit,
  onRunImmediate,
  onRequestConfirm,
  onLoadMore
}: {
  items: LicenseRecord[]
  showOwner: boolean
  selectedIds: Set<string>
  revealedIds: Set<string>
  cursor: string | null
  loadingMore: boolean
  onToggleAll: () => void
  onToggleSelect: (id: string) => void
  onToggleReveal: (id: string) => void
  onSelectDetail: (card: LicenseRecord) => void
  onEdit: (card: LicenseRecord) => void
  onRunImmediate: (action: string, ids: string[], msg: string) => void
  onRequestConfirm: (spec: BatchConfirmSpec) => void
  onLoadMore: () => void
}) {
  const traa = useTraa()
  const allSelected = items.length > 0 && items.every((c) => selectedIds.has(c.id))

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader className="bg-muted/30">
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-10">
                <Checkbox
                  aria-label="全选"
                  checked={allSelected}
                  onCheckedChange={onToggleAll}
                />
              </TableHead>
              <TableHead>卡密</TableHead>
              {showOwner && <TableHead>归属账号</TableHead>}
              <TableHead>状态 / 卡种</TableHead>
              <TableHead>激活 / 到期</TableHead>
              <TableHead>设备</TableHead>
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
                  onClick={() => onSelectDetail(card)}
                  className="cursor-pointer"
                >
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      aria-label={`选择 ${card.id}`}
                      checked={selectedIds.has(card.id)}
                      onCheckedChange={() => onToggleSelect(card.id)}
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
                          onToggleReveal(card.id)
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
                  {showOwner && (
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      {card.owner ? (
                        <Button
                          variant="link"
                          size="xs"
                          className="h-auto p-0 font-mono text-xs text-foreground"
                          onClick={() => void traa.navigate('users', { search: card.owner! })}
                        >
                          {card.owner}
                        </Button>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  )}
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={st.variant}>{st.label}</Badge>
                      {card.card_type_name && (
                        <Badge
                          variant={card.card_type_disabled ? 'destructive' : 'secondary'}
                          className="text-[11px]"
                        >
                          {card.card_type_name}
                          {card.card_type_disabled ? '·停用' : ''}
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums">
                    <div>{card.activated ? formatUnixDate(card.activated) : '未激活'}</div>
                    <div className="text-muted-foreground">{formatLicenseExpiry(card)}</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
                    <span>
                      {card.max_devices === 0
                        ? '不限'
                        : `${card.bound ?? 0}/${formatDeviceLimit(card.max_devices)}`}
                    </span>
                    {Boolean(card.sessions) && (
                      <span className={cn('ml-1.5 font-medium text-foreground')}>
                        · {card.sessions} 在线
                      </span>
                    )}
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
                          <DropdownMenuItem onSelect={() => onSelectDetail(card)}>
                            查看详情
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => onEdit(card)}>
                            <Edit3 />
                            编辑
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={async () => {
                              if (await traa.copy(card.key)) void traa.toast('已复制', 'success')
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
                              onSelect={() => onRunImmediate('thaw', [card.id], '已解冻')}
                            >
                              <Sun />
                              解冻
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem
                              onSelect={() =>
                                onRequestConfirm({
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
                              onSelect={() => onRunImmediate('unban', [card.id], '已解封')}
                            >
                              <Check />
                              解封
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem
                              variant="destructive"
                              onSelect={() =>
                                onRequestConfirm({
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
                              onRequestConfirm({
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
          <Button variant="outline" size="sm" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore && <Spinner data-icon="inline-start" />}
            加载更多
          </Button>
        </div>
      )}
    </div>
  )
}
