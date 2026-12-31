import React from 'react'
import {
  Ban,
  Check,
  Download,
  Edit3,
  MoreHorizontal,
  Plus,
  Search,
  Snowflake,
  Sun,
  Trash2,
  Unlink,
  X
} from 'lucide-react'
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Tabs,
  TabsList,
  TabsTrigger
} from '@traa/ui'
import {
  buildCsv,
  formatLicenseExpiry,
  formatSeatSpec,
  LICENSE_STATUS_META,
  SEAT_MODE_LABEL,
  type CardTypeRecord,
  type LicenseRecord
} from '../lib/format'

export type LicenseExportFormat = 'txt' | 'csv' | 'json'

export interface BatchConfirmSpec {
  action: string
  label: string
  ids: string[]
  danger?: boolean
  description: string
}

export function formatLicensesExport(
  cards: LicenseRecord[],
  format: LicenseExportFormat
): string {
  if (format === 'txt') return cards.map((c) => c.key).join('\n')
  if (format === 'json') {
    return JSON.stringify(
      cards.map((c) => ({
        id: c.id,
        key: c.key,
        status: c.status,
        ...(c.card_type_id ? { card_type_id: c.card_type_id } : {}),
        ...(c.card_type_name ? { card_type_name: c.card_type_name } : {}),
        ...(c.owner ? { owner: c.owner } : {}),
        ...(c.members && c.members.length > 0 ? { members: c.members } : {}),
        seat_mode: c.seat_mode,
        max_devices: c.max_devices,
        max_users: c.max_users,
        ...(c.require_user ? { require_user: true } : {}),
        ...(c.permanent ? { permanent: true } : c.hours ? { hours: c.hours } : {}),
        ...(c.activated ? { activated: Math.floor(c.activated) } : {}),
        ...(c.expires ? { expires: Math.floor(c.expires) } : {}),
        ...(c.seat_mode === 'node_locked' ? { unbinds: c.unbinds, bound: c.bound ?? 0 } : {}),
        entitlements: c.entitlements || [],
        ...(c.note ? { note: c.note } : {})
      })),
      null,
      2
    )
  }
  const headers = [
    '卡密',
    '状态',
    '卡种',
    '归属账号',
    '共享成员',
    '席位规格',
    '有效期',
    '备注',
    'ID'
  ]
  return buildCsv(
    headers,
    cards.map((c) => [
      c.key,
      LICENSE_STATUS_META[c.status]?.label || c.status,
      c.card_type_name || '',
      c.owner || '',
      (c.members || []).join(';'),
      formatSeatSpec(c),
      formatLicenseExpiry(c),
      c.note || '',
      c.id
    ])
  )
}

