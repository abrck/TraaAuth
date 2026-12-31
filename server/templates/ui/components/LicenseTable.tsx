import React, { useState } from 'react'
import {
  Ban,
  Check,
  ChevronRight,
  Copy,
  Edit3,
  MoreHorizontal,
  PlugZap,
  Plus,
  Snowflake,
  Sun,
  Unlink,
  X
} from 'lucide-react'
import {
  Badge,
  Button,
  Checkbox,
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
  Input,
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
  formatUnixTime,
  formatUserLimit,
  LICENSE_STATUS_META,
  SEAT_MODE_LABEL,
  type LicenseRecord
} from '../lib/format'
import type { BatchConfirmSpec } from './LicenseBatchBar'

function LicenseExpandedPanel({
  card,
  onEdit,
  onDisconnectSessions,
  onRunImmediate,
  onRequestConfirm,
  onMembersChanged
}: {
  card: LicenseRecord
  onEdit: (card: LicenseRecord) => void
  onDisconnectSessions: (card: LicenseRecord) => void
  onRunImmediate: (action: string, ids: string[], msg: string) => void
  onRequestConfirm: (spec: BatchConfirmSpec) => void
  onMembersChanged: (licenseId: string, members: string[]) => void
}) {
  const traa = useTraa()
  const [memberInput, setMemberInput] = useState('')
  const [memberBusy, setMemberBusy] = useState(false)

  const members = card.members || []
  const showMembers = card.max_users === 0 || card.max_users > 1 || members.length > 0

  const handleAssignMember = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!memberInput.trim()) return
    setMemberBusy(true)
    try {
      const res = await traa.invoke<{ members?: string[] }>('assign_member', {
        license_id: card.id,
        username: memberInput.trim()
      })
      setMemberInput('')
      onMembersChanged(card.id, Array.isArray(res.members) ? res.members : [])
      void traa.toast('已添加共享成员', 'success')
    } catch (err) {
      void traa.toast(err instanceof Error ? err.message : '添加成员失败', 'error')
    } finally {
      setMemberBusy(false)
    }
  }

  const handleRemoveMember = async (username: string) => {
    setMemberBusy(true)
    try {
      const res = await traa.invoke<{ members?: string[] }>('remove_member', {
        license_id: card.id,
        username
      })
      onMembersChanged(card.id, Array.isArray(res.members) ? res.members : [])
      void traa.toast(`已移出 ${username}`, 'success')
    } catch (err) {
      void traa.toast(err instanceof Error ? err.message : '移出成员失败', 'error')
    } finally {
      setMemberBusy(false)
    }
  }

  const infoItems: Array<[string, string]> = [
    ['席位模式', SEAT_MODE_LABEL[card.seat_mode]],
    ...(card.seat_mode === 'floating'
      ? [['并发席位', `${card.sessions ?? 0} / ${card.max_devices}`] as [string, string]]
      : card.seat_mode === 'unlimited'
        ? [['在线会话', String(card.sessions ?? 0)] as [string, string]]
        : [
            ['设备绑定', `${card.bound ?? 0} / ${formatDeviceLimit(card.max_devices)}`] as [
              string,
              string
            ],
            ['自助解绑', `${card.unbinds} 次`] as [string, string]
          ]),
    ['成员配额', formatUserLimit(card.max_users)],
    ['登录方式', card.require_user ? '仅限账号登录' : '支持卡密 / 账号'],
    ['创建时间', formatUnixTime(card.created)],
    ['激活时间', formatUnixTime(card.activated)],
    ['到期时间', formatLicenseExpiry(card)],
    ...(card.renewed_into ? [['续期至', card.renewed_into] as [string, string]] : []),
    ...(card.renewed_by
      ? [
          [
            '续期账号',
            `${card.renewed_by}${card.renewed_at ? ` (${formatUnixTime(card.renewed_at)})` : ''}`
          ] as [string, string]
        ]
      : [])
  ]

  return (
    <div className="flex flex-col gap-3 px-4 py-3 text-xs">
      <div className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
        <div className="col-span-2 flex flex-col gap-0.5 sm:col-span-4">
          <span className="text-[11px] text-muted-foreground">卡密 ID</span>
          <div className="flex items-center gap-1.5">
            <span className="break-all font-mono text-foreground">{card.id}</span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="复制 ID"
              onClick={async () => {
                if (await traa.copy(card.id)) void traa.toast('已复制 ID', 'success')
              }}
            >
              <Copy />
            </Button>
          </div>
        </div>
        {infoItems.map(([label, value]) => (
          <div key={label} className="flex flex-col gap-0.5">
            <span className="text-[11px] text-muted-foreground">{label}</span>
            <span className="break-all font-mono text-foreground tabular-nums">{value}</span>
          </div>
        ))}
        {card.note && (
          <div className="col-span-2 flex flex-col gap-0.5 sm:col-span-4">
            <span className="text-[11px] text-muted-foreground">备注</span>
            <span className="break-all text-foreground">{card.note}</span>
          </div>
        )}
        {Array.isArray(card.entitlements) && card.entitlements.length > 0 && (
          <div className="col-span-2 flex flex-col gap-1 sm:col-span-4">
            <span className="text-[11px] text-muted-foreground">功能权益</span>
            <div className="flex flex-wrap gap-1">
              {card.entitlements.map((ent) => (
                <Badge key={ent} variant="secondary" className="font-mono text-[11px]">
                  {ent}
                </Badge>
              ))}
            </div>
          </div>
        )}
      </div>

      {showMembers && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background/70 px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground">
              共享成员（{members.length}
              {card.max_users === 0 ? '' : `/${Math.max(0, card.max_users - (card.owner ? 1 : 0))}`}
              ）
            </span>
            {members.length > 0 ? (
              members.map((uname) => (
                <Badge
                  key={uname}
                  variant="secondary"
                  className="gap-1 font-mono text-[11px] font-normal"
                >
                  <button
                    type="button"
                    className="hover:underline"
                    onClick={() => void traa.navigate('users', { search: uname })}
                  >
                    {uname}
                  </button>
                  <button
                    type="button"
                    disabled={memberBusy}
                    aria-label={`移出 ${uname}`}
                    onClick={() => void handleRemoveMember(uname)}
                    className="rounded-xs text-muted-foreground hover:text-destructive disabled:opacity-50"
                  >
                    <X className="size-3" />
                  </button>
                </Badge>
              ))
            ) : (
              <span className="text-muted-foreground">暂无</span>
            )}
          </div>
          <form onSubmit={handleAssignMember} className="flex items-center gap-1.5">
            <Input
              value={memberInput}
              onChange={(e) => setMemberInput(e.target.value)}
              placeholder="输入用户名添加"
              disabled={memberBusy}
              className="h-7 w-40 font-mono text-xs"
            />
            <Button
              type="submit"
              size="xs"
              variant="outline"
              disabled={memberBusy || !memberInput.trim()}
            >
              {memberBusy ? <Spinner data-icon="inline-start" /> : <Plus data-icon="inline-start" />}
              添加
            </Button>
          </form>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="xs" variant="outline" onClick={() => onEdit(card)}>
            <Edit3 data-icon="inline-start" />
            编辑
          </Button>
          {card.seat_mode === 'node_locked' && (card.bound ?? 0) > 0 && (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                onRequestConfirm({
                  action: 'unbind',
                  label: '解绑设备',
                  ids: [card.id],
                  description: '解除这张卡密的全部绑定设备并断开会话？'
                })
              }
            >
              <Unlink data-icon="inline-start" />
              解绑
            </Button>
          )}
          {(card.sessions ?? 0) > 0 && (
            <Button size="xs" variant="outline" onClick={() => onDisconnectSessions(card)}>
              <PlugZap data-icon="inline-start" />
              断线
            </Button>
          )}
          {card.status === 'frozen' ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => onRunImmediate('thaw', [card.id], '已解冻')}
            >
              <Sun data-icon="inline-start" />
              解冻
            </Button>
          ) : (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                onRequestConfirm({
                  action: 'freeze',
                  label: '冻结',
                  ids: [card.id],
                  description: '冻结这张卡密？'
                })
              }
            >
              <Snowflake data-icon="inline-start" />
              冻结
            </Button>
          )}
          {card.status === 'banned' ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => onRunImmediate('unban', [card.id], '已解封')}
            >
              <Check data-icon="inline-start" />
              解封
            </Button>
          ) : (
            <Button
              size="xs"
              variant="destructive"
              onClick={() =>
                onRequestConfirm({
                  action: 'ban',
                  label: '封禁',
                  ids: [card.id],
                  danger: true,
                  description: '封禁这张卡密并断开会话？'
                })
              }
            >
              <Ban data-icon="inline-start" />
              封禁
            </Button>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void traa.navigate('devices', { license: card.id, tab: 'sessions' })}
          >
            会话
          </Button>
          {card.seat_mode === 'node_locked' && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void traa.navigate('devices', { license: card.id, tab: 'devices' })}
            >
              设备
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

