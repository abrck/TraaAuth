import React from 'react'
import { Copy } from 'lucide-react'
import {
  Badge,
  Button,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
  ScrollArea,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  useTraa
} from '@traa/ui'
import {
  formatDeviceLimit,
  formatLicenseExpiry,
  formatUnixTime,
  isPasswordAuthEnabled,
  LICENSE_STATUS_META,
  type LicenseRecord
} from '../lib/format'

export function LicenseDetailDrawer({
  card,
  onClose,
  onEdit,
  onQuickAction
}: {
  card: LicenseRecord | null
  onClose: () => void
  onEdit: (card: LicenseRecord) => void
  onQuickAction: (action: 'freeze' | 'thaw' | 'ban' | 'unban', card: LicenseRecord) => void
}) {
  const traa = useTraa()
  const showOwner = isPasswordAuthEnabled(traa.software?.settings)
  const statusMeta = card
    ? LICENSE_STATUS_META[card.status] || { label: card.status, variant: 'outline' as const }
    : null

  return (
    <Sheet open={Boolean(card)} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="sm:max-w-[460px]">
        <SheetHeader>
          <SheetTitle>卡密详情</SheetTitle>
          {card && <SheetDescription className="font-mono text-xs">{card.id}</SheetDescription>}
        </SheetHeader>

        {card && statusMeta && (
          <ScrollArea className="min-h-0 flex-1">
            <div className="flex flex-col gap-4 px-4 pb-6">
              <Item variant="muted" size="sm">
                <ItemContent>
                  <ItemDescription>卡密</ItemDescription>
                  <ItemTitle className="break-all font-mono text-sm font-semibold">
                    {card.key}
                  </ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={async () => {
                      if (await traa.copy(card.key)) void traa.toast('已复制', 'success')
                    }}
                  >
                    <Copy data-icon="inline-start" />
                    复制
                  </Button>
                </ItemActions>
              </Item>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="flex flex-col gap-1 rounded-md border p-2.5">
                  <span className="text-muted-foreground">状态</span>
                  <div>
                    <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                  </div>
                </div>
                <div className="flex flex-col gap-1 rounded-md border p-2.5">
                  <span className="text-muted-foreground">所属卡种</span>
                  <span className="font-medium">
                    {card.card_type_name
                      ? `${card.card_type_name}${card.card_type_disabled ? '（已停用）' : ''}`
                      : '—'}
                  </span>
                </div>
                {showOwner && (
                  <div className="flex flex-col gap-1 rounded-md border p-2.5">
                    <span className="text-muted-foreground">归属账号</span>
                    <div>
                      {card.owner ? (
                        <Button
                          variant="link"
                          size="xs"
                          className="h-auto p-0 font-mono text-xs text-foreground"
                          onClick={() => {
                            onClose()
                            void traa.navigate('users', { search: card.owner! })
                          }}
                        >
                          {card.owner}
                        </Button>
                      ) : (
                        <span className="font-medium text-muted-foreground">未归属</span>
                      )}
                    </div>
                  </div>
                )}
                {[
                  ['创建时间', formatUnixTime(card.created)],
                  ['激活时间', formatUnixTime(card.activated)],
                  ['到期时间', formatLicenseExpiry(card)],
                  [
                    '设备绑定',
                    card.max_devices === 0
                      ? '不限设备'
                      : `${card.bound ?? 0} / ${formatDeviceLimit(card.max_devices)}`
                  ],
                  ['当前在线', `${card.sessions ?? 0} 个会话`],
                  ['自助解绑', `${card.unbinds ?? 0} 次`],
                  ...(card.renewed_into ? [['续期至目标卡', card.renewed_into]] : []),
                  ...(card.redeemed_by
                    ? [
                        [
                          '续期操作账号',
                          `${card.redeemed_by}${card.redeemed_at ? ` (${formatUnixTime(card.redeemed_at)})` : ''}`
                        ]
                      ]
                    : []),
                  ['备注', card.note || '—']
                ].map(([k, v]) => (
                  <div key={k} className="flex flex-col gap-0.5 rounded-md border p-2.5">
                    <span className="text-muted-foreground">{k}</span>
                    <span className="break-all font-medium">{v}</span>
                  </div>
                ))}
              </div>

              {Array.isArray(card.entitlements) && card.entitlements.length > 0 && (
                <div className="flex flex-col gap-1.5 rounded-md border p-2.5 text-xs">
                  <span className="text-muted-foreground">功能权益（继承自所属卡种）</span>
                  <div className="flex flex-wrap gap-1.5">
                    {card.entitlements.map((ent) => (
                      <Badge key={ent} variant="secondary" className="font-mono text-[11px]">
                        {ent}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}

              {card.metadata && Object.keys(card.metadata).length > 0 && (
                <div className="flex flex-col gap-1 rounded-md border p-2.5 text-xs">
                  <span className="text-muted-foreground">扩展元数据</span>
                  <pre className="overflow-x-auto font-mono text-[11px]">
                    {JSON.stringify(card.metadata, null, 2)}
                  </pre>
                </div>
              )}

              {card.unbind_effect && (
                <div className="flex flex-col gap-0.5 rounded-md border bg-muted/30 p-2.5 text-xs">
                  <span className="text-muted-foreground">解绑后影响</span>
                  <span>{card.unbind_effect}</span>
                </div>
              )}

              <Separator />

              <div className="flex flex-wrap gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    onClose()
                    void traa.navigate('sessions', { license: card.id })
                  }}
                >
                  查看会话
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    onClose()
                    void traa.navigate('devices', { license: card.id })
                  }}
                >
                  查看设备
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    onClose()
                    void traa.navigate('audit', { license: card.id })
                  }}
                >
                  查看操作记录
                </Button>
              </div>

              <Separator />

              <div className="flex flex-wrap gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    onClose()
                    onEdit(card)
                  }}
                >
                  编辑
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    onClose()
                    onQuickAction(card.status === 'frozen' ? 'thaw' : 'freeze', card)
                  }}
                >
                  {card.status === 'frozen' ? '解冻' : '冻结'}
                </Button>
                <Button
                  size="xs"
                  variant={card.status === 'banned' ? 'outline' : 'destructive'}
                  onClick={() => {
                    onClose()
                    onQuickAction(card.status === 'banned' ? 'unban' : 'ban', card)
                  }}
                >
                  {card.status === 'banned' ? '解封' : '封禁'}
                </Button>
              </div>
            </div>
          </ScrollArea>
        )}
      </SheetContent>
    </Sheet>
  )
}
