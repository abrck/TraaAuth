// @title 软件设置
// @icon settings
// @order 900
// @perm settings

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Ban, Check, RotateCcw, Save, Trash2 } from 'lucide-react'
import {
  Button,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
  Separator,
  Spinner,
  Tabs,
  TabsList,
  TabsTrigger,
  useTraa
} from '@traa/ui'
import { ConfirmActionDialog, ErrorAlert } from '../components/FormFields'
import { SdkIntegrationSection } from '../components/SdkIntegrationSection'
import { SettingsPolicyForm, type PolicyFormState } from '../components/SettingsPolicyForm'
import { resolveAuthMode } from '../lib/format'

function policyFromSoftware(
  name: string,
  s: Record<string, unknown>
): PolicyFormState {
  let registerPolicy: PolicyFormState['registerPolicy'] = 'open'
  if (s.register_policy === 'disabled' || s.register_policy === 'require_key') {
    registerPolicy = s.register_policy
  }
  return {
    name,
    description: String(s.description || ''),
    authMode: resolveAuthMode(s),
    registerPolicy,
    verifyInterval: s.verify_interval ? String(s.verify_interval) : '',
    sessionTimeout: s.session_timeout ? String(s.session_timeout) : '',
    unbindPolicy: String(s.unbind_policy || 'clear'),
    unbindHours:
      s.unbind_hours !== undefined && s.unbind_hours !== null ? String(s.unbind_hours) : '',
    unbindCooldownHours: s.unbind_cooldown_hours ? String(s.unbind_cooldown_hours) : '',
    fuzzyDeviceThreshold:
      s.fuzzy_device_threshold !== undefined && s.fuzzy_device_threshold !== null
        ? String(s.fuzzy_device_threshold)
        : '0.7',
    blockVm: Boolean(s.block_vm),
    blockDebugger: Boolean(s.block_debugger),
    requireAttestation: Boolean(s.require_attestation),
    attestationAction: s.attestation_action === 'degrade' ? 'degrade' : 'disconnect',
    attestSecret: String(s.attest_secret || ''),
    attestDigests: Array.isArray(s.attest_digests)
      ? s.attest_digests.map(String).join('\n')
      : '',
    attestProbes: Array.isArray(s.attest_probes)
      ? s.attest_probes
          .map((item) => {
            if (!item || typeof item !== 'object') return ''
            const p = item as Record<string, unknown>
            return `${p.offset ?? ''}:${p.length ?? ''}:${p.digest ?? ''}`
          })
          .filter(Boolean)
          .join('\n')
      : ''
  }
}