export function LicenseTable({
  items,
  selectedIds,
  expandedIds,
  cursor,
  loadingMore,
  onToggleAll,
  onToggleSelect,
  onToggleExpand,
  onEdit,
  onDisconnectSessions,
  onMembersChanged,
  onRunImmediate,
  onRequestConfirm,
  onLoadMore
}: {
  items: LicenseRecord[]
  selectedIds: Set<string>
  expandedIds: Set<string>
  cursor: string | null
  loadingMore: boolean
  onToggleAll: () => void
  onToggleSelect: (id: string) => void
  onToggleExpand: (id: string) => void
  onEdit: (card: LicenseRecord) => void
  onDisconnectSessions: (card: LicenseRecord) => void
  onMembersChanged: (licenseId: string, members: string[]) => void
  onRunImmediate: (action: string, ids: string[], msg: string) => void
  onRequestConfirm: (spec: BatchConfirmSpec) => void
  onLoadMore: () => void
}) {
  const traa = useTraa()
  const allSelected = items.length > 0 && items.every((c) => selectedIds.has(c.id))
  const colSpan = 10

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader className="bg-muted/30">
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-9" />
              <TableHead className="w-9">
                <Checkbox
                  aria-label="全选"
                  checked={allSelected}
                  onCheckedChange={onToggleAll}
                />
              </TableHead>
              <TableHead>卡密</TableHead>
              <TableHead>归属账号</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>卡种</TableHead>
              <TableHead>有效期</TableHead>
              <TableHead>席位 / 在线</TableHead>
              <TableHead>备注</TableHead>
              <TableHead className="w-14 text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((card) => {
              const st = LICENSE_STATUS_META[card.status] || {
                label: card.status,
                variant: 'outline' as const
              }
              const expanded = expandedIds.has(card.id)
              const canUnbind = card.seat_mode === 'node_locked' && (card.bound ?? 0) > 0
              const hasSessions = (card.sessions ?? 0) > 0
              const copyKey = async () => {
                if (await traa.copy(card.key)) void traa.toast('已复制', 'success')
              }
              const requestUnbind = () =>
                onRequestConfirm({
                  action: 'unbind',
                  label: '解绑设备',
                  ids: [card.id],
                  description: '解除这张卡密的全部绑定设备并断开会话？'
                })
              const requestFreeze = () =>
                onRequestConfirm({
                  action: 'freeze',
                  label: '冻结',
                  ids: [card.id],
                  description: '冻结这张卡密？'
                })
              const requestBan = () =>
                onRequestConfirm({
                  action: 'ban',
                  label: '封禁',
                  ids: [card.id],
                  danger: true,
                  description: '封禁这张卡密并断开会话？'
                })
              const requestRevoke = () =>
                onRequestConfirm({
                  action: 'revoke',
                  label: '删除',
                  ids: [card.id],
                  danger: true,
                  description: '删除这张卡密？此操作无法撤销。'
                })

              return (
                <React.Fragment key={card.id}>
                  <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <TableRow
                        onClick={() => onToggleExpand(card.id)}
                        className={cn('group cursor-pointer', expanded && 'bg-muted/20')}
                      >
                        <TableCell className="pr-0">
                          <ChevronRight
                            className={cn(
                              'size-3.5 text-muted-foreground transition-transform',
                              expanded && 'rotate-90 text-foreground'
                            )}
                          />
                        </TableCell>
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            aria-label={`选择 ${card.id}`}
                            checked={selectedIds.has(card.id)}
                            onCheckedChange={() => onToggleSelect(card.id)}
                          />
                        </TableCell>
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center gap-1">
                            <span className="font-mono text-xs font-medium text-foreground">
                              {card.key}
                            </span>
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label="复制卡密"
                              className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                              onClick={() => void copyKey()}
                            >
                              <Copy />
                            </Button>
                          </div>
                        </TableCell>
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          {card.owner || (card.members && card.members.length > 0) ? (
                            <div className="flex items-center gap-1.5">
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
                                <span className="text-xs text-muted-foreground">未设主账号</span>
                              )}
                              {card.members && card.members.length > 0 && (
                                <Badge variant="secondary" className="h-4 px-1 font-mono text-[10px]">
                                  +{card.members.length}
                                </Badge>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant={st.variant}>{st.label}</Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs">
                          {card.card_type_name ? (
                            <span
                              className={cn(
                                card.card_type_disabled ? 'text-destructive' : 'text-muted-foreground'
                              )}
                            >
                              {card.card_type_name}
                              {card.card_type_disabled ? '（停用）' : ''}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
                          {formatLicenseExpiry(card)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
                          {card.seat_mode === 'floating' ? (
                            <span
                              className={cn(Boolean(card.sessions) && 'font-medium text-foreground')}
                            >
                              浮动 {card.sessions ?? 0}/{card.max_devices}
                            </span>
                          ) : card.seat_mode === 'unlimited' ? (
                            <>
                              <span>不限</span>
                              {Boolean(card.sessions) && (
                                <span className="ml-1.5 font-medium text-foreground">
                                  · {card.sessions} 在线
                                </span>
                              )}
                            </>
                          ) : (
                            <>
                              <span>
                                {card.bound ?? 0}/{formatDeviceLimit(card.max_devices)}
                              </span>
                              {Boolean(card.sessions) && (
                                <span className="ml-1.5 font-medium text-foreground">
                                  · {card.sessions} 在线
                                </span>
                              )}
                            </>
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
                                <DropdownMenuItem onSelect={() => onToggleExpand(card.id)}>
                                  {expanded ? '收起详情' : '展开详情'}
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => onEdit(card)}>
                                  编辑
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void copyKey()}>
                                  复制卡密
                                </DropdownMenuItem>
                                {canUnbind && (
                                  <DropdownMenuItem onSelect={requestUnbind}>
                                    解绑设备
                                  </DropdownMenuItem>
                                )}
                                {hasSessions && (
                                  <DropdownMenuItem onSelect={() => onDisconnectSessions(card)}>
                                    断开会话
                                  </DropdownMenuItem>
                                )}
                              </DropdownMenuGroup>
                              <DropdownMenuSeparator />
                              <DropdownMenuGroup>
                                {card.status === 'frozen' ? (
                                  <DropdownMenuItem
                                    onSelect={() => onRunImmediate('thaw', [card.id], '已解冻')}
                                  >
                                    解冻
                                  </DropdownMenuItem>
                                ) : (
                                  <DropdownMenuItem onSelect={requestFreeze}>
                                    冻结
                                  </DropdownMenuItem>
                                )}
                                {card.status === 'banned' ? (
                                  <DropdownMenuItem
                                    onSelect={() => onRunImmediate('unban', [card.id], '已解封')}
                                  >
                                    解封
                                  </DropdownMenuItem>
                                ) : (
                                  <DropdownMenuItem variant="destructive" onSelect={requestBan}>
                                    封禁
                                  </DropdownMenuItem>
                                )}
                                <DropdownMenuItem variant="destructive" onSelect={requestRevoke}>
                                  删除
                                </DropdownMenuItem>
                              </DropdownMenuGroup>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      </TableRow>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="w-40">
                      <ContextMenuGroup>
                        <ContextMenuItem onSelect={() => onToggleExpand(card.id)}>
                          {expanded ? '收起详情' : '展开详情'}
                        </ContextMenuItem>
                        <ContextMenuItem onSelect={() => onEdit(card)}>编辑</ContextMenuItem>
                        <ContextMenuItem onSelect={() => void copyKey()}>复制卡密</ContextMenuItem>
                        {canUnbind && (
                          <ContextMenuItem onSelect={requestUnbind}>解绑设备</ContextMenuItem>
                        )}
                        {hasSessions && (
                          <ContextMenuItem onSelect={() => onDisconnectSessions(card)}>
                            断开会话
                          </ContextMenuItem>
                        )}
                      </ContextMenuGroup>
                      <ContextMenuSeparator />
                      <ContextMenuGroup>
                        {card.status === 'frozen' ? (
                          <ContextMenuItem
                            onSelect={() => onRunImmediate('thaw', [card.id], '已解冻')}
                          >
                            解冻
                          </ContextMenuItem>
                        ) : (
                          <ContextMenuItem onSelect={requestFreeze}>冻结</ContextMenuItem>
                        )}
                        {card.status === 'banned' ? (
                          <ContextMenuItem
                            onSelect={() => onRunImmediate('unban', [card.id], '已解封')}
                          >
                            解封
                          </ContextMenuItem>
                        ) : (
                          <ContextMenuItem variant="destructive" onSelect={requestBan}>
                            封禁
                          </ContextMenuItem>
                        )}
                        <ContextMenuItem variant="destructive" onSelect={requestRevoke}>
                          删除
                        </ContextMenuItem>
                      </ContextMenuGroup>
                    </ContextMenuContent>
                  </ContextMenu>
                  {expanded && (
                    <TableRow className="bg-muted/20 hover:bg-muted/20">
                      <TableCell colSpan={colSpan} className="p-0">
                        <LicenseExpandedPanel
                          card={card}
                          onEdit={onEdit}
                          onDisconnectSessions={onDisconnectSessions}
                          onRunImmediate={onRunImmediate}
                          onRequestConfirm={onRequestConfirm}
                          onMembersChanged={onMembersChanged}
                        />
                      </TableCell>
                    </TableRow>
                  )}
                </React.Fragment>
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
