import { useState } from 'react'
import { ArrowRight, Edit3, Plus, Server, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle
} from '@/components/ui/item'
import { Spinner } from '@/components/ui/spinner'
import { ServerFormDialog } from '@/components/dialogs/ServerFormDialog'
import {
  getApiErrorMessage,
  hasSavedCredentialFor,
  normalizeServerUrl,
  serverAccountKey
} from '@/lib/api'
import { loginWithSavedAccount } from '@/lib/accountAuth'
import { useAppStore } from '@/store/useAppStore'
import type { SavedServer } from '@shared/types'

export function ServersTab() {
  const {
    serverUrl,
    currentUser,
    preferences,
    savedCredentialKeys,
    completeLogin,
    removeSavedServer,
    forgetServerCredentials,
    closeSettings,
    runWithDraftGuard
  } = useAppStore(
    useShallow((s) => ({
      serverUrl: s.serverUrl,
      currentUser: s.currentUser,
      preferences: s.preferences,
      savedCredentialKeys: s.savedCredentialKeys,
      completeLogin: s.completeLogin,
      removeSavedServer: s.removeSavedServer,
      forgetServerCredentials: s.forgetServerCredentials,
      closeSettings: s.closeSettings,
      runWithDraftGuard: s.runWithDraftGuard
    }))
  )
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<SavedServer | null>(null)
  const [switchingKey, setSwitchingKey] = useState<string | null>(null)

  const currentAccountKey = serverAccountKey(serverUrl, currentUser?.username)

  const handleSwitch = async (srv: SavedServer) => {
    const acctKey = serverAccountKey(srv.url, srv.username)
    setSwitchingKey(acctKey)
    try {
      const result = await loginWithSavedAccount(srv)
      if (result.missing) {
        setEditing(srv)
        setDialogOpen(true)
        return
      }
      const { normalized, cred, desc, session, apps } = result
      await completeLogin({
        serverUrl: normalized,
        serverName: srv.name || desc.brand,
        token: session.token,
        user: session.user,
        brand: desc.brand,
        apps,
        saveCreds: cred
      })
      closeSettings()
      toast.success(`已切换至 ${session.user.username} · ${srv.name || desc.brand}`)
    } catch (err) {
      toast.error(getApiErrorMessage(err, '切换失败'))
    } finally {
      setSwitchingKey(null)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 pr-10">
        <h2 className="text-sm font-semibold">服务器账户</h2>
        <Button
          size="xs"
          onClick={() => {
            setEditing(null)
            setDialogOpen(true)
          }}
        >
          <Plus data-icon="inline-start" />
          添加账户
        </Button>
      </div>

      {preferences.servers.length === 0 ? (
        <Empty className="border py-10">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Server />
            </EmptyMedia>
            <EmptyTitle>暂无已保存账户</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <ItemGroup className="gap-2">
          {preferences.servers.map((srv) => {
            const norm = normalizeServerUrl(srv.url)
            const acctKey = serverAccountKey(norm, srv.username)
            const isCurrent = acctKey === currentAccountKey
            const hasCred = hasSavedCredentialFor(savedCredentialKeys, norm, srv.username)
            return (
              <Item key={acctKey} variant="outline" size="sm">
                <ItemContent className="min-w-0">
                  <ItemTitle className="w-full">
                    <span className="truncate">{srv.username || srv.name || '管理员'}</span>
                    {(srv.name || srv.brand) && (
                      <span className="truncate text-xs font-normal text-muted-foreground">
                        · {srv.name || srv.brand}
                      </span>
                    )}
                    {isCurrent && <Badge>当前</Badge>}
                  </ItemTitle>
                  <ItemDescription className="truncate font-mono text-xs">{norm}</ItemDescription>
                </ItemContent>

                <ItemActions className="shrink-0 gap-1">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="编辑"
                    onClick={() => {
                      setEditing(srv)
                      setDialogOpen(true)
                    }}
                  >
                    <Edit3 />
                  </Button>
                  {hasCred && (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        void forgetServerCredentials(srv.url, srv.username).then(() =>
                          toast.success('已清除密码')
                        )
                      }
                    >
                      忘密
                    </Button>
                  )}
                  {!isCurrent && (
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={switchingKey === acctKey}
                      onClick={() =>
                        runWithDraftGuard(`切换到 ${srv.name || srv.username || srv.url}`, () => {
                          void handleSwitch(srv)
                        })
                      }
                    >
                      {switchingKey === acctKey && <Spinner data-icon="inline-start" />}
                      切换
                      <ArrowRight data-icon="inline-end" />
                    </Button>
                  )}
                  {!isCurrent && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="text-destructive hover:text-destructive"
                      aria-label="移除"
                      onClick={() => void removeSavedServer(srv.url, srv.username)}
                    >
                      <Trash2 />
                    </Button>
                  )}
                </ItemActions>
              </Item>
            )
          })}
        </ItemGroup>
      )}

      <ServerFormDialog open={dialogOpen} editing={editing} onOpenChange={setDialogOpen} />
    </div>
  )
}
