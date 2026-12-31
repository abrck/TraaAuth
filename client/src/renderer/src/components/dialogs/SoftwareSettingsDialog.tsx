import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertCircle, Code2, KeyRound, RotateCcw, Save, Shield, SlidersHorizontal, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import {
  ApiError,
  deleteSoftware,
  editSoftware,
  invokeSoftwareAction
} from '@/lib/api'
import { hasPermission, useAppStore } from '@/store/useAppStore'
import type { SoftwareSummary } from '@shared/types'
import {
  PolicySection,
  SecuritySection,
  type SoftwarePolicyFormState
} from './software-settings/PolicySections'
import { SdkSection } from './software-settings/SdkSection'

type SectionId = 'general' | 'policy' | 'security' | 'integration'

const NAV_ITEMS: Array<{ id: SectionId; label: string; icon: React.ReactNode }> = [
  { id: 'general', label: '常规', icon: <SlidersHorizontal data-icon="inline-start" /> },
  { id: 'policy', label: '认证与策略', icon: <KeyRound data-icon="inline-start" /> },
  { id: 'security', label: '安全防护', icon: <Shield data-icon="inline-start" /> },
  { id: 'integration', label: 'SDK 接入', icon: <Code2 data-icon="inline-start" /> }
]

function resolveUnbindPolicy(raw: unknown): SoftwarePolicyFormState['unbindPolicy'] {
  if (raw === 'reset' || raw === 'add' || raw === 'subtract') return raw
  return 'clear'
}

function formFromSoftware(sw: SoftwareSummary): SoftwarePolicyFormState {
  const s = sw.settings || {}
  let registerPolicy: SoftwarePolicyFormState['registerPolicy'] = 'open'
  if (s.register_policy === 'disabled' || s.register_policy === 'require_key') {
    registerPolicy = s.register_policy
  }
  return {
    name: sw.name,
    description: String(s.description || ''),
    registerPolicy,
    verifyInterval: s.verify_interval ? String(s.verify_interval) : '',
    sessionTimeout: s.session_timeout ? String(s.session_timeout) : '',
    unbindPolicy: resolveUnbindPolicy(s.unbind_policy),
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
    attestDigests: Array.isArray(s.attest_digests) ? s.attest_digests.map(String).join('\n') : '',
    attestProbes: Array.isArray(s.attest_probes)
      ? s.attest_probes
          .map((item) => `${item.offset}:${item.length}:${item.digest}`)
          .join('\n')
      : ''
  }
}

