import React, { useEffect, useState } from 'react'
import { AlertCircle, Copy } from 'lucide-react'
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  ScrollArea,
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
  formatCardTypeSummary,
  parseOptionalNumber,
  type CardTypeRecord,
  type LicenseRecord
} from '../lib/format'
import { ErrorAlert } from './FormFields'

export function IssueLicenseModal({
  open,
  cardTypes,
  initialCardTypeId,
  onClose,
  onIssued
}: {
  open: boolean
  cardTypes: CardTypeRecord[]
  initialCardTypeId?: string
  onClose: () => void
  onIssued: (cards: LicenseRecord[]) => void
}) {
  const traa = useTraa()
  const enabledTypes = cardTypes.filter((ct) => ct.enabled !== false)
  const [selectedCardTypeId, setSelectedCardTypeId] = useState('')
  const [count, setCount] = useState('1')
  const [customKey, setCustomKey] = useState('')
  const [prefix, setPrefix] = useState('')
  const [length, setLength] = useState('16')
  const [unbinds, setUnbinds] = useState('1')
  const [maxUsers, setMaxUsers] = useState('1')
  const [requireUser, setRequireUser] = useState(false)
  const [owner, setOwner] = useState('')
  const [note, setNote] = useState('')
  const [countError, setCountError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [issuing, setIssuing] = useState(false)

  useEffect(() => {
    if (!open) return
    setCountError(null)
    setSubmitError(null)
    setCount('1')
    setCustomKey('')
    setPrefix('')
    setLength('16')
    setUnbinds('1')
    setMaxUsers('1')
    setRequireUser(false)
    setOwner('')
    setNote('')
    const preferred =
      initialCardTypeId && enabledTypes.some((ct) => ct.id === initialCardTypeId)
        ? initialCardTypeId
        : enabledTypes[0]?.id || ''
    setSelectedCardTypeId(preferred)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialCardTypeId])

  useEffect(() => {
    if (!open) return
    if (selectedCardTypeId && enabledTypes.some((ct) => ct.id === selectedCardTypeId)) return
    setSelectedCardTypeId(enabledTypes[0]?.id || '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cardTypes])

  const selectedType = enabledTypes.find((ct) => ct.id === selectedCardTypeId) || null
  const parsedCount = parseOptionalNumber(count)
  const useCustomKey = parsedCount === 1 && Boolean(customKey.trim())

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedType) {
      setSubmitError('请先选择所属卡种')
      return
    }
    if (!parsedCount || !Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 100) {
      setCountError('发卡数量须为 1–100 的整数')
      return
    }
    setCountError(null)
    setSubmitError(null)
    setIssuing(true)
    try {
      const input: Record<string, unknown> = {
        card_type_id: selectedType.id,
        count: parsedCount
      }
      if (useCustomKey) {
        input.key = customKey.trim()
      } else {
        if (prefix.trim()) input.prefix = prefix.trim()
        assignOptionalNumber(input, 'length', length)
      }
      if (selectedType.seat_mode === 'node_locked') {
        assignOptionalNumber(input, 'unbinds', unbinds)
      }
      assignOptionalNumber(input, 'max_users', maxUsers)
      if (!selectedType.require_user && requireUser) {
        input.require_user = true
      }
      if (owner.trim()) input.owner = owner.trim()
      if (note.trim()) input.note = note.trim()

      const res = await traa.invoke<{ items?: LicenseRecord[] }>('issue_many', input)
      const generated = Array.isArray(res.items) ? res.items : []
      onClose()
      if (generated.length === 1 && generated[0]?.key) {
        const copied = await traa.copy(generated[0].key)
        void traa.toast(
          copied ? `已生成并复制：${generated[0].key}` : `已生成：${generated[0].key}`,
          'success'
        )
        onIssued([])
      } else {
        onIssued(generated)
        void traa.toast(`已生成 ${generated.length} 张卡密`, 'success')
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : '生成失败')
    } finally {
      setIssuing(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>生成卡密</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {enabledTypes.length === 0 ? (
            <Alert variant="destructive">
              <AlertCircle />
              <AlertDescription>
                当前没有可用的卡种。请先在「卡种管理」中新建或启用至少一个卡种后再发卡。
              </AlertDescription>
            </Alert>
          ) : (
            <>
              <FieldGroup className="gap-3.5">
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                  <Field className="sm:col-span-2">
                    <FieldLabel htmlFor="issue-card-type">所属卡种</FieldLabel>
                    <Select value={selectedCardTypeId} onValueChange={setSelectedCardTypeId}>
                      <SelectTrigger id="issue-card-type" className="w-full">
                        <SelectValue placeholder="请选择卡种" />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        <SelectGroup>
                          {enabledTypes.map((ct) => (
                            <SelectItem key={ct.id} value={ct.id}>
                              {ct.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>

                  <Field data-invalid={Boolean(countError) || undefined}>
                    <FieldLabel htmlFor="issue-count">发卡数量</FieldLabel>
                    <Input
                      id="issue-count"
                      type="number"
                      min={1}
                      max={100}
                      className="font-mono tabular-nums"
                      aria-invalid={Boolean(countError) || undefined}
                      value={count}
                      onChange={(e) => {
                        setCount(e.target.value)
                        setCountError(null)
                      }}
                    />
                    {countError && <FieldError>{countError}</FieldError>}
                  </Field>
                </div>
                {selectedType && (
                  <FieldDescription className="-mt-1.5">
                    {formatCardTypeSummary(selectedType)}
                  </FieldDescription>
                )}
              </FieldGroup>

              <Separator />

              <FieldGroup className="gap-3.5">
                {parsedCount === 1 && (
                  <Field>
                    <FieldLabel htmlFor="issue-key">自定义卡密（可选）</FieldLabel>
                    <Input
                      id="issue-key"
                      className="font-mono text-xs"
                      value={customKey}
                      onChange={(e) => setCustomKey(e.target.value)}
                      placeholder="留空按前缀与长度随机生成"
                    />
                  </Field>
                )}

                {!useCustomKey && (
                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="issue-prefix">卡密前缀（可选）</FieldLabel>
                      <Input
                        id="issue-prefix"
                        className="font-mono text-xs"
                        value={prefix}
                        onChange={(e) => setPrefix(e.target.value)}
                        placeholder="如 PRO-"
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="issue-length">随机总长度</FieldLabel>
                      <Input
                        id="issue-length"
                        type="number"
                        min={8}
                        max={64}
                        className="font-mono tabular-nums"
                        value={length}
                        onChange={(e) => setLength(e.target.value)}
                      />
                    </Field>
                  </div>
                )}

                <div
                  className={
                    selectedType?.seat_mode === 'node_locked'
                      ? 'grid grid-cols-1 gap-3.5 sm:grid-cols-2'
                      : 'grid grid-cols-1 gap-3.5'
                  }
                >
                  {selectedType?.seat_mode === 'node_locked' && (
                    <Field>
                      <FieldLabel htmlFor="issue-unbinds">自助解绑次数</FieldLabel>
                      <Input
                        id="issue-unbinds"
                        type="number"
                        min={0}
                        max={99}
                        className="font-mono tabular-nums"
                        value={unbinds}
                        onChange={(e) => setUnbinds(e.target.value)}
                      />
                    </Field>
                  )}
                  <Field>
                    <FieldLabel htmlFor="issue-max-users">成员上限（1 独享 / 0 不限）</FieldLabel>
                    <Input
                      id="issue-max-users"
                      type="number"
                      min={0}
                      max={500}
                      className="font-mono tabular-nums"
                      value={maxUsers}
                      onChange={(e) => setMaxUsers(e.target.value)}
                    />
                  </Field>
                </div>

                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="issue-owner">归属账号（可选）</FieldLabel>
                    <Input
                      id="issue-owner"
                      className="font-mono text-xs"
                      value={owner}
                      onChange={(e) => setOwner(e.target.value)}
                      placeholder="填写已有用户名"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="issue-note">备注（可选）</FieldLabel>
                    <Input
                      id="issue-note"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="渠道或批次备注"
                    />
                  </Field>
                </div>

                {selectedType && !selectedType.require_user && (
                  <label
                    htmlFor="issue-require-user"
                    className="flex cursor-pointer items-center justify-between gap-4 py-0.5 text-sm"
                  >
                    <span>仅限账号使用（禁止卡密直登）</span>
                    <Switch
                      id="issue-require-user"
                      checked={requireUser}
                      onCheckedChange={(v) => setRequireUser(Boolean(v))}
                    />
                  </label>
                )}
              </FieldGroup>
            </>
          )}

          {submitError && <ErrorAlert message={submitError} />}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={issuing || !selectedType}>
              {issuing && <Spinner data-icon="inline-start" />}
              生成
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function IssuedResultModal({
  cards,
  onClose
}: {
  cards: LicenseRecord[] | null
  onClose: () => void
}) {
  const traa = useTraa()

  return (
    <Dialog open={Boolean(cards && cards.length > 0)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>已生成 {cards?.length || 0} 张卡密</DialogTitle>
        </DialogHeader>
        <ScrollArea className="max-h-72 rounded-md border bg-muted/40">
          <pre className="p-3 font-mono text-xs">{cards?.map((c) => c.key).join('\n')}</pre>
        </ScrollArea>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={async () => {
              if (!cards) return
              if (await traa.copy(cards.map((c) => c.key).join('\n'))) {
                void traa.toast('已复制全部卡密', 'success')
              }
            }}
          >
            <Copy data-icon="inline-start" />
            复制全部
          </Button>
          <Button onClick={onClose}>完成</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
