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
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  useTraa
} from '@traa/ui'
import {
  assignOptionalNumber,
  isPasswordAuthEnabled,
  parseOptionalNumber,
  type CardTypeRecord,
  type LicenseRecord
} from '../lib/format'
import { ErrorAlert } from './FormFields'

const EMPTY_BATCH_FORM = {
  adjust: 'keep',
  amount: '',
  owner: '',
  max_devices: '',
  unbinds: '',
  card_type_id: '__keep__',
  note: ''
}

export function EditLicenseModal({
  cards,
  cardTypes,
  onClose,
  onSaved
}: {
  cards: LicenseRecord[] | null
  cardTypes: CardTypeRecord[]
  onClose: () => void
  onSaved: () => void
}) {
  const traa = useTraa()
  const showOwner = isPasswordAuthEnabled(traa.software?.settings)
  const isBatch = Boolean(cards && cards.length > 1)
  const [form, setForm] = useState(EMPTY_BATCH_FORM)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!cards || cards.length === 0) return
    setSubmitError(null)
    if (cards.length > 1) {
      setForm(EMPTY_BATCH_FORM)
      return
    }
    const card = cards[0]
    setForm({
      adjust: 'keep',
      amount: '',
      owner: card.owner || '',
      max_devices: card.max_devices !== undefined ? String(card.max_devices) : '1',
      unbinds: card.unbinds !== undefined ? String(card.unbinds) : '1',
      card_type_id: card.card_type_id || '__keep__',
      note: card.note || ''
    })
  }, [cards])

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!cards || cards.length === 0) return
    const amount = parseOptionalNumber(form.amount)
    if (form.adjust !== 'keep' && (amount === undefined || !Number.isInteger(amount) || amount < 1)) {
      setSubmitError('请填写有效的调整时长（正整数小时）')
      return
    }
    const maxDev = parseOptionalNumber(form.max_devices)
    if (form.max_devices.trim() !== '' && (maxDev === undefined || !Number.isInteger(maxDev) || maxDev < 0 || maxDev > 200)) {
      setSubmitError('设备上限须为 0–200 的整数')
      return
    }
    const unbinds = parseOptionalNumber(form.unbinds)
    if (form.unbinds.trim() !== '' && (unbinds === undefined || !Number.isInteger(unbinds) || unbinds < 0 || unbinds > 99)) {
      setSubmitError('自助解绑次数须为 0–99 的整数')
      return
    }
    setSaving(true)
    setSubmitError(null)
    try {
      const baseInput: Record<string, unknown> = { adjust: form.adjust }
      if (amount !== undefined && form.adjust !== 'keep') baseInput.amount = amount
      assignOptionalNumber(baseInput, 'max_devices', form.max_devices)
      assignOptionalNumber(baseInput, 'unbinds', form.unbinds)
      if (form.card_type_id && form.card_type_id !== '__keep__') {
        baseInput.card_type_id = form.card_type_id
      }
      if (showOwner && (!isBatch || form.owner.trim() !== '')) {
        baseInput.owner = form.owner.trim()
      }
      if (!isBatch || form.note.trim() !== '') baseInput.note = form.note

      const ids = cards.map((c) => c.id)
      let changed = 0
      for (let i = 0; i < ids.length; i += 20) {
        const res = await traa.invoke<{ changed?: number }>('edit_license', {
          ...baseInput,
          ids: ids.slice(i, i + 20)
        })
        changed += res.changed ?? 0
      }
      void traa.toast(isBatch ? `已更新 ${changed} 张卡密` : '已保存', 'success')
      onClose()
      onSaved()
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const numPh = (fallback: string) => (isBatch ? '留空保持原值' : fallback)

  return (
    <Dialog open={Boolean(cards && cards.length > 0)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{isBatch ? `批量编辑 / 续期（${cards?.length} 张）` : '编辑卡密'}</DialogTitle>
          <DialogDescription>
            {isBatch
              ? '留空的字段保持原值不变；调整时长或限额会使受影响卡密的在线会话失效。'
              : '调整时长、卡种或设备上限会使该卡当前在线会话失效；功能权益由所属卡种统一决定。'}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSave} className="flex flex-col gap-4">
          <FieldGroup className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="edit-adjust">时长调整</FieldLabel>
              <Select
                value={form.adjust}
                onValueChange={(v) => setForm((f) => ({ ...f, adjust: v }))}
              >
                <SelectTrigger id="edit-adjust" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    <SelectItem value="keep">保留时长</SelectItem>
                    <SelectItem value="add">续期</SelectItem>
                    <SelectItem value="subtract">减时</SelectItem>
                    <SelectItem value="set">重设时长</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel htmlFor="edit-amount">调整时长（小时）</FieldLabel>
              <Input
                id="edit-amount"
                type="number"
                disabled={form.adjust === 'keep'}
                value={form.amount}
                onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="edit-card-type">所属卡种</FieldLabel>
              <Select
                value={form.card_type_id}
                onValueChange={(v) => setForm((f) => ({ ...f, card_type_id: v }))}
              >
                <SelectTrigger id="edit-card-type" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    <SelectItem value="__keep__">保持原卡种</SelectItem>
                    {cardTypes.map((ct) => (
                      <SelectItem key={ct.id} value={ct.id} disabled={ct.enabled === false}>
                        {ct.name}
                        {ct.enabled === false ? '（已停用）' : ''}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel htmlFor="edit-devices">设备上限（0 为不限）</FieldLabel>
              <Input
                id="edit-devices"
                type="number"
                min={0}
                max={200}
                value={form.max_devices}
                onChange={(e) => setForm((f) => ({ ...f, max_devices: e.target.value }))}
                placeholder={numPh('1')}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="edit-unbinds">自助解绑次数</FieldLabel>
              <Input
                id="edit-unbinds"
                type="number"
                min={0}
                max={99}
                value={form.unbinds}
                onChange={(e) => setForm((f) => ({ ...f, unbinds: e.target.value }))}
                placeholder={numPh('1')}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="edit-note">备注</FieldLabel>
              <Input
                id="edit-note"
                value={form.note}
                onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
                placeholder={isBatch ? '留空保持原值' : undefined}
              />
            </Field>

            {showOwner && (
              <Field className="sm:col-span-2">
                <FieldLabel htmlFor="edit-owner">归属账号</FieldLabel>
                <Input
                  id="edit-owner"
                  className="font-mono text-xs"
                  value={form.owner}
                  onChange={(e) => setForm((f) => ({ ...f, owner: e.target.value }))}
                  placeholder={isBatch ? '留空保持原归属；填写用户名批量转移归属' : '留空将解除归属'}
                />
                {!isBatch && (
                  <FieldDescription>留空并保存将解除归属；填写用户名可转移至对应账号。</FieldDescription>
                )}
              </Field>
            )}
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
