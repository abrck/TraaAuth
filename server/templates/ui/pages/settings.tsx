// @title 软件设置
// @icon settings
// @order 900
// @perm settings

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Ban, Check, Copy, RotateCcw, Save, Trash2 } from 'lucide-react'
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
  Input,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Spinner,
  Switch,
  Textarea,
  useTraa
} from '@traa/ui'

export default function SettingsPage() {
  const traa = useTraa()
  const app = traa.software
  const settings = (app?.settings || {}) as Record<string, unknown>

  const [defaults, setDefaults] = useState<{ verify_interval?: number; session_timeout?: number } | null>(null)
  const [defaultsError, setDefaultsError] = useState<string | null>(null)
  const [name, setName] = useState(app?.name || '')
  const [description, setDescription] = useState(String(settings.description || ''))
  const [freeMode, setFreeMode] = useState(Boolean(settings.free_mode))
  const [verifyDevice, setVerifyDevice] = useState(settings.verify_device !== false)
  const [verifyInterval, setVerifyInterval] = useState(
    settings.verify_interval ? String(settings.verify_interval) : ''
  )
  const [sessionTimeout, setSessionTimeout] = useState(
    settings.session_timeout ? String(settings.session_timeout) : ''
  )
  const [unbindPolicy, setUnbindPolicy] = useState(String(settings.unbind_policy || 'clear'))
  const [unbindHours, setUnbindHours] = useState(
    settings.unbind_hours !== undefined && settings.unbind_hours !== null
      ? String(settings.unbind_hours)
      : ''
  )
  const [autoUpdate, setAutoUpdate] = useState(Boolean(settings.auto_update))
  const [version, setVersion] = useState(String(settings.version || ''))
  const [updateUrl, setUpdateUrl] = useState(String(settings.update_url || ''))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const [publicKey, setPublicKey] = useState('')
  const [keyError, setKeyError] = useState<string | null>(null)
  const [address, setAddress] = useState(() =>
    (traa.serverUrl || 'http://127.0.0.1:8080').replace(/:\d+$/, ':8081')
  )
  const [snippets, setSnippets] = useState<{ url?: string; c11?: string; lua?: string } | null>(null)
  const [snippetError, setSnippetError] = useState<string | null>(null)
  const snippetSeqRef = useRef(0)

  const resetForm = useCallback(() => {
    if (!app) return
    const s = (app.settings || {}) as Record<string, unknown>
    setName(app.name)
    setDescription(String(s.description || ''))
    setFreeMode(Boolean(s.free_mode))
    setVerifyDevice(s.verify_device !== false)
    setVerifyInterval(s.verify_interval ? String(s.verify_interval) : '')
    setSessionTimeout(s.session_timeout ? String(s.session_timeout) : '')
    setUnbindPolicy(String(s.unbind_policy || 'clear'))
    setUnbindHours(
      s.unbind_hours !== undefined && s.unbind_hours !== null ? String(s.unbind_hours) : ''
    )
    setAutoUpdate(Boolean(s.auto_update))
    setVersion(String(s.version || ''))
    setUpdateUrl(String(s.update_url || ''))
    setSaveError(null)
  }, [app])

  useEffect(() => {
    resetForm()
  }, [resetForm])

  useEffect(() => {
    setDefaultsError(null)
    void traa
      .invoke<{ verify_interval?: number; session_timeout?: number }>('policy_defaults', {})
      .then((res) => setDefaults(res))
      .catch((err) => {
        setDefaults(null)
        setDefaultsError(err instanceof Error ? err.message : '读取项目默认策略失败')
      })
  }, [app?.id, app?.revision])

  const loadKey = useCallback(async () => {
    setKeyError(null)
    try {
      const res = await traa.signingKey()
      setPublicKey(res.public_key || '')
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : '读取签名公钥失败')
    }
  }, [app?.id])

  useEffect(() => {
    void loadKey()
  }, [loadKey])

  const loadSnippets = useCallback(async () => {
    if (!address.trim()) return
    const seq = ++snippetSeqRef.current
    setSnippetError(null)
    try {
      const res = await traa.invoke<{ url?: string; c11?: string; lua?: string }>('integration', {
        address: address.trim(),
        ...(traa.managementPort ? { management_port: traa.managementPort } : {})
      })
      if (seq !== snippetSeqRef.current) return
      setSnippets(res)
    } catch (err) {
      if (seq !== snippetSeqRef.current) return
      setSnippets(null)
      setSnippetError(err instanceof Error ? err.message : '生成接入代码失败')
    }
  }, [address, traa.managementPort])

  useEffect(() => {
    const t = window.setTimeout(() => void loadSnippets(), 260)
    return () => window.clearTimeout(t)
  }, [loadSnippets])

  const isDirty = useMemo(() => {
    if (!app) return false
    const s = (app.settings || {}) as Record<string, unknown>
    const origInterval = s.verify_interval ? String(s.verify_interval) : ''
    const origTimeout = s.session_timeout ? String(s.session_timeout) : ''
    const origUnbindHours =
      s.unbind_hours !== undefined && s.unbind_hours !== null ? String(s.unbind_hours) : ''
    return (
      name !== app.name ||
      description !== String(s.description || '') ||
      freeMode !== Boolean(s.free_mode) ||
      verifyDevice !== (s.verify_device !== false) ||
      verifyInterval !== origInterval ||
      sessionTimeout !== origTimeout ||
      unbindPolicy !== String(s.unbind_policy || 'clear') ||
      unbindHours !== origUnbindHours ||
      autoUpdate !== Boolean(s.auto_update) ||
      version !== String(s.version || '') ||
      updateUrl !== String(s.update_url || '')
    )
  }, [
    app,
    name,
    description,
    freeMode,
    verifyDevice,
    verifyInterval,
    sessionTimeout,
    unbindPolicy,
    unbindHours,
    autoUpdate,
    version,
    updateUrl
  ])

  const handleSaveAll = useCallback(async () => {
    if (!app) return
    if (!name.trim()) {
      setSaveError('请填写软件名称')
      return
    }
    setSaving(true)
    setSaveError(null)
    try {
      const patch: Record<string, unknown> = {
        description: description.trim(),
        free_mode: freeMode,
        verify_device: verifyDevice,
        verify_interval: verifyInterval.trim() ? Number(verifyInterval) : null,
        session_timeout: sessionTimeout.trim() ? Number(sessionTimeout) : null,
        unbind_policy: unbindPolicy,
        unbind_hours: unbindHours.trim() ? Number(unbindHours) : null,
        auto_update: autoUpdate,
        version,
        update_url: updateUrl
      }
      await traa.editSoftware(name.trim(), patch)
      void traa.toast('设置已保存', 'success')
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }, [
    app,
    name,
    description,
    freeMode,
    verifyDevice,
    verifyInterval,
    sessionTimeout,
    unbindPolicy,
    unbindHours,
    autoUpdate,
    version,
    updateUrl
  ])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (!isDirty || saving) return
        e.preventDefault()
        void handleSaveAll()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isDirty, saving, handleSaveAll])

  if (!app) return null

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8 pb-20">
      {saveError && (
        <Alert variant="destructive" role="alert">
          <AlertCircle />
          <AlertDescription>{saveError}</AlertDescription>
        </Alert>
      )}

      <FieldSet>
        <FieldLegend variant="label" className="text-xs font-medium text-muted-foreground">
          基本信息
        </FieldLegend>
        <FieldGroup>
          <Field orientation="responsive">
            <FieldLabel htmlFor="sw-name">软件名称</FieldLabel>
            <Input
              id="sw-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field orientation="responsive">
            <FieldLabel htmlFor="sw-desc">描述</FieldLabel>
            <Textarea
              id="sw-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
        </FieldGroup>
      </FieldSet>

      <Separator />

      <FieldSet>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <FieldLegend variant="label" className="mb-0 text-xs font-medium text-muted-foreground">
            登录与会话
          </FieldLegend>
          <span className="text-xs text-muted-foreground">
            {defaultsError
              ? defaultsError
              : defaults
                ? `默认：${defaults.verify_interval ?? '—'}s / ${defaults.session_timeout ?? '—'}s`
                : '修改策略会断开当前在线会话'}
          </span>
        </div>

        <FieldGroup>
          <FieldGroup className="gap-2.5">
            <FieldLabel htmlFor="sw-free-mode">
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldTitle>免费模式</FieldTitle>
                  <FieldDescription>允许终端免卡密直接建立会话</FieldDescription>
                </FieldContent>
                <Switch
                  id="sw-free-mode"
                  checked={freeMode}
                  onCheckedChange={(v) => setFreeMode(Boolean(v))}
                />
              </Field>
            </FieldLabel>
            <FieldLabel htmlFor="sw-verify-device">
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldTitle>校验设备</FieldTitle>
                  <FieldDescription>启用设备指纹绑定与设备上限校验</FieldDescription>
                </FieldContent>
                <Switch
                  id="sw-verify-device"
                  checked={verifyDevice}
                  onCheckedChange={(v) => setVerifyDevice(Boolean(v))}
                />
              </Field>
            </FieldLabel>
          </FieldGroup>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="sw-verify-interval">验证间隔（秒）</FieldLabel>
              <Input
                id="sw-verify-interval"
                type="number"
                className="font-mono tabular-nums"
                value={verifyInterval}
                onChange={(e) => setVerifyInterval(e.target.value)}
                placeholder={defaults?.verify_interval ? String(defaults.verify_interval) : ''}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="sw-session-timeout">会话有效期（秒）</FieldLabel>
              <Input
                id="sw-session-timeout"
                type="number"
                className="font-mono tabular-nums"
                value={sessionTimeout}
                onChange={(e) => setSessionTimeout(e.target.value)}
                placeholder={defaults?.session_timeout ? String(defaults.session_timeout) : ''}
              />
            </Field>
          </div>
        </FieldGroup>
      </FieldSet>

      <Separator />

      <FieldSet>
        <FieldLegend variant="label" className="text-xs font-medium text-muted-foreground">
          自助解绑
        </FieldLegend>
        <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="sw-unbind-policy">解绑策略</FieldLabel>
            <Select value={unbindPolicy} onValueChange={setUnbindPolicy}>
              <SelectTrigger id="sw-unbind-policy" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectGroup>
                  <SelectItem value="clear">保持有效期</SelectItem>
                  <SelectItem value="reset">重置为未激活</SelectItem>
                  <SelectItem value="add">增加时长</SelectItem>
                  <SelectItem value="subtract">扣减时长</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="sw-unbind-hours">调整时长（小时）</FieldLabel>
            <Input
              id="sw-unbind-hours"
              type="number"
              className="font-mono tabular-nums"
              value={unbindHours}
              onChange={(e) => setUnbindHours(e.target.value)}
              placeholder="1"
            />
          </Field>
        </FieldGroup>
      </FieldSet>

      <Separator />

      <FieldSet>
        <FieldGroup>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldTitle>版本通知</FieldTitle>
              <FieldDescription>向已连接终端下发新版本信息</FieldDescription>
            </FieldContent>
            <Switch
              aria-label="开启版本通知"
              checked={autoUpdate}
              onCheckedChange={(v) => setAutoUpdate(Boolean(v))}
            />
          </Field>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="sw-version">版本号</FieldLabel>
              <Input
                id="sw-version"
                className="font-mono"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="sw-update-url">更新地址（HTTPS）</FieldLabel>
              <Input
                id="sw-update-url"
                className="font-mono"
                value={updateUrl}
                onChange={(e) => setUpdateUrl(e.target.value)}
              />
            </Field>
          </div>
        </FieldGroup>
      </FieldSet>

      <Separator />

      <section className="flex flex-col gap-4">
        <h2 className="text-xs font-medium text-muted-foreground">SDK 接入凭据</h2>
        <ItemGroup>
          <Item variant="outline" size="sm">
            <ItemContent className="min-w-0">
              <ItemTitle className="text-xs">软件 ID</ItemTitle>
              <ItemDescription className="truncate font-mono text-xs">{app.id}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                size="xs"
                variant="ghost"
                onClick={async () => {
                  if (await traa.copy(app.id)) void traa.toast('已复制', 'success')
                }}
              >
                <Copy data-icon="inline-start" />
                复制
              </Button>
            </ItemActions>
          </Item>
          <Item variant="outline" size="sm">
            <ItemContent className="min-w-0">
              <ItemTitle className="text-xs">签名公钥（Ed25519）</ItemTitle>
              {keyError ? (
                <FieldError>{keyError}</FieldError>
              ) : (
                <ItemDescription className="truncate font-mono text-xs">
                  {publicKey || '加载中…'}
                </ItemDescription>
              )}
            </ItemContent>
            <ItemActions>
              {keyError ? (
                <Button size="xs" variant="outline" onClick={() => void loadKey()}>
                  重试
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!publicKey}
                  onClick={async () => {
                    if (await traa.copy(publicKey)) void traa.toast('已复制', 'success')
                  }}
                >
                  <Copy data-icon="inline-start" />
                  复制
                </Button>
              )}
            </ItemActions>
          </Item>
        </ItemGroup>

        <FieldGroup>
          <Field data-invalid={Boolean(snippetError)}>
            <FieldLabel htmlFor="public-auth-address">公开授权地址</FieldLabel>
            <Input
              id="public-auth-address"
              aria-invalid={Boolean(snippetError)}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="https://api.example.com"
              className="font-mono text-sm"
            />
            {snippetError && <FieldError>{snippetError}</FieldError>}
          </Field>

          {snippets?.c11 && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">C11 SDK</span>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={async () => {
                    if (await traa.copy(snippets.c11!)) void traa.toast('已复制', 'success')
                  }}
                >
                  <Copy data-icon="inline-start" />
                  复制
                </Button>
              </div>
              <pre className="overflow-x-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs">
                {snippets.c11}
              </pre>
            </div>
          )}

          {snippets?.lua && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">Lua SDK</span>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={async () => {
                    if (await traa.copy(snippets.lua!)) void traa.toast('已复制', 'success')
                  }}
                >
                  <Copy data-icon="inline-start" />
                  复制
                </Button>
              </div>
              <pre className="overflow-x-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs">
                {snippets.lua}
              </pre>
            </div>
          )}
        </FieldGroup>
      </section>

      <Separator />

      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-medium text-destructive">危险区域</h2>
        <Item variant="outline" size="sm" className="border-destructive/30">
          <ItemContent>
            <ItemTitle>启停与删除软件</ItemTitle>
            <ItemDescription>停用会断开当前会话；删除会永久移除全部业务数据。</ItemDescription>
          </ItemContent>
          <ItemActions>
            {app.enabled ? (
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  try {
                    await traa.toggleEnabled(false)
                    void traa.toast('已停用', 'success')
                  } catch (err) {
                    void traa.toast(err instanceof Error ? err.message : '操作失败', 'error')
                  }
                }}
              >
                <Ban data-icon="inline-start" />
                停用
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  try {
                    await traa.toggleEnabled(true)
                    void traa.toast('已启用', 'success')
                  } catch (err) {
                    void traa.toast(err instanceof Error ? err.message : '操作失败', 'error')
                  }
                }}
              >
                <Check data-icon="inline-start" />
                启用
              </Button>
            )}
            {traa.permissions.canDeleteSoftware && (
              <Button size="sm" variant="destructive" onClick={() => setConfirmDelete(true)}>
                <Trash2 data-icon="inline-start" />
                删除软件
              </Button>
            )}
          </ItemActions>
        </Item>
      </section>

      {isDirty && (
        <div className="fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-full border bg-popover/95 px-4 py-2 shadow-lg backdrop-blur">
          <span className="text-xs font-medium">有未保存的更改</span>
          <div className="flex items-center gap-1.5">
            <Button size="xs" variant="ghost" disabled={saving} onClick={resetForm}>
              <RotateCcw data-icon="inline-start" />
              还原
            </Button>
            <Button size="xs" disabled={saving} onClick={() => void handleSaveAll()}>
              {saving ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <Save data-icon="inline-start" />
              )}
              保存
            </Button>
          </div>
        </div>
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除软件</AlertDialogTitle>
            <AlertDialogDescription>
              删除「{app.name}」及其全部业务数据，此操作无法撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={async () => {
                try {
                  await traa.deleteSoftware()
                  void traa.toast(`已删除「${app.name}」`, 'success')
                } catch (err) {
                  void traa.toast(err instanceof Error ? err.message : '删除失败', 'error')
                }
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