export default function SettingsPage() {
  const traa = useTraa()
  const app = traa.software

  const baseline = useMemo(
    () => (app ? policyFromSoftware(app.name, app.settings || {}) : null),
    [app]
  )
  const [form, setForm] = useState<PolicyFormState>(() =>
    baseline || policyFromSoftware('', {})
  )
  const [defaults, setDefaults] = useState<{ verify_interval?: number; session_timeout?: number } | null>(null)
  const [defaultsError, setDefaultsError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [activeTab, setActiveTab] = useState<'general' | 'security' | 'integration'>('general')

  const resetForm = useCallback(() => {
    if (!baseline) return
    setForm(baseline)
    setSaveError(null)
  }, [baseline])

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

  const isDirty = useMemo(() => {
    if (!baseline) return false
    return (Object.keys(baseline) as Array<keyof PolicyFormState>).some(
      (k) => form[k] !== baseline[k]
    )
  }, [baseline, form])

  const handleSaveAll = useCallback(async () => {
    if (!app) return
    if (!form.name.trim()) {
      setSaveError('请填写软件名称')
      return
    }
    if (form.requireAttestation && !form.attestSecret.trim()) {
      setSaveError('开启心跳完整性校验时必须填写校验密钥')
      return
    }
    const parsedDigests = form.attestDigests
      .split(/[\r\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const parsedProbes: Array<{ offset: number; length: number; digest: string }> = []
    for (const rawLine of form.attestProbes.split(/[\r\n]+/)) {
      const line = rawLine.trim()
      if (!line) continue
      const parts = line.split(':')
      if (parts.length < 3) {
        setSaveError('区间抽检格式应为 offset:length:digest')
        return
      }
      const offset = Number(parts[0])
      const length = Number(parts[1])
      const digest = parts.slice(2).join(':').trim()
      if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(length) || length < 1 || !digest) {
        setSaveError('区间抽检 offset/length/digest 无效')
        return
      }
      parsedProbes.push({ offset, length, digest })
    }
    setSaving(true)
    setSaveError(null)
    try {
      await traa.editSoftware(form.name.trim(), {
        description: form.description.trim(),
        auth_mode: form.authMode,
        register_policy: form.registerPolicy,
        verify_interval: form.verifyInterval.trim() ? Number(form.verifyInterval) : null,
        session_timeout: form.sessionTimeout.trim() ? Number(form.sessionTimeout) : null,
        unbind_policy: form.unbindPolicy,
        unbind_hours: form.unbindHours.trim() ? Number(form.unbindHours) : null,
        unbind_cooldown_hours: form.unbindCooldownHours.trim() ? Number(form.unbindCooldownHours) : 0,
        fuzzy_device_threshold: form.fuzzyDeviceThreshold.trim()
          ? Number(form.fuzzyDeviceThreshold)
          : 0.7,
        block_vm: form.blockVm,
        block_debugger: form.blockDebugger,
        require_attestation: form.requireAttestation,
        attestation_action: form.attestationAction,
        attest_secret: form.attestSecret.trim(),
        attest_digests: parsedDigests,
        attest_probes: parsedProbes
      })
      void traa.toast('设置已保存', 'success')
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }, [app, form])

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
    <div className="mx-auto flex max-w-3xl flex-col gap-6 pb-20">
      <Tabs
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as 'general' | 'security' | 'integration')}
      >
        <TabsList>
          <TabsTrigger value="general">基础设置</TabsTrigger>
          <TabsTrigger value="security">安全防护</TabsTrigger>
          <TabsTrigger value="integration">SDK 接入</TabsTrigger>
        </TabsList>
      </Tabs>

      {saveError && <ErrorAlert message={saveError} />}

      {activeTab === 'general' && (
        <div className="flex flex-col gap-8">
          <SettingsPolicyForm
            section="general"
            form={form}
            defaults={defaults}
            defaultsError={defaultsError}
            onChange={(k, v) => setForm((prev) => ({ ...prev, [k]: v }))}
          />

          <Separator />

          <section className="flex flex-col gap-3">
            <h2 className="text-xs font-medium text-destructive">危险区域</h2>
            <Item variant="outline" size="sm" className="border-destructive/30">
              <ItemContent>
                <ItemTitle>启停与删除软件</ItemTitle>
                <ItemDescription>停用会断开当前会话；删除会永久移除全部业务数据。</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    try {
                      await traa.toggleEnabled(!app.enabled)
                      void traa.toast(app.enabled ? '已停用' : '已启用', 'success')
                    } catch (err) {
                      void traa.toast(err instanceof Error ? err.message : '操作失败', 'error')
                    }
                  }}
                >
                  {app.enabled ? <Ban data-icon="inline-start" /> : <Check data-icon="inline-start" />}
                  {app.enabled ? '停用' : '启用'}
                </Button>
                {traa.permissions.canDeleteSoftware && (
                  <Button size="sm" variant="destructive" onClick={() => setConfirmDelete(true)}>
                    <Trash2 data-icon="inline-start" />
                    删除软件
                  </Button>
                )}
              </ItemActions>
            </Item>
          </section>
        </div>
      )}

      {activeTab === 'security' && (
        <SettingsPolicyForm
          section="security"
          form={form}
          defaults={defaults}
          defaultsError={defaultsError}
          onChange={(k, v) => setForm((prev) => ({ ...prev, [k]: v }))}
        />
      )}

      {activeTab === 'integration' && (
        <SdkIntegrationSection appId={app.id} />
      )}

      {isDirty && (
        <div className="fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-full border bg-popover/95 px-4 py-2 shadow-lg backdrop-blur">
          <span className="text-xs font-medium">有未保存的更改</span>
          <div className="flex items-center gap-1.5">
            <Button size="xs" variant="ghost" disabled={saving} onClick={resetForm}>
              <RotateCcw data-icon="inline-start" />
              还原
            </Button>
            <Button size="xs" disabled={saving} onClick={() => void handleSaveAll()}>
              {saving ? <Spinner data-icon="inline-start" /> : <Save data-icon="inline-start" />}
              保存
            </Button>
          </div>
        </div>
      )}

      <ConfirmActionDialog
        open={confirmDelete}
        title="删除软件"
        description={`删除「${app.name}」及其全部业务数据，此操作无法撤销。`}
        confirmLabel="删除"
        danger
        onClose={() => setConfirmDelete(false)}
        onConfirm={async () => {
          try {
            await traa.deleteSoftware()
            void traa.toast(`已删除「${app.name}」`, 'success')
          } catch (err) {
            void traa.toast(err instanceof Error ? err.message : '删除失败', 'error')
          }
        }}
      />
    </div>
  )
}
