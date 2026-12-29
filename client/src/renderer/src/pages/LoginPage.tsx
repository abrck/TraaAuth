import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, Pencil, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import logoUrl from '@assets/traaauth.svg'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { Field, FieldGroup, FieldLabel, FieldSeparator } from '@/components/ui/field'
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
import { Spinner } from '@/components/ui/spinner'
import {
  ApiError,
  fetchLoginDescriptor,
  hasSavedCredentialFor,
  loadSavedCredentials,
  normalizeServerUrl,
  serverAccountKey
} from '@/lib/api'
import { authenticateAccount, authenticateAndListSoftware } from '@/lib/accountAuth'
import { useLatestRequest } from '@/lib/useLatestRequest'
import { useAppStore } from '@/store/useAppStore'
import type { SavedServer } from '@shared/types'

function accountAvatarChar(srv: SavedServer): string {
  const source = (srv.username || srv.name || srv.brand || srv.url).trim()
  return source.charAt(0).toUpperCase() || 'A'
}

type LoginView = 'picker' | 'login' | 'edit'

export function LoginPage() {
  const {
    isWebMode,
    startupServerUrl,
    brand: initialBrand,
    webNeedsSetup,
    autoLoginError,
    canRememberCreds,
    savedCredUrls,
    preferences,
    completeLogin,
    saveServerRecord,
    removeSavedServer,
    clearAutoLoginError
  } = useAppStore()

  const sortedAccounts = useMemo(() => {
    return [...preferences.servers].sort(
      (a, b) => (b.lastConnectedAt || 0) - (a.lastConnectedAt || 0)
    )
  }, [preferences.servers])

  const [view, setView] = useState<LoginView>(() => {
    if (isWebMode || startupServerUrl) return 'login'
    return sortedAccounts.length > 0 ? 'picker' : 'login'
  })
  const [editingTarget, setEditingTarget] = useState<SavedServer | null>(null)

  const [name, setName] = useState('')
  const [url, setUrl] = useState<string>(() =>
    !isWebMode && startupServerUrl ? normalizeServerUrl(startupServerUrl) : ''
  )
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [detectedBrand, setDetectedBrand] = useState(initialBrand || 'TraaAuth')
  const [needsSetup, setNeedsSetup] = useState(webNeedsSetup)
  const [error, setError] = useState<string | null>(autoLoginError)
  const [submitting, setSubmitting] = useState(false)
  const [quickEnteringKey, setQuickEnteringKey] = useState<string | null>(null)
  const editSeqRef = useRef(0)

  const probeGuard = useLatestRequest()

  useEffect(() => {
    if (autoLoginError) setError(autoLoginError)
  }, [autoLoginError])

  useEffect(() => {
    if (isWebMode) {
      setView('login')
      setNeedsSetup(webNeedsSetup)
      setDetectedBrand(initialBrand || 'TraaAuth')
    }
  }, [isWebMode, webNeedsSetup, initialBrand])

  useEffect(() => {
    if (!isWebMode && sortedAccounts.length === 0 && view === 'picker') {
      setView('login')
    }
  }, [isWebMode, sortedAccounts.length, view])

  const probeServer = useCallback(
    async (rawUrl: string) => {
      const normalized = normalizeServerUrl(rawUrl)
      if (!normalized) {
        setNeedsSetup(false)
        return
      }
      const seq = probeGuard.nextToken()
      try {
        const desc = await fetchLoginDescriptor(normalized)
        if (!probeGuard.isLatest(seq)) return
        setDetectedBrand(desc.brand || 'TraaAuth')
        setNeedsSetup(Boolean(desc.needs_setup))
      } catch {
        if (!probeGuard.isLatest(seq)) return
        setNeedsSetup(false)
      }
    },
    [probeGuard]
  )

  useEffect(() => {
    if (isWebMode || view === 'picker') return
    const trimmed = url.trim()
    if (!trimmed) {
      setNeedsSetup(false)
      return
    }
    const timer = window.setTimeout(() => void probeServer(trimmed), 320)
    return () => window.clearTimeout(timer)
  }, [isWebMode, view, url, probeServer])

  const openNewLoginView = (prefill?: SavedServer) => {
    editSeqRef.current += 1
    setError(null)
    clearAutoLoginError()
    setEditingTarget(null)
    setName(prefill?.name || '')
    setUrl(prefill ? normalizeServerUrl(prefill.url) : '')
    setUsername(prefill?.username || '')
    setPassword('')
    setConfirmPassword('')
    setNeedsSetup(false)
    setView('login')
  }

  const openEditView = (srv: SavedServer) => {
    const seq = ++editSeqRef.current
    setError(null)
    clearAutoLoginError()
    setEditingTarget(srv)
    setName(srv.name || srv.brand || '')
    setUrl(normalizeServerUrl(srv.url))
    setUsername(srv.username || '')
    setPassword('')
    setConfirmPassword('')
    setView('edit')
    void loadSavedCredentials(srv.url, srv.username).then((cred) => {
      if (editSeqRef.current !== seq) return
      if (cred) {
        setUsername((curr) => curr || cred.username)
        setPassword(cred.password)
      }
    })
  }

  const backToPicker = () => {
    editSeqRef.current += 1
    setError(null)
    clearAutoLoginError()
    setEditingTarget(null)
    setView('picker')
  }

  const handleQuickLogin = async (srv: SavedServer) => {
    if (quickEnteringKey) return
    const normalized = normalizeServerUrl(srv.url)
    const acctKey = serverAccountKey(normalized, srv.username)
    setError(null)
    clearAutoLoginError()

    const cred = await loadSavedCredentials(normalized, srv.username)
    if (!cred) {
      openNewLoginView(srv)
      return
    }

    setQuickEnteringKey(acctKey)
    try {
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
      toast.success(`欢迎回来，${session.user.username}`)
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '登录失败，请检查账号或密码'
      setError(msg)
      openNewLoginView(srv)
      setError(msg)
    } finally {
      setQuickEnteringKey(null)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const normalized = isWebMode ? '' : normalizeServerUrl(url)
    if (!isWebMode && !normalized) {
      setError('请填写地址')
      return
    }
    if (!username.trim()) {
      setError('请填写账号')
      return
    }
    if (!password) {
      setError('请填写密码')
      return
    }
    if (view === 'login' && needsSetup && password !== confirmPassword) {
      setError('两次输入的密码不一致')
      return
    }

    setSubmitting(true)
    setError(null)
    clearAutoLoginError()
    try {
      const brand = detectedBrand || 'TraaAuth'

      if (view === 'edit' && editingTarget) {
        const { desc, session } = await authenticateAccount(
          normalized,
          username.trim(),
          password
        )
        setDetectedBrand(desc.brand || brand)
        setNeedsSetup(Boolean(desc.needs_setup))
        const prevKey = serverAccountKey(editingTarget.url, editingTarget.username)
        await saveServerRecord(
          {
            url: normalized,
            name: name.trim() || desc.brand || brand,
            brand: desc.brand || brand,
            username: session.user.username,
            lastConnectedAt: editingTarget.lastConnectedAt ?? Date.now()
          },
          canRememberCreds ? { username: session.user.username, password } : undefined,
          prevKey
        )
        toast.success('已保存')
        backToPicker()
        return
      }

      const { desc, session, apps } = await authenticateAndListSoftware(
        normalized,
        username.trim(),
        password
      )
      const nextBrand = desc.brand || brand
      const isSetup = Boolean(desc.needs_setup)
      setDetectedBrand(nextBrand)
      setNeedsSetup(isSetup)

      const acctKey = !isWebMode ? serverAccountKey(normalized, session.user.username) : ''
      const matched = !isWebMode
        ? sortedAccounts.find((s) => serverAccountKey(s.url, s.username) === acctKey)
        : undefined

      await completeLogin({
        serverUrl: normalized,
        serverName: name.trim() || matched?.name || nextBrand,
        token: isWebMode ? '' : session.token,
        user: session.user,
        brand: nextBrand,
        apps,
        saveCreds:
          !isWebMode && canRememberCreds
            ? { username: session.user.username, password }
            : null
      })
      toast.success(isSetup ? '管理员已初始化' : `欢迎回来，${session.user.username}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '操作失败')
    } finally {
      setSubmitting(false)
    }
  }

  const heading =
    view === 'picker'
      ? '登录 TraaAuth'
      : view === 'edit'
        ? '编辑账户'
        : needsSetup
          ? '初始化管理员'
          : `登录 ${detectedBrand || 'TraaAuth'}`

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 pb-8 pt-2">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex flex-col items-center gap-1.5 text-center">
          <img src={logoUrl} alt="" className="mb-3 size-14 select-none" />
          <h1 className="text-2xl font-semibold tracking-tight">{heading}</h1>
          {view === 'picker' && <p className="text-sm text-muted-foreground">选择账户</p>}
        </div>

        {error && (
          <Alert variant="destructive" role="alert">
            <AlertCircle />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {view === 'picker' && !isWebMode ? (
          <div className="flex flex-col gap-4">
            <ScrollArea className={sortedAccounts.length > 4 ? 'max-h-[260px] pr-1' : undefined}>
              <ItemGroup className="gap-2">
                {sortedAccounts.map((srv) => {
                  const norm = normalizeServerUrl(srv.url)
                  const acctKey = serverAccountKey(norm, srv.username)
                  const displayUser = srv.username || srv.name || '管理员'
                  const serverLabel = srv.name || srv.brand
                  const isBusy = quickEnteringKey === acctKey
                  const hasCred = hasSavedCredentialFor(savedCredUrls, norm, srv.username)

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
                            onClick={() => void handleQuickLogin(srv)}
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
                                openEditView(srv)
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
                                void removeSavedServer(srv.url, srv.username).then(() =>
                                  toast.success('已移除')
                                )
                              }}
                            >
                              <X />
                            </Button>
                          </ItemActions>
                        </Item>
                      </ContextMenuTrigger>

                      <ContextMenuContent className="w-36">
                        <ContextMenuGroup>
                          <ContextMenuItem onSelect={() => void handleQuickLogin(srv)}>
                            登录
                          </ContextMenuItem>
                          <ContextMenuItem onSelect={() => openEditView(srv)}>
                            <Pencil />
                            编辑
                          </ContextMenuItem>
                        </ContextMenuGroup>
                        <ContextMenuSeparator />
                        <ContextMenuGroup>
                          <ContextMenuItem
                            variant="destructive"
                            onSelect={() =>
                              void removeSavedServer(srv.url, srv.username).then(() =>
                                toast.success('已移除')
                              )
                            }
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
              onClick={() => openNewLoginView()}
              className="w-full"
            >
              使用其他账户
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            <FieldGroup className="gap-4">
              {!isWebMode && (
                <>
                  <Field className="gap-1.5">
                    <FieldLabel htmlFor="login-name">名称</FieldLabel>
                    <Input
                      id="login-name"
                      autoFocus={view === 'edit'}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </Field>

                  <Field className="gap-1.5">
                    <FieldLabel htmlFor="login-url">地址</FieldLabel>
                    <Input
                      id="login-url"
                      autoFocus={view === 'login' && !url}
                      value={url}
                      onChange={(e) => {
                        setUrl(e.target.value)
                        setError(null)
                        clearAutoLoginError()
                      }}
                      autoComplete="url"
                      className="font-mono"
                    />
                  </Field>
                </>
              )}

              <Field className="gap-1.5">
                <FieldLabel htmlFor="login-user">账号</FieldLabel>
                <Input
                  id="login-user"
                  autoFocus={isWebMode || (view === 'login' && Boolean(url))}
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value)
                    setError(null)
                    clearAutoLoginError()
                  }}
                  autoComplete="username"
                />
              </Field>

              <Field className="gap-1.5">
                <FieldLabel htmlFor="login-pass">密码</FieldLabel>
                <Input
                  id="login-pass"
                  type="password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value)
                    setError(null)
                    clearAutoLoginError()
                  }}
                  autoComplete={needsSetup ? 'new-password' : 'current-password'}
                />
              </Field>

              {view === 'login' && needsSetup && (
                <Field className="gap-1.5">
                  <FieldLabel htmlFor="login-confirm">确认密码</FieldLabel>
                  <Input
                    id="login-confirm"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value)
                      setError(null)
                    }}
                    autoComplete="new-password"
                  />
                </Field>
              )}

              <Button type="submit" size="lg" className="mt-1 w-full" disabled={submitting}>
                {submitting && <Spinner data-icon="inline-start" />}
                {view === 'edit' ? '保存' : needsSetup ? '初始化并登录' : '继续'}
              </Button>

              {!isWebMode && sortedAccounts.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={submitting}
                  onClick={backToPicker}
                  className="w-full text-muted-foreground"
                >
                  <ArrowLeft data-icon="inline-start" />
                  返回账户列表
                </Button>
              )}
            </FieldGroup>
          </form>
        )}
      </div>
    </div>
  )
}
