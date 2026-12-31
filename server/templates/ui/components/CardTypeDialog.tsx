import React, { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Spinner,
  Switch,
  useTraa
} from '@traa/ui'
import {
  assignOptionalNumber,
  DURATION_UNIT_OPTIONS,
  durationToHours,
  parseEntitlements,
  splitHoursToDuration,
  type CardTypeRecord,
  type DurationUnit,
  type SeatMode
} from '../lib/format'
import { ErrorAlert } from './FormFields'

type CardDurationUnit = DurationUnit | 'permanent'

interface CardTypeFormState {
  name: string
  durationValue: string
  durationUnit: CardDurationUnit
  seat_mode: SeatMode
  max_devices: string
  require_user: boolean
  entitlements: string[]
}

const EMPTY_FORM: CardTypeFormState = {
  name: '',
  durationValue: '1',
  durationUnit: 'month',
  seat_mode: 'node_locked',
  max_devices: '1',
  require_user: false,
  entitlements: []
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
  const [form, setForm] = useState<CardTypeFormState>(EMPTY_FORM)
  const [entInput, setEntInput] = useState('')
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setSubmitError(null)
    setEntInput('')
    if (!editing) {
      setForm(EMPTY_FORM)
      return
    }
    const dur = splitHoursToDuration(editing.hours)
    setForm({
      name: editing.name || '',
      durationValue: dur.value,
      durationUnit: dur.unit,
      seat_mode: editing.seat_mode,
      max_devices: editing.seat_mode === 'unlimited' ? '0' : String(editing.max_devices),
      require_user: Boolean(editing.require_user),
      entitlements: Array.isArray(editing.entitlements) ? [...editing.entitlements] : []
    })
  }, [open, editing])

  const commitEntitlements = (raw: string, base: string[]): string[] => {
    const tokens = parseEntitlements(raw)
    if (tokens.length === 0) return base
    const next = [...base]
    for (const token of tokens) {
      if (!next.includes(token)) next.push(token)
    }
    return next
  }

  const addEntitlementInput = () => {
    const next = commitEntitlements(entInput, form.entitlements)
    if (next !== form.entitlements) {
      setForm((f) => ({ ...f, entitlements: next }))
    }
    setEntInput('')
  }

  const removeEntitlement = (tag: string) => {
    setForm((f) => ({ ...f, entitlements: f.entitlements.filter((item) => item !== tag) }))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = form.name.trim()
    if (!trimmed) {
      setSubmitError('请填写卡种名称')
      return
    }

    let computedHours: number | undefined
    if (form.durationUnit !== 'permanent') {
      const hours = durationToHours(form.durationValue, form.durationUnit)
      if (hours === null) {
        setSubmitError('请填写有效的正整数时长（总计不超过 876,000 小时）')
        return
      }
      computedHours = hours
    }

    const finalEntitlements = commitEntitlements(entInput, form.entitlements)
    setSaving(true)
    setSubmitError(null)
    try {
      const payload: Record<string, unknown> = {
        name: trimmed,
        enabled: editing ? editing.enabled !== false : true,
        seat_mode: form.seat_mode,
        require_user: form.require_user,
        entitlements: finalEntitlements
      }
      if (editing) payload.id = editing.id
      if (computedHours !== undefined) payload.hours = computedHours
      if (form.seat_mode === 'unlimited') {
        payload.max_devices = 0
      } else {
        assignOptionalNumber(payload, 'max_devices', form.max_devices)
      }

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

  const isPermanent = form.durationUnit === 'permanent'

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>{editing ? `编辑卡种 · ${editing.name}` : '新建卡种'}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <FieldGroup className="gap-3.5">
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

            <Field>
              <FieldLabel htmlFor="ct-duration-value">有效时长</FieldLabel>
              <div className="flex items-center gap-2">
                {!isPermanent && (
                  <Input
                    id="ct-duration-value"
                    type="number"
                    min={1}
                    className="flex-1 font-mono tabular-nums"
                    value={form.durationValue}
                    onChange={(e) => {
                      setForm((f) => ({ ...f, durationValue: e.target.value }))
                      setSubmitError(null)
                    }}
                    placeholder="1"
                  />
                )}
                <Select
                  value={form.durationUnit}
                  onValueChange={(v) => {
                    const nextUnit = v as CardDurationUnit
                    setForm((f) => ({
                      ...f,
                      durationUnit: nextUnit,
                      durationValue:
                        nextUnit === 'permanent' ? '' : f.durationValue || '1'
                    }))
                    setSubmitError(null)
                  }}
                >
                  <SelectTrigger
                    id={isPermanent ? 'ct-duration-value' : 'ct-duration-unit'}
                    aria-label="时间单位"
                    className={isPermanent ? 'w-full' : 'w-28 shrink-0'}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectGroup>
                      {DURATION_UNIT_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                      <SelectItem value="permanent">永久</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
            </Field>
          </FieldGroup>

          <Separator />

          <FieldGroup className="gap-3.5">
            <div
              className={
                form.seat_mode === 'unlimited'
                  ? 'grid grid-cols-1 gap-3.5'
                  : 'grid grid-cols-1 gap-3.5 sm:grid-cols-2'
              }
            >
              <Field>
                <FieldLabel htmlFor="ct-seat-mode">席位模式</FieldLabel>
                <Select
                  value={form.seat_mode}
                  onValueChange={(v) => {
                    const next = v as SeatMode
                    setForm((f) => ({
                      ...f,
                      seat_mode: next,
                      max_devices:
                        next === 'unlimited'
                          ? '0'
                          : f.max_devices === '0' || !f.max_devices
                            ? '1'
                            : f.max_devices
                    }))
                  }}
                >
                  <SelectTrigger id="ct-seat-mode" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectGroup>
                      <SelectItem value="node_locked">设备锁定</SelectItem>
                      <SelectItem value="floating">浮动席位</SelectItem>
                      <SelectItem value="unlimited">不限席位</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>

              {form.seat_mode !== 'unlimited' && (
                <Field>
                  <FieldLabel htmlFor="ct-devices">
                    {form.seat_mode === 'floating' ? '并发席位上限' : '绑定设备上限'}
                  </FieldLabel>
                  <Input
                    id="ct-devices"
                    type="number"
                    min={1}
                    max={200}
                    className="font-mono tabular-nums"
                    value={form.max_devices}
                    onChange={(e) => setForm((f) => ({ ...f, max_devices: e.target.value }))}
                    placeholder="1"
                  />
                </Field>
              )}
            </div>

            <label
              htmlFor="ct-require-user"
              className="flex cursor-pointer items-center justify-between gap-4 py-0.5 text-sm"
            >
              <span>仅限账号使用（禁止卡密直登）</span>
              <Switch
                id="ct-require-user"
                checked={form.require_user}
                onCheckedChange={(v) => setForm((f) => ({ ...f, require_user: Boolean(v) }))}
              />
            </label>
          </FieldGroup>

          <Separator />

          <Field>
            <FieldLabel htmlFor="ct-entitlements">功能权益</FieldLabel>
            <div className="flex flex-col gap-2">
              <Input
                id="ct-entitlements"
                className="font-mono text-xs"
                value={entInput}
                onChange={(e) => {
                  const val = e.target.value
                  if (val.includes(',')) {
                    const next = commitEntitlements(val, form.entitlements)
                    setForm((f) => ({ ...f, entitlements: next }))
                    setEntInput('')
                  } else {
                    setEntInput(val)
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && entInput.trim()) {
                    e.preventDefault()
                    addEntitlementInput()
                  } else if (e.key === 'Backspace' && !entInput && form.entitlements.length > 0) {
                    setForm((f) => ({ ...f, entitlements: f.entitlements.slice(0, -1) }))
                  }
                }}
                onBlur={() => {
                  if (entInput.trim()) addEntitlementInput()
                }}
                placeholder="输入标识后按回车添加，如 pro、export_4k"
              />
              {form.entitlements.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {form.entitlements.map((tag) => (
                    <Badge key={tag} variant="secondary" className="gap-1 font-mono text-xs">
                      {tag}
                      <button
                        type="button"
                        aria-label={`移除 ${tag}`}
                        onClick={() => removeEntitlement(tag)}
                        className="rounded-xs hover:text-foreground"
                      >
                        <X className="size-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          </Field>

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
