import React, { useEffect, useState } from 'react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldTitle,
  Input,
  Spinner,
  Switch,
  useTraa
} from '@traa/ui'
import {
  assignOptionalNumber,
  parseEntitlements,
  type CardTypeRecord
} from '../lib/format'
import { ErrorAlert } from './FormFields'

const EMPTY_FORM = {
  name: '',
  enabled: true,
  hours: '',
  prefix: '',
  length: '16',
  max_devices: '1',
  unbinds: '1',
  entitlements: '',
  note: ''
}

export function CardTypeDialog({
  open,
  editing,
  onClose,
  onSaved
}: {
  open: boolean
  editing: CardTypeRecord | null
  onClose: () => void
  onSaved: () => void
}) {
  const traa = useTraa()
  const [form, setForm] = useState(EMPTY_FORM)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setSubmitError(null)
    if (!editing) {
      setForm(EMPTY_FORM)
      return
    }
    setForm({
      name: editing.name || '',
      enabled: editing.enabled !== false,
      hours: editing.hours !== undefined ? String(editing.hours) : '',
      prefix: editing.prefix || '',
      length: editing.length !== undefined ? String(editing.length) : '16',
      max_devices: editing.max_devices !== undefined ? String(editing.max_devices) : '1',
      unbinds: editing.unbinds !== undefined ? String(editing.unbinds) : '1',
      entitlements: Array.isArray(editing.entitlements) ? editing.entitlements.join(', ') : '',
      note: editing.note || ''
    })
  }, [open, editing])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = form.name.trim()
    if (!trimmed) {
      setSubmitError('请填写卡种名称')
      return
    }
    setSaving(true)
    setSubmitError(null)
    try {
      const payload: Record<string, unknown> = {
        name: trimmed,
        enabled: form.enabled,
        note: form.note.trim(),
        entitlements: parseEntitlements(form.entitlements)
      }
      if (editing) payload.id = editing.id
      assignOptionalNumber(payload, 'hours', form.hours)
      assignOptionalNumber(payload, 'length', form.length)
      assignOptionalNumber(payload, 'max_devices', form.max_devices)
      assignOptionalNumber(payload, 'unbinds', form.unbinds)
      if (form.prefix.trim()) payload.prefix = form.prefix.trim()

      await traa.invoke('save_card_type', payload)
      void traa.toast(editing ? '卡种已更新' : '卡种已创建', 'success')
      onClose()
      onSaved()
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[580px]">
        <DialogHeader>
          <DialogTitle>{editing ? `编辑卡种 · ${editing.name}` : '新建卡种'}</DialogTitle>
          <DialogDescription>
            启用状态与功能权益会实时生效于所有已有卡密；时长、设备上限、解绑次数、前缀与长度仅作用于后续新发卡密。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <FieldGroup className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="ct-name">卡种名称</FieldLabel>
              <Input
                id="ct-name"
                autoFocus
                value={form.name}
                onChange={(e) => {
                  setForm((f) => ({ ...f, name: e.target.value }))
                  setSubmitError(null)
                }}
                placeholder="如 天卡 / 专业版月卡 / 永久卡"
              />
            </Field>

            <Field
              orientation="horizontal"
              className="items-center justify-between rounded-lg border px-3 py-2"
            >
              <FieldContent>
                <FieldTitle className="text-xs">启用状态</FieldTitle>
                <FieldDescription className="text-xs">停用后禁止发卡并暂停登录</FieldDescription>
              </FieldContent>
              <Switch
                checked={form.enabled}
                onCheckedChange={(v) => setForm((f) => ({ ...f, enabled: Boolean(v) }))}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="ct-hours">有效时长（小时）</FieldLabel>
              <Input
                id="ct-hours"
                type="number"
                min={1}
                value={form.hours}
                onChange={(e) => setForm((f) => ({ ...f, hours: e.target.value }))}
                placeholder="留空为永久卡"
              />
              <FieldDescription>限时卡从首次激活起计。</FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="ct-devices">设备上限</FieldLabel>
              <Input
                id="ct-devices"
                type="number"
                min={0}
                max={200}
                value={form.max_devices}
                onChange={(e) => setForm((f) => ({ ...f, max_devices: e.target.value }))}
                placeholder="1"
              />
              <FieldDescription>填 0 表示不限设备。</FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="ct-prefix">前缀</FieldLabel>
              <Input
                id="ct-prefix"
                value={form.prefix}
                onChange={(e) => setForm((f) => ({ ...f, prefix: e.target.value }))}
                placeholder="可选，如 PRO-"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="ct-length">含前缀总长度</FieldLabel>
              <Input
                id="ct-length"
                type="number"
                min={8}
                max={64}
                value={form.length}
                onChange={(e) => setForm((f) => ({ ...f, length: e.target.value }))}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="ct-unbinds">自助解绑次数</FieldLabel>
              <Input
                id="ct-unbinds"
                type="number"
                min={0}
                max={99}
                value={form.unbinds}
                onChange={(e) => setForm((f) => ({ ...f, unbinds: e.target.value }))}
                placeholder="1"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="ct-note">备注</FieldLabel>
              <Input
                id="ct-note"
                value={form.note}
                onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
                placeholder="可选"
              />
            </Field>

            <Field className="sm:col-span-2">
              <FieldLabel htmlFor="ct-entitlements">功能权益（逗号分隔）</FieldLabel>
              <Input
                id="ct-entitlements"
                className="font-mono text-xs"
                value={form.entitlements}
                onChange={(e) => setForm((f) => ({ ...f, entitlements: e.target.value }))}
                placeholder="可选，如 export_4k, ai_assist（归属该卡种的卡密自动继承）"
              />
            </Field>
          </FieldGroup>

          {submitError && <ErrorAlert message={submitError} />}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Spinner data-icon="inline-start" />}
              保存
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
