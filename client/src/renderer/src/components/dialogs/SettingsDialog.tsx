import React, { useState } from 'react'
import {
  Activity,
  ArrowRight,
  Database,
  Edit3,
  Info,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  Plus,
  Server,
  Shield,
  SlidersHorizontal,
  Sun,
  Trash2,
  User
} from 'lucide-react'
import { cn } from 'cn'
import { toast } from 'sonner'
import logoUrl from '@assets/traaauth.svg'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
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
import { Separator } from '@/components/ui/separator'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ServerFormDialog } from '@/components/dialogs/ServerFormDialog'
import { LogsTab, MembersTab, SchemaTab } from '@/components/dialogs/SettingsSystemTabs'
import {
  ApiError,
  changeMyPassword,
  hasSavedCredentialFor,
  loadSavedCredentials,
  normalizeServerUrl,
  serverAccountKey
} from '@/lib/api'
import { authenticateAndListSoftware } from '@/lib/accountAuth'
import { isOwnerUser, useAppStore, type SettingsTabId } from '@/store/useAppStore'
import type { SavedServer, ThemePreference } from '@shared/types'

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; icon: React.ReactNode }> = [
  { value: 'system', label: '跟随系统', icon: <Monitor /> },
  { value: 'light', label: '浅色', icon: <Sun /> },
  { value: 'dark', label: '深色', icon: <Moon /> }
]

