import React, { useCallback, useEffect, useState } from 'react'
import { Ban, Check, Copy, Info, Save, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  Select,
  Textarea,
  Toggle
} from '@/components/ui/Primitives'
import { ConfirmDialog } from '@/components/ui/Overlay'
import {
  ApiError,
  deleteSoftware,
  editSoftware,
  invokeSoftwareAction,
  manageCall,
  managementPortFromUrl,
  toggleSoftwareEnabled
} from '@/lib/api'
import { copyText } from '@/lib/format'
import { useAppStore } from '@/store/useAppStore'
import type { SoftwareSettings, SoftwareSummary } from '@shared/types'

export function IntegrationPage({ app }: { app: SoftwareSummary }) {
  const { serverUrl, getCallOptions } = useAppStore()
  const [publicKey, setPublicKey] = useState('')
  const [address, setAddress] = useState(() => serverUrl.replace(/:\d+$/, ':8081'))
  const [snippets, setSnippets] = useState<{ url?: string; c11?: string; lua?: string } | null>(null)
  const [snippetError, setSnippetError] = useState<string | null>(null)

  useEffect(() => {
    void manageCall<{ public_key?: string }>(
      { ...getCallOptions(), scope: app.id },
      { op: 'signing_key' }
    )
      .then((res) => setPublicKey(res.public_key || ''))
      .catch(() => {})
  }, [getCallOptions, app.id])

  const loadSnippets = useCallback(async () => {
    if (!address.trim()) return
    setSnippetError(null)
    try {
      const res = await invokeSoftwareAction<{ url?: string; c11?: string; lua?: string }>(
        getCallOptions(),
        app,
        'integration',
        {
          address: address.trim(),
          management_port: managementPortFromUrl(serverUrl)
        }
      )
      setSnippets(res)
    } catch (err) {
      setSnippets(null)
      setSnippetError(err instanceof ApiError ? err.message : '生成接入代码失败')
    }
  }, [getCallOptions, app, address, serverUrl])

  useEffect(() => {
    const t = window.setTimeout(() => void loadSnippets(), 220)
    return () => window.clearTimeout(t)
  }, [loadSnippets])

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <PageHeader
        title="终端接入"
        description="获取当前软件的软件 ID、服务端 Ed25519 签名公钥以及 C11 / Lua SDK 初始化代码"
      />

      <Card className="p-5 space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <div className="text-xs font-medium text-muted">软件 ID</div>
            <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-border bg-sidebar/50 px-3 py-2">
              <code className="truncate font-mono text-xs text-fg">{app.id}</code>
              <Button
                size="xs"
                variant="ghost"
                onClick={async () => {
                  if (await copyText(app.id)) toast.success('已复制软件 ID')
                }}
              >
                <Copy className="h-3 w-3" />
              </Button>
            </div>
          </div>
          <div>
            <div className="text-xs font-medium text-muted">签名公钥（Ed25519）</div>
            <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-border bg-sidebar/50 px-3 py-2">
              <code className="truncate font-mono text-xs text-fg">{publicKey || '加载中…'}</code>
              <Button
                size="xs"
                variant="ghost"
                disabled={!publicKey}
                onClick={async () => {
                  if (await copyText(publicKey)) toast.success('已复制签名公钥')
                }}
              >
                <Copy className="h-3 w-3" />
              </Button>
            </div>
          </div>
        </div>
      </Card>

      <Card className="p-5 space-y-4">
        <Field
          label="公开授权地址"
          help="填写公网 HTTPS 授权域名，或本机测试地址 http://127.0.0.1:8081（不可与管理端口相同）"
        >
          <Input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="https://api.example.com"
            className="font-mono text-xs"
          />
        </Field>

        {snippetError && (
          <div className="rounded-lg border border-warning/30 bg-warning/10 px-3.5 py-2.5 text-xs text-warning">
            {snippetError}
          </div>
        )}

        {snippets?.c11 && (
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-fg">C11 SDK 环境变量</span>
              <Button
                size="xs"
                variant="outline"
                onClick={async () => {
                  if (await copyText(snippets.c11!)) toast.success('已复制 C11 配置')
                }}
              >
                <Copy className="h-3 w-3" />
                复制
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-xl border border-border bg-sidebar p-4 font-mono text-xs text-fg">
              {snippets.c11}
            </pre>
          </div>
        )}

        {snippets?.lua && (
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-fg">Lua SDK 初始化代码</span>
              <Button
                size="xs"
                variant="outline"
                onClick={async () => {
                  if (await copyText(snippets.lua!)) toast.success('已复制 Lua 代码')
                }}
              >
                <Copy className="h-3 w-3" />
                复制
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-xl border border-border bg-sidebar p-4 font-mono text-xs text-fg">
              {snippets.lua}
            </pre>
          </div>
        )}

        <div className="flex items-start gap-2 rounded-xl border border-border bg-sidebar/50 p-3 text-xs text-muted">
          <Info className="h-4 w-4 text-brand shrink-0 mt-0.5" />
          <span>Lua 接入请提供 on_stop 回调；公网地址请启用 TLS 证书与主机名校验。</span>
        </div>
      </Card>
    </div>
  )
}