export function LicenseToolbar({
  tab,
  search,
  ownerFilter,
  statusFilter,
  seatModeFilter,
  cardTypeFilter,
  typeSearch,
  cardTypes,
  selectedCount,
  itemCount,
  exporting,
  onTabChange,
  onSearchChange,
  onOwnerChange,
  onStatusChange,
  onSeatModeChange,
  onCardTypeChange,
  onTypeSearchChange,
  onExport,
  onOpenIssue,
  onOpenCreateType
}: {
  tab: 'list' | 'types'
  search: string
  ownerFilter: string
  statusFilter: string
  seatModeFilter: string
  cardTypeFilter: string
  typeSearch: string
  cardTypes: CardTypeRecord[]
  selectedCount: number
  itemCount: number
  exporting: boolean
  onTabChange: (tab: string) => void
  onSearchChange: (v: string) => void
  onOwnerChange: (v: string) => void
  onStatusChange: (v: string) => void
  onSeatModeChange: (v: string) => void
  onCardTypeChange: (v: string) => void
  onTypeSearchChange: (v: string) => void
  onExport: (scope: 'selected' | 'all', format: LicenseExportFormat) => void
  onOpenIssue: () => void
  onOpenCreateType: () => void
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={tab} onValueChange={onTabChange}>
          <TabsList>
            <TabsTrigger value="list">卡密列表</TabsTrigger>
            <TabsTrigger value="types">卡种管理</TabsTrigger>
          </TabsList>
        </Tabs>

        {tab === 'list' ? (
          <div className="flex items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" disabled={exporting || itemCount === 0}>
                  {exporting ? <Spinner data-icon="inline-start" /> : <Download data-icon="inline-start" />}
                  导出
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {selectedCount > 0 && (
                  <>
                    <DropdownMenuGroup>
                      <DropdownMenuItem onSelect={() => onExport('selected', 'txt')}>
                        导出已选 ({selectedCount}) · TXT
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onExport('selected', 'csv')}>
                        导出已选 ({selectedCount}) · CSV
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onExport('selected', 'json')}>
                        导出已选 ({selectedCount}) · JSON
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={() => onExport('all', 'txt')}>
                    导出全部匹配 · TXT
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onExport('all', 'csv')}>
                    导出全部匹配 · CSV
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onExport('all', 'json')}>
                    导出全部匹配 · JSON
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button size="sm" onClick={onOpenIssue}>
              <Plus data-icon="inline-start" />
              生成卡密
            </Button>
          </div>
        ) : (
          <Button size="sm" onClick={onOpenCreateType}>
            <Plus data-icon="inline-start" />
            新建卡种
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {tab === 'list' ? (
          <>
            <InputGroup className="w-60">
              <InputGroupAddon align="inline-start">
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="搜索卡密、账号或备注"
              />
            </InputGroup>
            {ownerFilter && (
              <Badge variant="secondary" className="gap-1 font-mono text-xs font-normal">
                账号: {ownerFilter}
                <button
                  type="button"
                  aria-label="清除账号筛选"
                  onClick={() => onOwnerChange('')}
                  className="ml-0.5 rounded-xs hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              </Badge>
            )}
            <Select
              value={statusFilter || 'all'}
              onValueChange={(v) => onStatusChange(v === 'all' ? '' : v)}
            >
              <SelectTrigger className="w-32" aria-label="卡密状态">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectGroup>
                  <SelectItem value="all">全部状态</SelectItem>
                  {Object.entries(LICENSE_STATUS_META).map(([key, meta]) => (
                    <SelectItem key={key} value={key}>
                      {meta.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Select
              value={seatModeFilter || 'all'}
              onValueChange={(v) => onSeatModeChange(v === 'all' ? '' : v)}
            >
              <SelectTrigger className="w-32" aria-label="席位模式">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectGroup>
                  <SelectItem value="all">全部席位</SelectItem>
                  {Object.entries(SEAT_MODE_LABEL).map(([key, label]) => (
                    <SelectItem key={key} value={key}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {cardTypes.length > 0 && (
              <Select
                value={cardTypeFilter || 'all'}
                onValueChange={(v) => onCardTypeChange(v === 'all' ? '' : v)}
              >
                <SelectTrigger className="w-36" aria-label="筛选卡种">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    <SelectItem value="all">全部卡种</SelectItem>
                    {cardTypes.map((ct) => (
                      <SelectItem key={ct.id} value={ct.id}>
                        {ct.name}
                        {ct.enabled === false ? '（停用）' : ''}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            )}
          </>
        ) : (
          <InputGroup className="w-60">
            <InputGroupAddon align="inline-start">
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              value={typeSearch}
              onChange={(e) => onTypeSearchChange(e.target.value)}
              placeholder="搜索卡种名称或权益"
            />
          </InputGroup>
        )}
      </div>
    </div>
  )
}

export function LicenseBatchBar({
  selectedIds,
  canUnbind,
  onBatchEdit,
  onRunImmediate,
  onRequestConfirm
}: {
  selectedIds: string[]
  canUnbind: boolean
  onBatchEdit: () => void
  onRunImmediate: (action: string, ids: string[], msg: string) => void
  onRequestConfirm: (spec: BatchConfirmSpec) => void
}) {
  if (selectedIds.length === 0) return null
  const count = selectedIds.length

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-1.5">
      <span className="text-xs font-medium tabular-nums">已选 {count} 张</span>
      <div className="flex items-center gap-1">
        <Button size="xs" variant="ghost" onClick={onBatchEdit}>
          <Edit3 data-icon="inline-start" />
          编辑
        </Button>
        {canUnbind && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              onRequestConfirm({
                action: 'unbind',
                label: '解绑',
                ids: selectedIds,
                description: `解除选中设备锁定卡密的全部绑定并断开会话？`
              })
            }
          >
            <Unlink data-icon="inline-start" />
            解绑
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="xs" variant="ghost">
              <MoreHorizontal data-icon="inline-start" />
              更多
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-32">
            <DropdownMenuGroup>
              <DropdownMenuItem
                onSelect={() =>
                  onRequestConfirm({
                    action: 'freeze',
                    label: '冻结',
                    ids: selectedIds,
                    description: `冻结选中的 ${count} 张卡密？`
                  })
                }
              >
                <Snowflake />
                冻结
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onRunImmediate('thaw', selectedIds, '已解冻')}>
                <Sun />
                解冻
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem
                variant="destructive"
                onSelect={() =>
                  onRequestConfirm({
                    action: 'ban',
                    label: '封禁',
                    ids: selectedIds,
                    danger: true,
                    description: `封禁选中的 ${count} 张卡密并断开会话？`
                  })
                }
              >
                <Ban />
                封禁
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onRunImmediate('unban', selectedIds, '已解封')}>
                <Check />
                解封
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          size="xs"
          variant="destructive"
          onClick={() =>
            onRequestConfirm({
              action: 'revoke',
              label: '删除',
              ids: selectedIds,
              danger: true,
              description: `删除选中的 ${count} 张卡密？此操作无法撤销。`
            })
          }
        >
          <Trash2 data-icon="inline-start" />
          删除
        </Button>
      </div>
    </div>
  )
}
