import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft } from 'lucide-react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import logoUrl from '@assets/traaauth.svg'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import {
  ApiError,
  fetchLoginDescriptor,
  getApiErrorMessage,
  normalizeServerUrl,
  serverAccountKey
} from '@/lib/api'
import {
  authenticateAccount,
  authenticateAndListSoftware,
  loadAccountCredentials,
  loginWithSavedAccount
} from '@/lib/accountAuth'
import { useLatestRequest } from '@/lib/useLatestRequest'
import { useAppStore } from '@/store/useAppStore'
import type { SavedServer } from '@shared/types'
import { AccountPicker } from './login/AccountPicker'

type LoginView = 'picker' | 'login' | 'edit'

export function LoginPage() {
  const {
    isWebMode,
    startupServerUrl,
    brand: initialBrand,
    webNeedsSetup,
    autoLoginError,
    canRememberCreds,
    savedCredentialKeys,
    preferences,
    completeLogin,
    saveServerRecord,
    removeSavedServer,
    clearAutoLoginError
  } = useAppStore(
    useShallow((s) => ({
      isWebMode: s.isWebMode,
      startupServerUrl: s.startupServerUrl,
      brand: s.brand,
      webNeedsSetup: s.webNeedsSetup,
      autoLoginError: s.autoLoginError,
      canRememberCreds: s.canRememberCreds,
      savedCredentialKeys: s.savedCredentialKeys,
      preferences: s.preferences,
      completeLogin: s.completeLogin,
      saveServerRecord: s.saveServerRecord,
      removeSavedServer: s.removeSavedServer,
      clearAutoLoginError: s.clearAutoLoginError
    }))
  )

  const sortedAccounts = useMemo(
    () =>
      [...preferences.servers].sort(
        (a, b) => (b.lastConnectedAt || 0) - (a.lastConnectedAt || 0)
      ),
    [preferences.servers]
  )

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
  const [setupToken, setSetupToken] = useState('')
  const [requireSetupToken, setRequireSetupToken] = useState(false)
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
    void loadAccountCredentials(srv.url, srv.username).then((cred) => {
      if (editSeqRef.current !== seq || !cred) return
      setUsername((curr) => curr || cred.username)
      setPassword(cred.password)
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
    const acctKey = serverAccountKey(srv.url, srv.username)
    setError(null)
    clearAutoLoginError()
    setQuickEnteringKey(acctKey)
    try {
      const result = await loginWithSavedAccount(srv)
      if (result.missing) {
        openNewLoginView(srv)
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
      toast.success(`欢迎回来，${session.user.username}`)
    } catch (err) {
      const msg = getApiErrorMessage(err, '登录失败，请检查账号或密码')
      openNewLoginView(srv)
      setError(msg)
    } finally {
      setQuickEnteringKey(null)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const normalized = isWebMode ? '' : normalizeServerUrl(url)
    if (!isWebMode && !normalized) return setError('请填写地址')
    if (!username.trim()) return setError('请填写账号')
    if (!password) return setError('请填写密码')
    if (view === 'login' && needsSetup && password !== confirmPassword) {
      return setError('两次输入的密码不一致')
    }

    setSubmitting(true)
    setError(null)
    clearAutoLoginError()
    try {
      const brand = detectedBrand || 'TraaAuth'

      if (view === 'edit' && editingTarget) {
        const { desc, session } = await authenticateAccount(normalized, username.trim(), password)
        setDetectedBrand(desc.brand || brand)
        setNeedsSetup(Boolean(desc.needs_setup))
        await saveServerRecord(
          {
            url: normalized,
            name: name.trim() || desc.brand || brand,
            brand: desc.brand || brand,
            username: session.user.username,
            lastConnectedAt: editingTarget.lastConnectedAt ?? Date.now()
          },
          canRememberCreds ? { username: session.user.username, password } : undefined,
          serverAccountKey(editingTarget.url, editingTarget.username)
        )
        toast.success('已保存')
        backToPicker()
        return
      }

      const { desc, session, apps } = await authenticateAndListSoftware(
        normalized,
        username.trim(),
        password,
        setupToken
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
      if (err instanceof ApiError && err.status === 403 && err.message.includes('初始化令牌')) {
        setRequireSetupToken(true)
      }
      setError(getApiErrorMessage(err, '操作失败'))
    } finally {
      setSubmitting(false)
    }
  }

  let heading = `登录 ${detectedBrand || 'TraaAuth'}`
  if (view === 'picker') heading = '登录 TraaAuth'
  else if (view === 'edit') heading = '编辑账户'
  else if (needsSetup) heading = '初始化管理员'

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 pb-8 pt-2">
      <div className="flex w-full max-w-sm flex-col gap-5">
        <div className="flex flex-col items-center gap-2 text-center">
          <img src={logoUrl} alt="" className="size-12 select-none" />
          <h1 className="text-xl font-semibold tracking-tight">{heading}</h1>
        </div>

        {error && (
          <Alert variant="destructive" role="alert">
            <AlertCircle />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {view === 'picker' && !isWebMode ? (
          <AccountPicker
            accounts={sortedAccounts}
            savedCredentialKeys={savedCredentialKeys}
            quickEnteringKey={quickEnteringKey}
            onQuickLogin={(srv) => void handleQuickLogin(srv)}
            onEdit={openEditView}
            onRemove={(srv) => removeSavedServer(srv.url, srv.username)}
            onUseOther={() => openNewLoginView()}
          />
        ) : (
          <Card>
            <CardContent className="pt-6">
              <form onSubmit={handleSubmit}>
                <FieldGroup className="gap-4">
                  {!isWebMode && (
                    <Field className="gap-1.5">
                      <FieldLabel htmlFor="login-url">服务器地址</FieldLabel>
                      <Input
                        id="login-url"
                        autoFocus={view === 'login' && !url}
                        value={url}
                        placeholder="https://auth.example.com"
                        onChange={(e) => {
                          setUrl(e.target.value)
                          setError(null)
                          clearAutoLoginError()
                        }}
                        autoComplete="url"
                        className="font-mono"
                      />
                    </Field>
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
                    <>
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
                      {requireSetupToken && (
                        <Field className="gap-1.5">
                          <FieldLabel htmlFor="login-setup-token">初始化令牌</FieldLabel>
                          <Input
                            id="login-setup-token"
                            value={setupToken}
                            placeholder="查看服务端启动日志获取 Setup Token"
                            className="font-mono text-xs"
                            onChange={(e) => {
                              setSetupToken(e.target.value)
                              setError(null)
                            }}
                          />
                        </Field>
                      )}
                    </>
                  )}

                  {!isWebMode && (
                    <Field className="gap-1.5">
                      <FieldLabel htmlFor="login-name">备注名称（可选）</FieldLabel>
                      <Input
                        id="login-name"
                        autoFocus={view === 'edit'}
                        value={name}
                        placeholder={detectedBrand || 'TraaAuth'}
                        onChange={(e) => setName(e.target.value)}
                      />
                    </Field>
                  )}

                  <Button type="submit" size="lg" className="mt-1 w-full" disabled={submitting}>
                    {submitting && <Spinner data-icon="inline-start" />}
                    {view === 'edit' ? '保存' : needsSetup ? '初始化并登录' : '登录'}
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
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  )
}