export function SettingsPage({ app }: { app: SoftwareSummary }) {
  const { getCallOptions, updateAppSummary, removeAppSummary } = useAppStore()
  const [defaults, setDefaults] = useState<{ verify_interval?: number; session_timeout?: number }>({})
  const [name, setName] = useState(app.name)
  const [description, setDescription] = useState(app.settings?.description || '')
  const [freeMode, setFreeMode] = useState(Boolean(app.settings?.free_mode))
  const [verifyDevice, setVerifyDevice] = useState(app.settings?.verify_device !== false)
  const [verifyInterval, setVerifyInterval] = useState(
    app.settings?.verify_interval ? String(app.settings.verify_interval) : ''
  )
  const [sessionTimeout, setSessionTimeout] = useState(
    app.settings?.session_timeout ? String(app.settings.session_timeout) : ''
  )
  const [unbindPolicy, setUnbindPolicy] = useState<NonNullable<SoftwareSettings['unbind_policy']>>(
    app.settings?.unbind_policy || 'clear'
  )
  const [unbindHours, setUnbindHours] = useState(
    app.settings?.unbind_hours !== undefined && app.settings?.unbind_hours !== null
      ? String(app.settings.unbind_hours)
      : ''
  )
  const [autoUpdate, setAutoUpdate] = useState(Boolean(app.settings?.auto_update))
  const [version, setVersion] = useState(app.settings?.version || '')
  const [updateUrl, setUpdateUrl] = useState(app.settings?.update_url || '')
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    setName(app.name)
    setDescription(app.settings?.description || '')
    setFreeMode(Boolean(app.settings?.free_mode))
    setVerifyDevice(app.settings?.verify_device !== false)
    setVerifyInterval(app.settings?.verify_interval ? String(app.settings.verify_interval) : '')
    setSessionTimeout(app.settings?.session_timeout ? String(app.settings.session_timeout) : '')
    setUnbindPolicy(app.settings?.unbind_policy || 'clear')
    setUnbindHours(
      app.settings?.unbind_hours !== undefined && app.settings?.unbind_hours !== null
        ? String(app.settings.unbind_hours)
        : ''
    )
    setAutoUpdate(Boolean(app.settings?.auto_update))
    setVersion(app.settings?.version || '')
    setUpdateUrl(app.settings?.update_url || '')
  }, [app])

  useEffect(() => {
    void invokeSoftwareAction<{ verify_interval?: number; session_timeout?: number }>(
      getCallOptions(),
      app,
      'policy_defaults',
      {}
    )
      .then((res) => setDefaults(res))
      .catch(() => {})
  }, [getCallOptions, app.id, app.revision])

  const saveSettings = async (patch: SoftwareSettings, nextName = name) => {
    setSaving(true)
    try {
      const updated = await editSoftware(getCallOptions(), app, nextName.trim() || app.name, patch)
      updateAppSummary(updated)
      toast.success('软件设置已保存')
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '保存设置失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <PageHeader
        title="软件设置"
        description="管理软件名称、登录与会话策略、自助解绑策略以及启停状态"
        actions={
          <Badge tone={app.enabled ? 'success' : 'default'} dot>
            {app.enabled ? '已启用' : '已停用'}
          </Badge>
        }
      />

      {/* 基本信息 */}
      <Card className="p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-fg">基本信息</h2>
          <Button
            size="sm"
            variant="primary"
            loading={saving}
            onClick={() => void saveSettings({ description }, name)}
          >
            <Save className="h-3.5 w-3.5" />
            保存基本信息
          </Button>
        </div>
        <Field label="软件名称" required>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="描述">
          <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
      </Card>

      {/* 登录与会话 */}
      <Card className="p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-fg">登录与会话策略</h2>
            <p className="text-xs text-muted">
              修改免费模式、设备校验、验证间隔或会话有效期会立即断开现有会话。项目默认：
              {defaults.verify_interval ?? 10}s / {defaults.session_timeout ?? 30}s
            </p>
          </div>
          <Button
            size="sm"
            variant="primary"
            loading={saving}
            onClick={() =>
              void saveSettings({
                free_mode: freeMode,
                verify_device: verifyDevice,
                verify_interval: verifyInterval.trim() ? Number(verifyInterval) : null,
                session_timeout: sessionTimeout.trim() ? Number(sessionTimeout) : null
              })
            }
          >
            <Save className="h-3.5 w-3.5" />
            保存策略
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex items-center justify-between rounded-xl border border-border bg-sidebar/40 px-4 py-3">
            <div>
              <div className="text-xs font-medium text-fg">免费模式</div>
              <div className="text-[11px] text-muted">跳过卡密和设备绑定，仍需联网</div>
            </div>
            <Toggle checked={freeMode} onChange={setFreeMode} />
          </div>
          <div className="flex items-center justify-between rounded-xl border border-border bg-sidebar/40 px-4 py-3">
            <div>
              <div className="text-xs font-medium text-fg">校验设备</div>
              <div className="text-[11px] text-muted">开启后按卡密设备上限校验绑定</div>
            </div>
            <Toggle checked={verifyDevice} onChange={setVerifyDevice} />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="验证间隔（秒）" help={`留空使用项目默认值（${defaults.verify_interval ?? 10} 秒）`}>
            <Input
              type="number"
              value={verifyInterval}
              onChange={(e) => setVerifyInterval(e.target.value)}
              placeholder={String(defaults.verify_interval ?? 10)}
            />
          </Field>
          <Field label="会话有效期（秒）" help={`留空使用项目默认值（${defaults.session_timeout ?? 30} 秒）`}>
            <Input
              type="number"
              value={sessionTimeout}
              onChange={(e) => setSessionTimeout(e.target.value)}
              placeholder={String(defaults.session_timeout ?? 30)}
            />
          </Field>
        </div>
      </Card>

      {/* 解绑与自动更新 */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-fg">自助解绑策略</h2>
            <Button
              size="xs"
              variant="primary"
              loading={saving}
              onClick={() =>
                void saveSettings({
                  unbind_policy: unbindPolicy,
                  unbind_hours: unbindHours.trim() ? Number(unbindHours) : null
                })
              }
            >
              保存
            </Button>
          </div>
          <Field label="解绑处理方式">
            <Select
              value={unbindPolicy}
              onChange={(e) =>
                setUnbindPolicy(e.target.value as NonNullable<SoftwareSettings['unbind_policy']>)
              }
            >
              <option value="clear">保持有效期</option>
              <option value="reset">重置为未激活</option>
              <option value="add">增加时长</option>
              <option value="subtract">扣减时长</option>
            </Select>
          </Field>
          <Field label="调整时长（小时）" help="仅在增加时长或扣减时长时生效">
            <Input
              type="number"
              value={unbindHours}
              onChange={(e) => setUnbindHours(e.target.value)}
              placeholder="1"
            />
          </Field>
        </Card>

        <Card className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-fg">客户端版本通知</h2>
            <Button
              size="xs"
              variant="primary"
              loading={saving}
              onClick={() =>
                void saveSettings({
                  auto_update: autoUpdate,
                  version,
                  update_url: updateUrl
                })
              }
            >
              保存
            </Button>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-fg">启用版本通知</span>
            <Toggle checked={autoUpdate} onChange={setAutoUpdate} />
          </div>
          <Field label="版本号">
            <Input value={version} onChange={(e) => setVersion(e.target.value)} placeholder="1.2.0" />
          </Field>
          <Field label="更新地址（HTTPS）">
            <Input
              value={updateUrl}
              onChange={(e) => setUpdateUrl(e.target.value)}
              placeholder="https://example.com/releases"
            />
          </Field>
        </Card>
      </div>

      {/* 危险区域 */}
      <Card className="border-danger/25 p-5">
        <h2 className="text-sm font-semibold text-fg">状态与危险操作</h2>
        <p className="mt-1 text-xs text-muted">
          停用会断开全部在线会话；删除会清除该软件所有卡密和业务数据，无法撤销。
        </p>
        <div className="mt-4 flex flex-wrap gap-2.5">
          {app.enabled ? (
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  const updated = await toggleSoftwareEnabled(getCallOptions(), app, false)
                  updateAppSummary(updated)
                  toast.success('软件已停用')
                } catch (err) {
                  toast.error(err instanceof ApiError ? err.message : '操作失败')
                }
              }}
            >
              <Ban className="h-3.5 w-3.5" />
              停用软件
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  const updated = await toggleSoftwareEnabled(getCallOptions(), app, true)
                  updateAppSummary(updated)
                  toast.success('软件已启用')
                } catch (err) {
                  toast.error(err instanceof ApiError ? err.message : '操作失败')
                }
              }}
            >
              <Check className="h-3.5 w-3.5" />
              启用软件
            </Button>
          )}
          <Button variant="danger" onClick={() => setConfirmDelete(true)}>
            <Trash2 className="h-3.5 w-3.5" />
            删除软件
          </Button>
        </div>
      </Card>

      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={async () => {
          try {
            await deleteSoftware(getCallOptions(), app)
            removeAppSummary(app.id)
            toast.success(`已删除软件「${app.name}」`)
          } catch (err) {
            toast.error(err instanceof ApiError ? err.message : '删除失败')
          }
        }}
        title="永久删除软件"
        description={`确定删除「${app.name}」及其全部业务数据吗？此操作无法撤销。`}
        confirmLabel="永久删除"
        danger
      />
    </div>
  )
}
