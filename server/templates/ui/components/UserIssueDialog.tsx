import React, { useEffect, useState } from 'react'
import { AlertCircle } from 'lucide-react'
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
  getErrorMessage,
  type CardTypeRecord,
  type UserSummary
} from '../lib/format'
import { useEnabledCardTypes } from '../lib/useCursorList'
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
  const { selectedId: cardTypeId, setSelectedId: setCardTypeId } = useEnabledCardTypes(
    cardTypes,
    Boolean(user)
  )
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!user) return
    setNote('')
    setError(null)
  }, [user])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!user || !cardTypeId) {
      setError('请选择所属卡种')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const payload: Record<string, unknown> = {
        owner: user.username,
        card_type_id: cardTypeId
      }
      if (note.trim()) payload.note = note.trim()
      const res = await traa.invoke<{ key?: string }>('issue', payload)
      void traa.toast(res.key ? `已签发归属卡密：${res.key}` : '已签发归属卡密', 'success')
      onClose()
      onIssued()
    } catch (err) {
      setError(getErrorMessage(err, '发卡失败'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={Boolean(user)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>给用户发卡 · {user?.username}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <FieldGroup className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <CardTypeIssueFields
              cardTypes={cardTypes}
              value={{ card_type_id: cardTypeId, note }}
              onChange={(next) => {
                setCardTypeId(next.card_type_id)
                setNote(next.note)
              }}
            />
          </FieldGroup>
          {error && <ErrorAlert message={error} />}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={busy || !cardTypeId}>
              {busy && <Spinner data-icon="inline-start" />}
              签发卡密
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
