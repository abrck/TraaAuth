import { Pencil, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { FieldSeparator } from '@/components/ui/field'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle
} from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Spinner } from '@/components/ui/spinner'
import { hasSavedCredentialFor, normalizeServerUrl, serverAccountKey } from '@/lib/api'
import type { SavedServer } from '@shared/types'

function accountAvatarChar(srv: SavedServer): string {
  const source = (srv.username || srv.name || srv.brand || srv.url).trim()
  return source.charAt(0).toUpperCase() || 'A'
}

export function AccountPicker({
  accounts,
  savedCredentialKeys,
  quickEnteringKey,
  onQuickLogin,
  onEdit,
  onRemove,
  onUseOther
}: {
  accounts: SavedServer[]
  savedCredentialKeys: string[]
  quickEnteringKey: string | null
  onQuickLogin: (srv: SavedServer) => void
  onEdit: (srv: SavedServer) => void
  onRemove: (srv: SavedServer) => Promise<void>
  onUseOther: () => void
}) {
  return (
    <div className="flex flex-col gap-4">
      <ScrollArea className={accounts.length > 4 ? 'max-h-[260px] pr-1' : undefined}>
        <ItemGroup className="gap-2">
          {accounts.map((srv) => {
            const norm = normalizeServerUrl(srv.url)
            const acctKey = serverAccountKey(norm, srv.username)
            const displayUser = srv.username || srv.name || '管理员'
            const serverLabel = srv.name || srv.brand
            const isBusy = quickEnteringKey === acctKey
            const hasCred = hasSavedCredentialFor(savedCredentialKeys, norm, srv.username)

            return (
              <ContextMenu key={acctKey}>
                <ContextMenuTrigger asChild>
                  <Item
                    variant="outline"
                    size="sm"
                    className="group flex-nowrap bg-card hover:bg-accent/50"
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={Boolean(quickEnteringKey)}
                      onClick={() => onQuickLogin(srv)}
                      className="h-auto min-w-0 flex-1 justify-start gap-3 p-0 text-left font-normal hover:bg-transparent"
                    >
                      <ItemMedia>
                        <Avatar>
                          <AvatarFallback>
                            {isBusy ? <Spinner /> : accountAvatarChar(srv)}
                          </AvatarFallback>
                        </Avatar>
                      </ItemMedia>
                      <ItemContent className="min-w-0">
                        <ItemTitle className="w-full">
                          <span className="truncate">{displayUser}</span>
                          {serverLabel && (
                            <span className="truncate text-xs font-normal text-muted-foreground">
                              · {serverLabel}
                            </span>
                          )}
                          {!hasCred && <Badge variant="secondary">需密码</Badge>}
                        </ItemTitle>
                        <ItemDescription className="truncate font-mono text-xs">
                          {norm}
                        </ItemDescription>
                      </ItemContent>
                    </Button>

                    <ItemActions className="shrink-0 gap-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`编辑 ${displayUser}`}
                        title="编辑"
                        disabled={Boolean(quickEnteringKey)}
                        className="text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
                        onClick={(e) => {
                          e.stopPropagation()
                          onEdit(srv)
                        }}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`移除 ${displayUser}`}
                        title="移除"
                        disabled={Boolean(quickEnteringKey)}
                        className="text-muted-foreground opacity-60 transition-opacity hover:text-foreground group-hover:opacity-100"
                        onClick={(e) => {
                          e.stopPropagation()
                          void onRemove(srv).then(() => toast.success('已移除'))
                        }}
                      >
                        <X />
                      </Button>
                    </ItemActions>
                  </Item>
                </ContextMenuTrigger>

                <ContextMenuContent className="w-36">
                  <ContextMenuGroup>
                    <ContextMenuItem onSelect={() => onQuickLogin(srv)}>登录</ContextMenuItem>
                    <ContextMenuItem onSelect={() => onEdit(srv)}>
                      <Pencil />
                      编辑
                    </ContextMenuItem>
                  </ContextMenuGroup>
                  <ContextMenuSeparator />
                  <ContextMenuGroup>
                    <ContextMenuItem
                      variant="destructive"
                      onSelect={() => void onRemove(srv).then(() => toast.success('已移除'))}
                    >
                      <Trash2 />
                      移除
                    </ContextMenuItem>
                  </ContextMenuGroup>
                </ContextMenuContent>
              </ContextMenu>
            )
          })}
        </ItemGroup>
      </ScrollArea>

      <FieldSeparator>或</FieldSeparator>

      <Button
        type="button"
        variant="outline"
        size="lg"
        disabled={Boolean(quickEnteringKey)}
        onClick={onUseOther}
        className="w-full"
      >
        使用其他账户
      </Button>
    </div>
  )
}
