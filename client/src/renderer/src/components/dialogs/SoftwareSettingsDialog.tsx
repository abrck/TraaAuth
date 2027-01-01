import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertCircle, Code2, KeyRound, RotateCcw, Save, SlidersHorizontal, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import {
  editSoftware,
  getApiErrorMessage,
  invokeSoftwareAction
} from '@/lib/api'
import { hasPermission, useAppStore } from '@/store/useAppStore'
import type { SoftwareSummary } from '@shared/types'
import {
  DeleteSoftwareAlertDialog,
  SidebarDialogLayout,
  type SidebarDialogNavItem
} from './DialogPrimitives'
import {
  PolicySection,
  type SoftwarePolicyFormState
} from './software-settings/PolicySections'
import { SdkSection } from './software-settings/SdkSection'

type SectionId = 'general' | 'policy' | 'integration'

const NAV_ITEMS: Array<SidebarDialogNavItem<SectionId>> = [
  { id: 'general', label: '常规', icon: <SlidersHorizontal data-icon="inline-start" /> },
  { id: 'policy', label: '认证与策略', icon: <KeyRound data-icon="inline-start" /> },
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
    maxAuthFailures:
      s.max_auth_failures !== undefined && s.max_auth_failures !== null
        ? String(s.max_auth_failures)
        : '15',
    authLockSeconds:
      s.auth_lock_seconds !== undefined && s.auth_lock_seconds !== null
        ? String(s.auth_lock_seconds)
        : '300'
  }
}

export function SoftwareSettingsDialog() {
  const {
    apps,
    currentUser,
    softwareSettingsTargetId,
    getCallOptions,
    updateAppSummary,
    closeSoftwareSettings
  } = useAppStore(
    useShallow((s) => ({
      apps: s.apps,
      currentUser: s.currentUser,
      softwareSettingsTargetId: s.softwareSettingsTargetId,
      getCallOptions: s.getCallOptions,
      updateAppSummary: s.updateAppSummary,
      closeSoftwareSettings: s.closeSoftwareSettings
    }))
  )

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
        setDefaultsError(getApiErrorMessage(err, '读取默认策略失败'))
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
        max_auth_failures: form.maxAuthFailures.trim() ? Number(form.maxAuthFailures) : 15,
        auth_lock_seconds: form.authLockSeconds.trim() ? Number(form.authLockSeconds) : 300
      })
      updateAppSummary(updated)
      toast.success('设置已保存')
    } catch (err) {
      setSaveError(getApiErrorMessage(err, '保存失败'))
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
      <SidebarDialogLayout
        open={Boolean(software)}
        onClose={closeSoftwareSettings}
        title={software ? `软件设置 · ${software.name}` : '软件设置'}
        description="管理软件策略与接入配置"
        sidebarHeader={
          software ? (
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
          ) : null
        }
        navItems={NAV_ITEMS}
        activeId={section}
        onSelect={setSection}
        contentClassName="h-[540px] sm:max-w-[720px]"
      >
        {software && form && (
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
        )}
      </SidebarDialogLayout>

      <DeleteSoftwareAlertDialog
        software={confirmDelete ? software : null}
        onClose={() => setConfirmDelete(false)}
      />
    </>
  )
}