export function SoftwareSettingsDialog() {
  const {
    apps,
    currentUser,
    softwareSettingsTargetId,
    getCallOptions,
    updateAppSummary,
    removeAppSummary,
    closeSoftwareSettings
  } = useAppStore()

  const software = useMemo(
    () =>
      softwareSettingsTargetId
        ? apps.find((a) => a.id === softwareSettingsTargetId) || null
        : null,
    [apps, softwareSettingsTargetId]
  )

  const canDelete = hasPermission(currentUser, 'software_manage')
  const baseline = useMemo(() => (software ? formFromSoftware(software) : null), [software])

  const [section, setSection] = useState<SectionId>('general')
  const [form, setForm] = useState<SoftwarePolicyFormState | null>(null)
  const [defaults, setDefaults] = useState<{
    verify_interval?: number
    session_timeout?: number
  } | null>(null)
  const [defaultsError, setDefaultsError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    setForm(baseline)
    setSaveError(null)
  }, [baseline])

  useEffect(() => {
    if (softwareSettingsTargetId) {
      setSection('general')
    }
  }, [softwareSettingsTargetId])

  useEffect(() => {
    if (!software) {
      setDefaults(null)
      setDefaultsError(null)
      return
    }
    let active = true
    setDefaultsError(null)
    void invokeSoftwareAction<{ verify_interval?: number; session_timeout?: number }>(
      getCallOptions(),
      software,
      'policy_defaults',
      {}
    )
      .then((res) => {
        if (active) setDefaults(res)
      })
      .catch((err) => {
        if (!active) return
        setDefaults(null)
        setDefaultsError(err instanceof ApiError ? err.message : '读取默认策略失败')
      })
    return () => {
      active = false
    }
  }, [software, getCallOptions])

  const isDirty = useMemo(() => {
    if (!baseline || !form) return false
    return (Object.keys(baseline) as Array<keyof SoftwarePolicyFormState>).some(
      (k) => form[k] !== baseline[k]
    )
  }, [baseline, form])

  const updateField = useCallback(
    <K extends keyof SoftwarePolicyFormState>(key: K, value: SoftwarePolicyFormState[K]) => {
      setForm((prev) => (prev ? { ...prev, [key]: value } : prev))
      setSaveError(null)
    },
    []
  )

  const handleSave = useCallback(async () => {
    if (!software || !form) return
    const nextName = form.name.trim()
    if (!nextName) {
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
      if (
        !Number.isInteger(offset) ||
        offset < 0 ||
        !Number.isInteger(length) ||
        length < 1 ||
        !digest
      ) {
        setSaveError('区间抽检 offset/length/digest 无效')
        return
      }
      parsedProbes.push({ offset, length, digest })
    }

    setSaving(true)
    setSaveError(null)
    try {
      const updated = await editSoftware(getCallOptions(), software, nextName, {
        ...software.settings,
        description: form.description.trim(),
        register_policy: form.registerPolicy,
        verify_interval: form.verifyInterval.trim() ? Number(form.verifyInterval) : null,
        session_timeout: form.sessionTimeout.trim() ? Number(form.sessionTimeout) : null,
        unbind_policy: form.unbindPolicy,
        unbind_hours: form.unbindHours.trim() ? Number(form.unbindHours) : null,
        unbind_cooldown_hours: form.unbindCooldownHours.trim()
          ? Number(form.unbindCooldownHours)
          : 0,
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
      updateAppSummary(updated)
      toast.success('设置已保存')
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }, [software, form, getCallOptions, updateAppSummary])

  useEffect(() => {
    if (!software) return
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        if (!isDirty || saving) return
        e.preventDefault()
        void handleSave()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [software, isDirty, saving, handleSave])

  return (
    <>
      <Dialog
        open={Boolean(software)}
        onOpenChange={(open) => {
          if (!open) closeSoftwareSettings()
        }}
      >
        <DialogContent className="flex h-[540px] max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[720px]">
          <DialogTitle className="sr-only">
            {software ? `软件设置 · ${software.name}` : '软件设置'}
          </DialogTitle>
          <DialogDescription className="sr-only">管理软件策略与接入配置</DialogDescription>

          {software && form && (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <nav className="flex w-44 shrink-0 flex-col border-r bg-sidebar/60 p-3">
                <div className="flex items-center justify-between gap-1.5 px-2.5 pb-2.5">
                  <span className="truncate text-sm font-semibold text-foreground">
                    {software.name}
                  </span>
                  {!software.enabled && (
                    <Badge variant="secondary" className="h-4 shrink-0 px-1 text-[10px]">
                      停用
                    </Badge>
                  )}
                </div>
                <div className="flex flex-col gap-1 overflow-y-auto">
                  {NAV_ITEMS.map((item) => {
                    const active = section === item.id
                    return (
                      <Button
                        key={item.id}
                        type="button"
                        variant={active ? 'secondary' : 'ghost'}
                        size="sm"
                        onClick={() => setSection(item.id)}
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
                <ScrollArea className="min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]>div]:!block">
                  <div className="flex flex-col gap-5 p-6">
                    {saveError && (
                      <Alert variant="destructive">
                        <AlertCircle />
                        <AlertDescription>{saveError}</AlertDescription>
                      </Alert>
                    )}

                    {section === 'general' && (
                      <div className="flex flex-col gap-5">
                        <h2 className="text-sm font-semibold">常规</h2>

                        <FieldGroup className="gap-4">
                          <Field>
                            <FieldLabel htmlFor="sw-name">软件名称</FieldLabel>
                            <Input
                              id="sw-name"
                              value={form.name}
                              onChange={(e) => updateField('name', e.target.value)}
                            />
                          </Field>
                          <Field>
                            <FieldLabel htmlFor="sw-desc">描述</FieldLabel>
                            <Textarea
                              id="sw-desc"
                              rows={3}
                              value={form.description}
                              onChange={(e) => updateField('description', e.target.value)}
                              placeholder="可选"
                            />
                          </Field>
                        </FieldGroup>

                        {canDelete && (
                          <>
                            <Separator />
                            <div className="flex items-center justify-between gap-4">
                              <span className="text-sm font-medium text-destructive">删除软件</span>
                              <Button
                                size="sm"
                                variant="destructive"
                                onClick={() => setConfirmDelete(true)}
                              >
                                <Trash2 data-icon="inline-start" />
                                删除
                              </Button>
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    {section === 'policy' && (
                      <PolicySection
                        form={form}
                        defaults={defaults}
                        defaultsError={defaultsError}
                        onChange={updateField}
                      />
                    )}

                    {section === 'security' && (
                      <SecuritySection form={form} onChange={updateField} />
                    )}

                    {section === 'integration' && <SdkSection software={software} />}
                  </div>
                </ScrollArea>

                {isDirty && (
                  <div className="flex shrink-0 items-center justify-between gap-3 border-t bg-muted/20 px-6 py-2.5">
                    <span className="text-xs text-muted-foreground">有未保存的更改</span>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={saving}
                        onClick={() => {
                          setForm(baseline)
                          setSaveError(null)
                        }}
                      >
                        <RotateCcw data-icon="inline-start" />
                        还原
                      </Button>
                      <Button size="sm" disabled={saving} onClick={() => void handleSave()}>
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
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除软件</AlertDialogTitle>
            <AlertDialogDescription>
              删除「{software?.name}」及其全部业务数据，此操作无法撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={async () => {
                if (!software) return
                setDeleting(true)
                try {
                  await deleteSoftware(getCallOptions(), software)
                  removeAppSummary(software.id)
                  toast.success(`已删除「${software.name}」`)
                  setConfirmDelete(false)
                } catch (err) {
                  toast.error(err instanceof ApiError ? err.message : '删除失败')
                } finally {
                  setDeleting(false)
                }
              }}
            >
              {deleting && <Spinner data-icon="inline-start" />}
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
