import React, { useEffect, useState } from 'react'
import {
  Button,
  Checkbox,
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
import type { CardTypeRecord, UserSummary } from '../lib/format'
import { ErrorAlert } from './FormFields'
import { CardTypeIssueFields, type IssueCardChoice } from './UserIssueDialog'

export function CreateUserDialog({
  open,
  cardTypes,
  onClose,
  onCreated
}: {
  open: boolean
  cardTypes: CardTypeRecord[]
  onClose: () => void
  onCreated: () => void
}) {
  const traa = useTraa()
  const enabledTypes = cardTypes.filter((ct) => ct.enabled !== false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [note, setNote] = useState('')
  const [issueCard, setIssueCard] = useState(false)
  const [issueChoice, setIssueChoice] = useState<IssueCardChoice>({ card_type_id: '', note: '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setError(null)
    setUsername('')
    setPassword('')
    setNote('')
    setIssueCard(false)
    setIssueChoice({ card_type_id: enabledTypes[0]?.id || '', note: '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cardTypes])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!username.trim() || !password) {
      setError('请填写用户名和密码')
      return
    }
    if (issueCard && !issueChoice.card_type_id) {
      setError('请先选择所属卡种')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const payload: Record<string, unknown> = {
        username: username.trim(),
        password
      }
      if (note.trim()) payload.note = note.trim()
      if (issueCard) {
        const issue: Record<string, unknown> = { card_type_id: issueChoice.card_type_id }
        if (issueChoice.note.trim()) issue.note = issueChoice.note.trim()
        payload.issue = issue
      }

      const res = await traa.invoke<{ issued?: { key?: string } }>('create_user', payload)
      if (res.issued?.key) {
        void traa.toast(`已创建用户并签发归属卡密：${res.issued.key}`, 'success')
      } else {
        void traa.toast('已创建用户', 'success')
      }
      onClose()
      onCreated()
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>新建用户</DialogTitle>
          <DialogDescription>
            用户账号仅表示身份，授权时长与设备限额由名下归属卡密决定。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <FieldGroup className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="cu-name">用户名</FieldLabel>
              <Input
                id="cu-name"
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="2–48 位字母数字或 _.-"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="cu-pwd">初始密码</FieldLabel>
              <Input
                id="cu-pwd"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="6–128 位字符"
              />
            </Field>
            <Field className="sm:col-span-2">
              <FieldLabel htmlFor="cu-note">账号备注</FieldLabel>
              <Input
                id="cu-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="可选"
              />
            </Field>
            <Field
              orientation="horizontal"
              className="items-center justify-between rounded-lg border px-3 py-2.5 sm:col-span-2"
            >
              <FieldContent>
                <FieldTitle className="text-xs">同时签发一张归属卡密</FieldTitle>
                <FieldDescription className="text-xs">
                  开启后在创建账号的同时按所选卡种生成一张归属卡密
                </FieldDescription>
              </FieldContent>
              <Switch checked={issueCard} onCheckedChange={(v) => setIssueCard(Boolean(v))} />
            </Field>

            {issueCard && (
              <CardTypeIssueFields
                cardTypes={cardTypes}
                value={issueChoice}
                onChange={setIssueChoice}
              />
            )}
          </FieldGroup>
          {error && <ErrorAlert message={error} />}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={busy || (issueCard && !issueChoice.card_type_id)}>
              {busy && <Spinner data-icon="inline-start" />}
              创建
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function EditUserDialog({
  user,
  onClose,
  onSaved
}: {
  user: UserSummary | null
  onClose: () => void
  onSaved: () => void
}) {
  const traa = useTraa()
  const [password, setPassword] = useState('')
  const [note, setNote] = useState('')
  const [banned, setBanned] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!user) return
    setError(null)
    setPassword('')
    setNote(user.note || '')
    setBanned(user.status === 'banned' || Boolean(user.banned))
  }, [user])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!user) return
    setBusy(true)
    setError(null)
    try {
      const payload: Record<string, unknown> = {
        id: user.id,
        note,
        banned
      }
      if (password) payload.password = password
      await traa.invoke('edit_user', payload)
      void traa.toast('账号信息已保存', 'success')
      onClose()
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={Boolean(user)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>编辑账号 · {user?.username}</DialogTitle>
          <DialogDescription>
            重置密码或封禁账号会立即断开该账号的在线会话。如需调整授权时长或设备限额，请编辑其归属卡密。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <FieldGroup className="gap-3.5">
            <Field>
              <FieldLabel htmlFor="eu-pwd">重置密码（留空不改）</FieldLabel>
              <Input
                id="eu-pwd"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="6–128 位字符"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="eu-note">备注</FieldLabel>
              <Input
                id="eu-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </Field>
            <Field
              orientation="horizontal"
              className="items-center justify-between rounded-lg border px-3 py-2.5"
            >
              <FieldContent>
                <FieldTitle className="text-xs">封禁此账号</FieldTitle>
                <FieldDescription className="text-xs">
                  封禁后该账号无法通过账号密码登录
                </FieldDescription>
              </FieldContent>
              <Switch checked={banned} onCheckedChange={(v) => setBanned(Boolean(v))} />
            </Field>
          </FieldGroup>
          {error && <ErrorAlert message={error} />}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Spinner data-icon="inline-start" />}
              保存
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function DeleteUserDialog({
  user,
  onClose,
  onDeleted
}: {
  user: UserSummary | null
  onClose: () => void
  onDeleted: () => void
}) {
  const traa = useTraa()
  const [revokeLicenses, setRevokeLicenses] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!user) return
    setRevokeLicenses(false)
    setError(null)
  }, [user])

  const handleConfirm = async () => {
    if (!user) return
    setBusy(true)
    setError(null)
    try {
      const res = await traa.invoke<{ affected_licenses?: number }>('delete_user', {
        id: user.id,
        revoke_licenses: revokeLicenses
      })
      const affected = res.affected_licenses ?? 0
      if (affected > 0) {
        const suffix = revokeLicenses
          ? `并删除了 ${affected} 张归属卡密`
          : `并解除了 ${affected} 张卡密归属`
        void traa.toast(`已删除用户「${user.username}」${suffix}`, 'success')
      } else {
        void traa.toast(`已删除用户「${user.username}」`, 'success')
      }
      onClose()
      onDeleted()
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={Boolean(user)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>删除用户 · {user?.username}</DialogTitle>
          <DialogDescription>
            永久删除此用户账号并断开其在线会话，此操作无法撤销。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <Field orientation="horizontal" className="items-start gap-2.5 rounded-lg border p-3">
            <Checkbox
              id="du-revoke"
              className="mt-0.5"
              checked={revokeLicenses}
              onCheckedChange={(v) => setRevokeLicenses(Boolean(v))}
            />
            <FieldLabel
              htmlFor="du-revoke"
              className="flex flex-col items-start gap-0.5 font-normal"
            >
              <span className="text-xs font-medium">
                同时删除名下归属卡密（当前 {user?.license_count ?? 0} 张）
              </span>
              <span className="text-xs text-muted-foreground">
                不勾选时仅解除归属关系，卡密本身予以保留。
              </span>
            </FieldLabel>
          </Field>
          {error && <ErrorAlert message={error} />}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={() => void handleConfirm()}
          >
            {busy && <Spinner data-icon="inline-start" />}
            确认删除
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