function GeneralTab() {
  const { preferences, updatePreferences } = useAppStore()

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-sm font-semibold">通用</h2>
        <p className="text-xs text-muted-foreground">外观与偏好设置</p>
      </div>

      <Item variant="outline">
        <ItemContent>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldTitle id="theme-setting-label">颜色主题</FieldTitle>
              <FieldDescription>默认跟随系统，也可手动固定浅色或深色</FieldDescription>
            </FieldContent>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              aria-labelledby="theme-setting-label"
              value={preferences.theme}
              onValueChange={(value) => {
                if (value === 'system' || value === 'light' || value === 'dark') {
                  void updatePreferences({ theme: value })
                }
              }}
            >
              {THEME_OPTIONS.map((opt) => (
                <ToggleGroupItem key={opt.value} value={opt.value} className="gap-1.5 text-xs">
                  {opt.icon}
                  {opt.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
        </ItemContent>
      </Item>
    </div>
  )
}

function AccountTab({ onRequestDisconnect }: { onRequestDisconnect: () => void }) {
  const { currentUser, getCallOptions, closeSettings } = useAppStore()
  const [curPwd, setCurPwd] = useState('')
  const [nextPwd, setNextPwd] = useState('')
  const [confirmPwd, setConfirmPwd] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleChangePwd = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!curPwd || !nextPwd) {
      setError('请填写当前密码和新密码')
      return
    }
    if (nextPwd !== confirmPwd) {
      setError('两次输入的新密码不一致')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await changeMyPassword(getCallOptions(), curPwd, nextPwd)
      toast.success('密码已修改')
      setCurPwd('')
      setNextPwd('')
      setConfirmPwd('')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '修改失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-semibold">我的账户</h2>
          <p className="text-xs text-muted-foreground">当前登录身份与密码安全</p>
        </div>
        <Button
          size="xs"
          variant="destructive"
          onClick={() => {
            closeSettings()
            onRequestDisconnect()
          }}
        >
          <LogOut data-icon="inline-start" />
          退出登录
        </Button>
      </div>

      <Item variant="outline">
        <ItemMedia>
          <Avatar>
            <AvatarFallback>{(currentUser?.username || 'A').charAt(0).toUpperCase()}</AvatarFallback>
          </Avatar>
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{currentUser?.username || '—'}</ItemTitle>
          <ItemDescription>
            {currentUser?.role === 'owner' ? '超级管理员 · 拥有全部权限' : '成员账号 · 受限权限'}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Badge variant={currentUser?.role === 'owner' ? 'default' : 'secondary'}>
            {currentUser?.role === 'owner' ? 'Owner' : 'Member'}
          </Badge>
        </ItemActions>
      </Item>

      <Separator />

      <form onSubmit={handleChangePwd} className="max-w-sm">
        <FieldGroup className="gap-4">
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <KeyRound className="size-4 text-muted-foreground" />
            修改登录密码
          </div>
          <Field data-invalid={Boolean(error) || undefined}>
            <FieldLabel htmlFor="acc-cur-pwd">当前密码</FieldLabel>
            <Input
              id="acc-cur-pwd"
              type="password"
              aria-invalid={Boolean(error) || undefined}
              value={curPwd}
              onChange={(e) => {
                setCurPwd(e.target.value)
                setError(null)
              }}
            />
          </Field>
          <Field data-invalid={Boolean(error) || undefined}>
            <FieldLabel htmlFor="acc-next-pwd">新密码</FieldLabel>
            <Input
              id="acc-next-pwd"
              type="password"
              aria-invalid={Boolean(error) || undefined}
              value={nextPwd}
              onChange={(e) => {
                setNextPwd(e.target.value)
                setError(null)
              }}
            />
          </Field>
          <Field data-invalid={Boolean(error) || undefined}>
            <FieldLabel htmlFor="acc-confirm-pwd">确认新密码</FieldLabel>
            <Input
              id="acc-confirm-pwd"
              type="password"
              aria-invalid={Boolean(error) || undefined}
              value={confirmPwd}
              onChange={(e) => {
                setConfirmPwd(e.target.value)
                setError(null)
              }}
            />
            {error && <FieldError>{error}</FieldError>}
          </Field>
          <div>
            <Button type="submit" size="sm" disabled={saving}>
              {saving && <Spinner data-icon="inline-start" />}
              更新密码
            </Button>
          </div>
        </FieldGroup>
      </form>
    </div>
  )
}

function ServersTab() {
  const {
    serverUrl,
    currentUser,
    preferences,
    savedCredUrls,
    completeLogin,
    removeSavedServer,
    forgetServerCredentials,
    closeSettings,
    runWithDraftGuard
  } = useAppStore()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<SavedServer | null>(null)
  const [switchingKey, setSwitchingKey] = useState<string | null>(null)

  const currentAccountKey = serverAccountKey(serverUrl, currentUser?.username)

  const handleSwitch = async (srv: SavedServer) => {
    const normalized = normalizeServerUrl(srv.url)
    const acctKey = serverAccountKey(normalized, srv.username)
    setSwitchingKey(acctKey)
    try {
      const cred = await loadSavedCredentials(normalized, srv.username)
      if (!cred) {
        setEditing(srv)
        setDialogOpen(true)
        return
      }
      const { desc, session, apps } = await authenticateAndListSoftware(
        normalized,
        cred.username,
        cred.password
      )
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
      toast.error(err instanceof ApiError ? err.message : '切换失败')
    } finally {
      setSwitchingKey(null)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-semibold">服务器账户</h2>
          <p className="text-xs text-muted-foreground">
            管理本地加密保存的多台服务器与管理员账户
          </p>
        </div>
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
            <EmptyDescription>添加服务器账户后可在此快速切换连接</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ItemGroup className="gap-2">
          {preferences.servers.map((srv) => {
            const norm = normalizeServerUrl(srv.url)
            const acctKey = serverAccountKey(norm, srv.username)
            const isCurrent = acctKey === currentAccountKey
            const hasCred = hasSavedCredentialFor(savedCredUrls, norm, srv.username)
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

function AboutTab() {
  const { brand, appVersion, serverDisplayName, serverUrl, currentUser } = useAppStore()
  const rows: Array<[string, string]> = [
    ['当前服务器', serverDisplayName || serverUrl || '同源服务'],
    ...(serverUrl ? ([['管理地址', serverUrl]] as Array<[string, string]>) : []),
    ['当前账户', currentUser?.username || '—'],
    ['协议版本', 'traaauth/2']
  ]
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <img src={logoUrl} alt="" className="size-10" />
        <div className="flex flex-col gap-0.5">
          <div className="flex items-baseline gap-2">
            <h2 className="text-base font-semibold">{brand || 'TraaAuth'}</h2>
            <span className="font-mono text-xs text-muted-foreground">v{appVersion}</span>
          </div>
          <p className="text-xs text-muted-foreground">可编辑、动态生效的在线软件授权系统</p>
        </div>
      </div>

      <div className="flex flex-col divide-y rounded-2xl border text-xs">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-center justify-between gap-4 px-4 py-3">
            <span className="text-muted-foreground">{k}</span>
            <span className="truncate font-mono">{v}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function SettingsDialog({ onRequestDisconnect }: { onRequestDisconnect: () => void }) {
  const {
    isWebMode,
    currentUser,
    settingsDialogOpen,
    settingsTab,
    openSettings,
    closeSettings
  } = useAppStore()

  const owner = isOwnerUser(currentUser)

  const navItems: Array<{ id: SettingsTabId; label: string; icon: React.ReactNode }> = [
    { id: 'general', label: '通用', icon: <SlidersHorizontal data-icon="inline-start" /> },
    { id: 'account', label: '我的账户', icon: <User data-icon="inline-start" /> },
    ...(owner
      ? [
          {
            id: 'members' as const,
            label: '成员与权限',
            icon: <Shield data-icon="inline-start" />
          }
        ]
      : []),
    ...(!isWebMode
      ? [
          {
            id: 'servers' as const,
            label: '服务器账户',
            icon: <Server data-icon="inline-start" />
          }
        ]
      : []),
    ...(owner
      ? [
          { id: 'logs' as const, label: '运行日志', icon: <Activity data-icon="inline-start" /> },
          {
            id: 'schema' as const,
            label: '数据库结构',
            icon: <Database data-icon="inline-start" />
          }
        ]
      : []),
    { id: 'about', label: '关于', icon: <Info data-icon="inline-start" /> }
  ]

  const effectiveTab = navItems.some((n) => n.id === settingsTab) ? settingsTab : 'general'
  const isFullHeightTab = effectiveTab === 'logs' || effectiveTab === 'schema'

  return (
    <Dialog
      open={settingsDialogOpen}
      onOpenChange={(open) => {
        if (!open) closeSettings()
      }}
    >
      <DialogContent className="flex h-[600px] max-h-[85vh] max-w-[860px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[860px]">
        <DialogTitle className="sr-only">设置</DialogTitle>
        <DialogDescription className="sr-only">系统设置、权限管理与诊断工具</DialogDescription>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <nav className="flex w-48 shrink-0 flex-col border-r bg-sidebar/60 p-3">
            <div className="px-2.5 pb-2.5 text-sm font-semibold text-foreground">设置</div>
            <div className="flex flex-col gap-1 overflow-y-auto">
              {navItems.map((item) => {
                const active = effectiveTab === item.id
                return (
                  <Button
                    key={item.id}
                    type="button"
                    variant={active ? 'secondary' : 'ghost'}
                    size="sm"
                    onClick={() => openSettings(item.id)}
                    className={cn(
                      'w-full justify-start',
                      active ? 'font-medium' : 'font-normal text-muted-foreground'
                    )}
                  >
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </Button>
                )
              })}
            </div>
          </nav>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {isFullHeightTab ? (
              <div className="flex min-h-0 flex-1 flex-col p-6">
                {effectiveTab === 'logs' && <LogsTab />}
                {effectiveTab === 'schema' && <SchemaTab />}
              </div>
            ) : (
              <ScrollArea className="min-h-0 flex-1">
                <div className="p-6">
                  {effectiveTab === 'general' && <GeneralTab />}
                  {effectiveTab === 'account' && (
                    <AccountTab onRequestDisconnect={onRequestDisconnect} />
                  )}
                  {effectiveTab === 'members' && owner && <MembersTab />}
                  {effectiveTab === 'servers' && !isWebMode && <ServersTab />}
                  {effectiveTab === 'about' && <AboutTab />}
                </div>
              </ScrollArea>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
