import React, { useEffect, useState } from 'react'
import { AlertCircle, Copy, FileUp } from 'lucide-react'
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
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
  Spinner,
  Switch,
  Textarea,
  useTraa
} from '@traa/ui'
import { parseOptionalNumber, type LicenseRecord } from '../lib/format'
import { splitImportContent } from '../lib/importBatch'

export function IssueLicenseModal({
  open,
  onClose,
  onIssued
}: {
  open: boolean
  onClose: () => void
  onIssued: (cards: LicenseRecord[]) => void
}) {
  const traa = useTraa()
  const [form, setForm] = useState({
    count: '1',
    key: '',
    hours: '',
    length: '16',
    prefix: '',
    charset: 'alnum',
    max_devices: '',
    max_sessions: '',
    unbinds: '',
    note: ''
  })
  const [countError, setCountError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [issuing, setIssuing] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const count = parseOptionalNumber(form.count)
    if (!count || count < 1 || count > 100) {
      setCountError('发卡数量须在 1–100 之间')
      return
    }
    setCountError(null)
    setSubmitError(null)
    setIssuing(true)
    try {
      const input: Record<string, unknown> = { count, charset: form.charset }
      if (form.key.trim()) input.key = form.key.trim()
      const hours = parseOptionalNumber(form.hours)
      if (hours !== undefined) input.hours = hours
      const length = parseOptionalNumber(form.length)
      if (length !== undefined) input.length = length
      if (form.prefix.trim()) input.prefix = form.prefix.trim()
      const maxDevices = parseOptionalNumber(form.max_devices)
      if (maxDevices !== undefined) input.max_devices = maxDevices
      const maxSessions = parseOptionalNumber(form.max_sessions)
      if (maxSessions !== undefined) input.max_sessions = maxSessions
      const unbinds = parseOptionalNumber(form.unbinds)
      if (unbinds !== undefined) input.unbinds = unbinds
      if (form.note.trim()) input.note = form.note.trim()

      const res = await traa.invoke<{ items?: LicenseRecord[] }>('issue_many', input)
      const generated = Array.isArray(res.items) ? res.items : []
      onClose()
      onIssued(generated)
      void traa.toast(`已生成 ${generated.length} 张卡密`, 'success')
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : '生成失败')
    } finally {
      setIssuing(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[620px]">
        <DialogHeader>
          <DialogTitle>生成卡密</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <FieldGroup className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <Field data-invalid={Boolean(countError)}>
              <FieldLabel htmlFor="issue-count">发卡数量</FieldLabel>
              <Input
                id="issue-count"
                type="number"
                min={1}
                max={100}
                aria-invalid={Boolean(countError)}
                value={form.count}
                onChange={(e) => {
                  setForm((f) => ({ ...f, count: e.target.value }))
                  setCountError(null)
                }}
              />
              {countError && <FieldError>{countError}</FieldError>}
            </Field>

            <Field>
              <FieldLabel htmlFor="issue-hours">有效时长（小时）</FieldLabel>
              <Input
                id="issue-hours"
                type="number"
                min={1}
                value={form.hours}
                onChange={(e) => setForm((f) => ({ ...f, hours: e.target.value }))}
              />
              <FieldDescription>留空为永久卡，限时卡从首次登录起计。</FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="issue-key">指定卡密</FieldLabel>
              <Input
                id="issue-key"
                value={form.key}
                onChange={(e) => setForm((f) => ({ ...f, key: e.target.value }))}
              />
              <FieldDescription>仅生成 1 张时可用。</FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="issue-prefix">随机前缀</FieldLabel>
              <Input
                id="issue-prefix"
                value={form.prefix}
                onChange={(e) => setForm((f) => ({ ...f, prefix: e.target.value }))}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="issue-length">含前缀总长度</FieldLabel>
              <Input
                id="issue-length"
                type="number"
                min={8}
                max={64}
                value={form.length}
                onChange={(e) => setForm((f) => ({ ...f, length: e.target.value }))}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="issue-charset">字符集</FieldLabel>
              <Select
                value={form.charset}
                onValueChange={(v) => setForm((f) => ({ ...f, charset: v }))}
              >
                <SelectTrigger id="issue-charset" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    <SelectItem value="alnum">字母和数字</SelectItem>
                    <SelectItem value="upper">大写字母和数字</SelectItem>
                    <SelectItem value="lower">小写字母和数字</SelectItem>
                    <SelectItem value="letters">仅字母</SelectItem>
                    <SelectItem value="digits">仅数字</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel htmlFor="issue-devices">设备上限</FieldLabel>
              <Input
                id="issue-devices"
                type="number"
                min={1}
                max={200}
                value={form.max_devices}
                onChange={(e) => setForm((f) => ({ ...f, max_devices: e.target.value }))}
                placeholder="1"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="issue-sessions">并发会话上限</FieldLabel>
              <Input
                id="issue-sessions"
                type="number"
                min={1}
                max={9999}
                value={form.max_sessions}
                onChange={(e) => setForm((f) => ({ ...f, max_sessions: e.target.value }))}
                placeholder="1"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="issue-unbinds">自助解绑次数</FieldLabel>
              <Input
                id="issue-unbinds"
                type="number"
                min={0}
                value={form.unbinds}
                onChange={(e) => setForm((f) => ({ ...f, unbinds: e.target.value }))}
                placeholder="1"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="issue-note">备注</FieldLabel>
              <Input
                id="issue-note"
                value={form.note}
                onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
              />
            </Field>
          </FieldGroup>

          {submitError && (
            <Alert variant="destructive">
              <AlertCircle />
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={issuing}>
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
    <Dialog open={Boolean(cards)} onOpenChange={(o) => !o && onClose()}>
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

export function ImportLicenseModal({
  open,
  onClose,
  onImported
}: {
  open: boolean
  onClose: () => void
  onImported: () => void
}) {
  const traa = useTraa()
  const [form, setForm] = useState({
    fileName: '',
    text: '',
    hours: '',
    max_devices: '',
    max_sessions: '',
    unbinds: '',
    note: '',
    include_expired: false,
    infer: false
  })
  const [textError, setTextError] = useState<string | null>(null)
  const [committedBatches, setCommittedBatches] = useState(0)
  const [preview, setPreview] = useState<{
    batches: string[]
    plans: string[]
    count: number
    skipped: number
  } | null>(null)
  const [busy, setBusy] = useState(false)

  const buildInput = (batchText: string, plan?: string): Record<string, unknown> => {
    const input: Record<string, unknown> = {
      text: batchText,
      include_expired: form.include_expired,
      infer: form.infer
    }
    const hours = parseOptionalNumber(form.hours)
    if (hours !== undefined) input.hours = hours
    const maxDevices = parseOptionalNumber(form.max_devices)
    if (maxDevices !== undefined) input.max_devices = maxDevices
    const maxSessions = parseOptionalNumber(form.max_sessions)
    if (maxSessions !== undefined) input.max_sessions = maxSessions
    const unbinds = parseOptionalNumber(form.unbinds)
    if (unbinds !== undefined) input.unbinds = unbinds
    if (form.note.trim()) input.note = form.note.trim()
    if (plan) input.plan = plan
    return input
  }

  const handlePreflight = async () => {
    let batches: string[]
    try {
      batches = splitImportContent(form.text)
    } catch (err) {
      setTextError(err instanceof Error ? err.message : '内容格式无效')
      return
    }
    setTextError(null)
    setCommittedBatches(0)
    setBusy(true)
    try {
      let totalCount = 0
      let totalSkipped = 0
      const plans: string[] = []
      for (const batchText of batches) {
        const res = await traa.invoke<{ count?: number; skipped?: number; plan?: string }>(
          'import_text_preview',
          buildInput(batchText)
        )
        totalCount += res.count ?? 0
        totalSkipped += res.skipped ?? 0
        if (res.plan) plans.push(res.plan)
      }
      setPreview({ batches, plans, count: totalCount, skipped: totalSkipped })
    } catch (err) {
      setTextError(err instanceof Error ? err.message : '预估失败')
    } finally {
      setBusy(false)
    }
  }

  const handleConfirm = async () => {
    if (!preview) return
    setBusy(true)
    setTextError(null)
    let done = committedBatches
    try {
      for (let i = done; i < preview.batches.length; i++) {
        await traa.invoke('import_text', buildInput(preview.batches[i], preview.plans[i]))
        done = i + 1
        setCommittedBatches(done)
      }
      void traa.toast(`已导入 ${preview.count} 张卡密`, 'success')
      setPreview(null)
      setCommittedBatches(0)
      setTextError(null)
      setForm((f) => ({ ...f, fileName: '', text: '' }))
      onClose()
      onImported()
    } catch (err) {
      const msg = err instanceof Error ? err.message : '导入失败'
      if (done > 0) {
        setTextError(`已提交 ${done} 批，第 ${done + 1} 批失败：${msg}`)
        onImported()
      } else {
        setTextError(msg)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setPreview(null)
          setCommittedBatches(0)
          setTextError(null)
          onClose()
        }
      }}
    >
      <DialogContent className="sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle>导入卡密</DialogTitle>
        </DialogHeader>

        {preview ? (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-3 gap-3">
              <Card size="sm">
                <CardHeader>
                  <CardDescription>可导入</CardDescription>
                  <CardTitle className="font-mono text-xl tabular-nums">{preview.count}</CardTitle>
                </CardHeader>
              </Card>
              <Card size="sm">
                <CardHeader>
                  <CardDescription>跳过</CardDescription>
                  <CardTitle className="font-mono text-xl tabular-nums text-muted-foreground">
                    {preview.skipped}
                  </CardTitle>
                </CardHeader>
              </Card>
              <Card size="sm">
                <CardHeader>
                  <CardDescription>分批次数</CardDescription>
                  <CardTitle className="font-mono text-xl tabular-nums">
                    {preview.batches.length}
                  </CardTitle>
                </CardHeader>
              </Card>
            </div>
            {textError && (
              <Alert variant="destructive">
                <AlertCircle />
                <AlertDescription>{textError}</AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => {
                  setPreview(null)
                  setCommittedBatches(0)
                  setTextError(null)
                }}
                disabled={busy}
              >
                返回修改
              </Button>
              <Button disabled={busy} onClick={() => void handleConfirm()}>
                {busy && <Spinner data-icon="inline-start" />}
                {committedBatches > 0
                  ? `继续导入剩余 ${preview.batches.length - committedBatches} 批`
                  : `导入 ${preview.count} 张`}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={async () => {
                  const res = await traa.openFile({
                    maxBytes: 2 * 1024 * 1024,
                    filters: [{ name: '卡密文件', extensions: ['txt', 'csv', 'tsv', 'json'] }]
                  })
                  if (res.error) {
                    setTextError(res.error)
                  } else if (!res.canceled && res.text !== undefined) {
                    setTextError(null)
                    setForm((f) => ({ ...f, fileName: res.name || '', text: res.text || '' }))
                  }
                }}
              >
                <FileUp data-icon="inline-start" />
                选择文件
              </Button>
              {form.fileName && (
                <span className="font-mono text-xs text-muted-foreground">{form.fileName}</span>
              )}
            </div>

            <FieldGroup>
              <Field data-invalid={Boolean(textError)}>
                <FieldLabel htmlFor="imp-text">卡密内容</FieldLabel>
                <Textarea
                  id="imp-text"
                  rows={5}
                  aria-invalid={Boolean(textError)}
                  className="font-mono text-xs"
                  value={form.text}
                  onChange={(e) => {
                    setForm((f) => ({ ...f, text: e.target.value }))
                    setTextError(null)
                  }}
                />
                {textError ? (
                  <FieldError>{textError}</FieldError>
                ) : (
                  <FieldDescription>支持 TXT、CSV、TSV 或 JSON，最大 2 MiB。</FieldDescription>
                )}
              </Field>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field>
                  <FieldLabel htmlFor="imp-hours">默认时长（小时）</FieldLabel>
                  <Input
                    id="imp-hours"
                    type="number"
                    value={form.hours}
                    onChange={(e) => setForm((f) => ({ ...f, hours: e.target.value }))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="imp-devices">设备上限</FieldLabel>
                  <Input
                    id="imp-devices"
                    type="number"
                    value={form.max_devices}
                    onChange={(e) => setForm((f) => ({ ...f, max_devices: e.target.value }))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="imp-sessions">会话上限</FieldLabel>
                  <Input
                    id="imp-sessions"
                    type="number"
                    value={form.max_sessions}
                    onChange={(e) => setForm((f) => ({ ...f, max_sessions: e.target.value }))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="imp-unbinds">自助解绑</FieldLabel>
                  <Input
                    id="imp-unbinds"
                    type="number"
                    value={form.unbinds}
                    onChange={(e) => setForm((f) => ({ ...f, unbinds: e.target.value }))}
                  />
                </Field>
              </div>

              <Field>
                <FieldLabel htmlFor="imp-note">默认备注</FieldLabel>
                <Input
                  id="imp-note"
                  value={form.note}
                  onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
                />
              </Field>

              <div className="flex flex-wrap gap-6">
                <Field orientation="horizontal" className="w-auto">
                  <Switch
                    id="imp-expired"
                    checked={form.include_expired}
                    onCheckedChange={(v) =>
                      setForm((f) => ({ ...f, include_expired: Boolean(v) }))
                    }
                  />
                  <FieldLabel htmlFor="imp-expired" className="cursor-pointer font-normal">
                    包含已过期卡密
                  </FieldLabel>
                </Field>
                <Field orientation="horizontal" className="w-auto">
                  <Switch
                    id="imp-infer"
                    checked={form.infer}
                    onCheckedChange={(v) => setForm((f) => ({ ...f, infer: Boolean(v) }))}
                  />
                  <FieldLabel htmlFor="imp-infer" className="cursor-pointer font-normal">
                    推算激活时间
                  </FieldLabel>
                </Field>
              </div>
            </FieldGroup>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                取消
              </Button>
              <Button disabled={busy} onClick={() => void handlePreflight()}>
                {busy && <Spinner data-icon="inline-start" />}
                预估导入
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function EditLicenseModal({
  card,
  onClose,
  onSaved
}: {
  card: LicenseRecord | null
  onClose: () => void
  onSaved: () => void
}) {
  const traa = useTraa()
  const [form, setForm] = useState({
    adjust: 'keep',
    amount: '',
    max_devices: '',
    max_sessions: '',
    unbinds: '',
    note: ''
  })
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!card) return
    setSubmitError(null)
    setForm({
      adjust: 'keep',
      amount: '',
      max_devices: card.max_devices !== undefined ? String(card.max_devices) : '',
      max_sessions: card.session_limit !== undefined ? String(card.session_limit) : '',
      unbinds: card.unbinds !== undefined ? String(card.unbinds) : '',
      note: card.note || ''
    })
  }, [card])

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!card) return
    if (form.adjust !== 'keep' && parseOptionalNumber(form.amount) === undefined) {
      setSubmitError('请填写调整时长（小时）')
      return
    }
    setSaving(true)
    setSubmitError(null)
    try {
      const input: Record<string, unknown> = { ids: [card.id], adjust: form.adjust, note: form.note }
      const amount = parseOptionalNumber(form.amount)
      if (amount !== undefined && form.adjust !== 'keep') input.amount = amount
      const maxDevices = parseOptionalNumber(form.max_devices)
      if (maxDevices !== undefined) input.max_devices = maxDevices
      const maxSessions = parseOptionalNumber(form.max_sessions)
      if (maxSessions !== undefined) input.max_sessions = maxSessions
      const unbinds = parseOptionalNumber(form.unbinds)
      if (unbinds !== undefined) input.unbinds = unbinds
      await traa.invoke('edit_license', input)
      void traa.toast('已保存', 'success')
      onClose()
      onSaved()
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={Boolean(card)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[540px]">
        <DialogHeader>
          <DialogTitle>编辑卡密</DialogTitle>
          <DialogDescription>调整时长或限额会使该卡当前在线会话失效。</DialogDescription>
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
              <FieldLabel htmlFor="edit-devices">设备上限</FieldLabel>
              <Input
                id="edit-devices"
                type="number"
                value={form.max_devices}
                onChange={(e) => setForm((f) => ({ ...f, max_devices: e.target.value }))}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="edit-sessions">会话上限</FieldLabel>
              <Input
                id="edit-sessions"
                type="number"
                value={form.max_sessions}
                onChange={(e) => setForm((f) => ({ ...f, max_sessions: e.target.value }))}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="edit-unbinds">自助解绑次数</FieldLabel>
              <Input
                id="edit-unbinds"
                type="number"
                value={form.unbinds}
                onChange={(e) => setForm((f) => ({ ...f, unbinds: e.target.value }))}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="edit-note">备注</FieldLabel>
              <Input
                id="edit-note"
                value={form.note}
                onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
              />
            </Field>
          </FieldGroup>

          {submitError && (
            <Alert variant="destructive">
              <AlertCircle />
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          )}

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
