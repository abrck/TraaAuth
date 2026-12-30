import React from 'react'
import {
  Ban,
  Check,
  Download,
  Edit3,
  Plus,
  Search,
  Snowflake,
  Sun,
  Trash2,
  Unlink
} from 'lucide-react'
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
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
  LICENSE_STATUS_META,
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
  format: LicenseExportFormat,
  showOwner: boolean
): string {
  if (format === 'txt') return cards.map((c) => c.key).join('\n')
  if (format === 'json') {
    return JSON.stringify(
      cards.map((c) => {
        const isPermanent = Boolean(c.permanent || (!c.hours && !c.days && !c.expires))
        const isFixed = Boolean(c.expires && !c.hours && !c.days)
        return {
          id: c.id,
          key: c.key,
          status: c.status,
          ...(c.card_type_id ? { card_type_id: c.card_type_id } : {}),
          ...(c.card_type_name ? { card_type_name: c.card_type_name } : {}),
          ...(showOwner && c.owner ? { owner: c.owner } : {}),
          ...(c.hours ? { hours: c.hours } : {}),
          ...(c.days ? { days: c.days } : {}),
          ...(isPermanent ? { permanent: true } : {}),
          ...(isFixed ? { fixed: true } : {}),
          ...(c.activated ? { activated: Math.floor(c.activated) } : {}),
          ...(c.expires ? { expires: Math.floor(c.expires) } : {}),
          max_devices: c.max_devices ?? 1,
          unbinds: c.unbinds ?? 0,
          bound: c.bound ?? 0,
          entitlements: c.entitlements || [],
          ...(c.note ? { note: c.note } : {})
        }
      }),
      null,
      2
    )
  }
  const headers = [
    '卡密',
    '状态',
    '卡种',
    '卡种名称',
    ...(showOwner ? ['归属账号'] : []),
    '有效期',
    '有效小时',
    '永久卡',
    '固定到期',
    '激活时间',
    '到期时间',
    '设备上限',
    '解绑次数',
    '已绑设备',
    '备注',
    'ID'
  ]
  return buildCsv(
    headers,
    cards.map((c) => {
      const isPermanent = Boolean(c.permanent || (!c.hours && !c.days && !c.expires))
      const isFixed = Boolean(c.expires && !c.hours && !c.days)
      const hours = c.hours ?? (c.days ? c.days * 24 : '')
      return [
        c.key,
        LICENSE_STATUS_META[c.status]?.label || c.status,
        c.card_type_id || '',
        c.card_type_name || '',
        ...(showOwner ? [c.owner || ''] : []),
        formatLicenseExpiry(c),
        hours,
        isPermanent ? 'true' : '',
        isFixed ? 'true' : '',
        c.activated ? Math.floor(c.activated) : '',
        c.expires ? Math.floor(c.expires) : '',
        c.max_devices ?? 1,
        c.unbinds ?? 0,
        c.bound ?? 0,
        c.note || '',
        c.id
      ]
    })
  )
}

export function LicenseToolbar({
  tab,
  showOwner,
  search,
  ownerFilter,
  statusFilter,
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
  onCardTypeChange,
  onTypeSearchChange,
  onExport,
  onOpenIssue,
  onOpenCreateType
}: {
  tab: 'list' | 'types'
  showOwner: boolean
  search: string
  ownerFilter: string
  statusFilter: string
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
  onCardTypeChange: (v: string) => void
  onTypeSearchChange: (v: string) => void
  onExport: (scope: 'selected' | 'all', format: LicenseExportFormat) => void
  onOpenIssue: () => void
  onOpenCreateType: () => void
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Tabs value={tab} onValueChange={onTabChange}>
          <TabsList>
            <TabsTrigger value="list">卡密列表</TabsTrigger>
            <TabsTrigger value="types">卡种管理</TabsTrigger>
          </TabsList>
        </Tabs>

        {tab === 'list' ? (
          <>
            <InputGroup className="w-48">
              <InputGroupAddon align="inline-start">
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="搜索卡密、卡种或备注"
              />
            </InputGroup>
            {showOwner && (
              <Input
                value={ownerFilter}
                onChange={(e) => onOwnerChange(e.target.value)}
                placeholder="归属账号"
                aria-label="筛选归属账号"
                className="w-32 font-mono text-xs"
              />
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
          <InputGroup className="w-56">
            <InputGroupAddon align="inline-start">
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              value={typeSearch}
              onChange={(e) => onTypeSearchChange(e.target.value)}
              placeholder="搜索卡种名称、前缀或备注"
            />
          </InputGroup>
        )}
      </div>

      {tab === 'list' ? (
        <div className="flex items-center gap-1.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" disabled={exporting || itemCount === 0}>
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
  )
}

export function LicenseBatchBar({
  selectedIds,
  onBatchEdit,
  onRunImmediate,
  onRequestConfirm
}: {
  selectedIds: string[]
  onBatchEdit: () => void
  onRunImmediate: (action: string, ids: string[], msg: string) => void
  onRequestConfirm: (spec: BatchConfirmSpec) => void
}) {
  if (selectedIds.length === 0) return null
  const count = selectedIds.length

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-1.5">
      <span className="text-xs font-medium tabular-nums">已选 {count} 张</span>
      <div className="flex flex-wrap items-center gap-1">
        <Button size="xs" variant="ghost" onClick={onBatchEdit}>
          <Edit3 data-icon="inline-start" />
          批量编辑 / 续期
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            onRequestConfirm({
              action: 'freeze',
              label: '冻结',
              ids: selectedIds,
              description: `冻结选中的 ${count} 张卡密？`
            })
          }
        >
          <Snowflake data-icon="inline-start" />
          冻结
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => onRunImmediate('thaw', selectedIds, '已解冻')}
        >
          <Sun data-icon="inline-start" />
          解冻
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            onRequestConfirm({
              action: 'ban',
              label: '封禁',
              ids: selectedIds,
              danger: true,
              description: `封禁选中的 ${count} 张卡密并断开会话？`
            })
          }
        >
          <Ban data-icon="inline-start" />
          封禁
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => onRunImmediate('unban', selectedIds, '已解封')}
        >
          <Check data-icon="inline-start" />
          解封
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            onRequestConfirm({
              action: 'unbind',
              label: '解绑',
              ids: selectedIds,
              description: `解除选中 ${count} 张卡密的全部设备并断开会话？`
            })
          }
        >
          <Unlink data-icon="inline-start" />
          解绑
        </Button>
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
