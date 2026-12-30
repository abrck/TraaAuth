import React, { useEffect, useState } from 'react'
import { AlertCircle } from 'lucide-react'
import {
  Alert,
  AlertDescription,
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
  formatCardTypeSummary,
  type CardTypeRecord,
  type UserSummary
} from '../lib/format'
import { ErrorAlert } from './FormFields'

export interface IssueCardChoice {
  card_type_id: string
  note: string
}

export function CardTypeIssueFields({
  cardTypes,
  value,
  onChange
}: {
  cardTypes: CardTypeRecord[]
  value: IssueCardChoice
  onChange: (next: IssueCardChoice) => void
}) {
  const enabledTypes = cardTypes.filter((ct) => ct.enabled !== false)
  const selected = enabledTypes.find((ct) => ct.id === value.card_type_id) || null

  if (enabledTypes.length === 0) {
    return (
      <Alert variant="destructive" className="sm:col-span-2">
        <AlertCircle />
        <AlertDescription>
          暂无可用卡种，请先在「卡密管理 → 卡种管理」中创建或启用卡种。
        </AlertDescription>
      </Alert>
    )
  }

  return (
    <>
      <Field className="sm:col-span-2">
        <FieldLabel htmlFor="iu-card-type">所属卡种</FieldLabel>
        <Select
          value={value.card_type_id}
          onValueChange={(v) => onChange({ ...value, card_type_id: v })}
        >
          <SelectTrigger id="iu-card-type" className="w-full">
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
        {selected && <FieldDescription>{formatCardTypeSummary(selected)}</FieldDescription>}
      </Field>
      <Field className="sm:col-span-2">
        <FieldLabel htmlFor="iu-note">卡密备注（可选）</FieldLabel>
        <Input
          id="iu-note"
          value={value.note}
          onChange={(e) => onChange({ ...value, note: e.target.value })}
          placeholder="可选"
        />
      </Field>
    </>
  )
}

export function IssueForUserDialog({
  user,
  cardTypes,
  onClose,
  onIssued
}: {
  user: UserSummary | null
  cardTypes: CardTypeRecord[]
  onClose: () => void
  onIssued: () => void
}) {
  const traa = useTraa()
  const enabledTypes = cardTypes.filter((ct) => ct.enabled !== false)
  const [choice, setChoice] = useState<IssueCardChoice>({ card_type_id: '', note: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!user) return
    setChoice({ card_type_id: enabledTypes[0]?.id || '', note: '' })
    setError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user])

  useEffect(() => {
    if (!user) return
    if (choice.card_type_id && enabledTypes.some((ct) => ct.id === choice.card_type_id)) return
    setChoice((prev) => ({ ...prev, card_type_id: enabledTypes[0]?.id || '' }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, cardTypes])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!user || !choice.card_type_id) {
      setError('请选择所属卡种')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const payload: Record<string, unknown> = {
        owner: user.username,
        card_type_id: choice.card_type_id
      }
      if (choice.note.trim()) payload.note = choice.note.trim()
      const res = await traa.invoke<{ key?: string }>('issue', payload)
      void traa.toast(res.key ? `已签发归属卡密：${res.key}` : '已签发归属卡密', 'success')
      onClose()
      onIssued()
    } catch (err) {
      setError(err instanceof Error ? err.message : '发卡失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={Boolean(user)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>给用户发卡 · {user?.username}</DialogTitle>
          <DialogDescription>
            按所选卡种签发一张新卡密并直接归属至账号「{user?.username}」。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <FieldGroup className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <CardTypeIssueFields cardTypes={cardTypes} value={choice} onChange={setChoice} />
          </FieldGroup>
          {error && <ErrorAlert message={error} />}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={busy || !choice.card_type_id}>
              {busy && <Spinner data-icon="inline-start" />}
              签发卡密
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
