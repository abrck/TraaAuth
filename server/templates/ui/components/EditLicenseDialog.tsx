import React, { useEffect, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldContent,
  FieldGroup,
  FieldLabel,
  FieldTitle,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Switch,
  useTraa
} from '@traa/ui'
import {
  assignOptionalNumber,
  DURATION_UNIT_OPTIONS,
  durationToHours,
  invokeInChunks,
  parseOptionalNumber,
  type CardTypeRecord,
  type DurationUnit,
  type LicenseRecord
} from '../lib/format'
import { ErrorAlert, SeatModeFields } from './FormFields'

const EMPTY_BATCH_FORM = {
  adjust: 'keep',
  amount: '',
  unit: 'day' as DurationUnit,
  owner: '',
  seat_mode: '__keep__',
  max_devices: '',
  max_users: '',
  unbinds: '',
  require_user: false,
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
  const isBatch = Boolean(cards && cards.length > 1)
  const [form, setForm] = useState(EMPTY_BATCH_FORM)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!cards || cards.length === 0) return
    setSubmitError(null)
    setShowAdvanced(false)
    if (cards.length > 1) {
      setForm(EMPTY_BATCH_FORM)
      return
    }
    const card = cards[0]
    setForm({
      adjust: 'keep',
      amount: '',
      unit: 'day',
      owner: card.owner || '',
      seat_mode: card.seat_mode,
      max_devices: card.seat_mode === 'unlimited' ? '0' : String(card.max_devices),
      max_users: String(card.max_users),
      unbinds: String(card.unbinds),
      require_user: Boolean(card.require_user),
      card_type_id: card.card_type_id || '__keep__',
      note: card.note || ''
    })
  }, [cards])

  const needsAmount = form.adjust !== 'keep' && form.adjust !== 'permanent'
  const showMaxDevices = form.seat_mode !== 'unlimited'
  const showUnbinds = form.seat_mode === 'node_locked' || (isBatch && form.seat_mode === '__keep__')

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!cards || cards.length === 0) return
    let amount: number | undefined
    if (needsAmount) {
      const hours = durationToHours(form.amount, form.unit)
      if (hours === null) {
        setSubmitError('请填写有效的正整数时长（总计不超过 876,000 小时）')
        return
      }
      amount = hours
    }
    const maxDev = parseOptionalNumber(form.max_devices)
    if (
      showMaxDevices &&
      form.max_devices.trim() !== '' &&
      (maxDev === undefined || !Number.isInteger(maxDev) || maxDev < 1 || maxDev > 200)
    ) {
      setSubmitError('设备/席位上限须为 1–200 的整数')
      return
    }
    const maxUsers = parseOptionalNumber(form.max_users)
    if (
      form.max_users.trim() !== '' &&
      (maxUsers === undefined || !Number.isInteger(maxUsers) || maxUsers < 0 || maxUsers > 500)
    ) {
      setSubmitError('成员上限须为 0–500 的整数')
      return
    }
    const unbinds = parseOptionalNumber(form.unbinds)
    if (
      showUnbinds &&
      form.unbinds.trim() !== '' &&
      (unbinds === undefined || !Number.isInteger(unbinds) || unbinds < 0 || unbinds > 99)
    ) {
      setSubmitError('自助解绑次数须为 0–99 的整数')
      return
    }
    setSaving(true)
    setSubmitError(null)
    try {
      const baseInput: Record<string, unknown> = { adjust: form.adjust }
      if (needsAmount && amount !== undefined) baseInput.amount = amount
      if (form.seat_mode !== '__keep__') {
        baseInput.seat_mode = form.seat_mode
      }
      if (form.seat_mode === 'unlimited') {
        baseInput.max_devices = 0
      } else if (showMaxDevices) {
        assignOptionalNumber(baseInput, 'max_devices', form.max_devices)
      }
      assignOptionalNumber(baseInput, 'max_users', form.max_users)
      if (!isBatch) {
        baseInput.require_user = form.require_user
      }
      if (showUnbinds) {
        assignOptionalNumber(baseInput, 'unbinds', form.unbinds)
      }
      if (form.card_type_id && form.card_type_id !== '__keep__') {
        baseInput.card_type_id = form.card_type_id
      }
      if (!isBatch || form.owner.trim() !== '') {
        baseInput.owner = form.owner.trim()
      }
      if (!isBatch || form.note.trim() !== '') baseInput.note = form.note

      const ids = cards.map((c) => c.id)
      const res = await invokeInChunks(traa, 'edit_license', ids, baseInput)
      if (!res.error) {
        void traa.toast(isBatch ? `已更新 ${res.changed} 张卡密` : '已保存', 'success')
        onClose()
        onSaved()
      } else if (res.doneChunks > 0) {
        onSaved()
        setSubmitError(
          `已更新 ${res.doneChunks} 批共 ${res.changed} 张，第 ${res.doneChunks + 1} 批失败：${res.error}`
        )
      } else {
        setSubmitError(res.error)
      }
    } finally {
      setSaving(false)
    }
  }

  const numPh = (fallback: string) => (isBatch ? '留空保持原值' : fallback)

  return (
    <Dialog open={Boolean(cards && cards.length > 0)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>{isBatch ? `批量编辑 / 续期（${cards?.length} 张）` : '编辑卡密'}</DialogTitle>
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
                    <SelectItem value="permanent">设为永久</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel htmlFor="edit-amount">调整时长</FieldLabel>
              <div className="flex items-center gap-2">
                <Input
                  id="edit-amount"
                  type="number"
                  min={1}
                  className="flex-1 font-mono tabular-nums"
                  disabled={!needsAmount}
                  value={needsAmount ? form.amount : ''}
                  onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
                  placeholder={form.adjust === 'permanent' ? '永久有效' : undefined}
                />
                {needsAmount && (
                  <Select
                    value={form.unit}
                    onValueChange={(v) => setForm((f) => ({ ...f, unit: v as DurationUnit }))}
                  >
                    <SelectTrigger aria-label="时间单位" className="w-24 shrink-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectGroup>
                        {DURATION_UNIT_OPTIONS.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                )}
              </div>
            </Field>

            <Field>
              <FieldLabel htmlFor="edit-owner">归属账号</FieldLabel>
              <Input
                id="edit-owner"
                className="font-mono text-xs"
                value={form.owner}
                onChange={(e) => setForm((f) => ({ ...f, owner: e.target.value }))}
                placeholder={isBatch ? '留空保持不变' : '留空解除归属'}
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

            <div className="sm:col-span-2">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <ChevronDown
                  className={cn('size-3.5 transition-transform', showAdvanced && 'rotate-180')}
                />
                策略调整（卡种、席位模式、上限、成员上限）
              </button>
            </div>

            {showAdvanced && (
              <>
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

                <SeatModeFields
                  idPrefix="edit"
                  seatMode={form.seat_mode}
                  maxDevices={form.max_devices}
                  allowKeep={isBatch}
                  maxDevicesPlaceholder={numPh('1')}
                  onSeatModeChange={(nextMode, nextMax) =>
                    setForm((f) => ({ ...f, seat_mode: nextMode, max_devices: nextMax }))
                  }
                  onMaxDevicesChange={(v) => setForm((f) => ({ ...f, max_devices: v }))}
                />

                {showUnbinds && (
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
                )}

                <Field>
                  <FieldLabel htmlFor="edit-max-users">成员上限（1 独享 / 0 不限）</FieldLabel>
                  <Input
                    id="edit-max-users"
                    type="number"
                    min={0}
                    max={500}
                    value={form.max_users}
                    onChange={(e) => setForm((f) => ({ ...f, max_users: e.target.value }))}
                    placeholder={numPh('1')}
                  />
                </Field>

                {!isBatch && (
                  <Field
                    orientation="horizontal"
                    className="items-center justify-between rounded-lg border px-3 py-2 sm:col-span-2"
                  >
                    <FieldContent>
                      <FieldTitle className="text-xs">仅限账号使用（禁止卡密直登）</FieldTitle>
                    </FieldContent>
                    <Switch
                      checked={form.require_user}
                      onCheckedChange={(v) => setForm((f) => ({ ...f, require_user: Boolean(v) }))}
                    />
                  </Field>
                )}
              </>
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
