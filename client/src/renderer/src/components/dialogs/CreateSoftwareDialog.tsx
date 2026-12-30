import React, { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, createSoftware } from '@/lib/api'
import { useAppStore } from '@/store/useAppStore'
import type { AuthMode, SoftwareSummary } from '@shared/types'

const AUTH_MODE_HINTS: Record<AuthMode, string> = {
  key: '用户直接输入卡密激活并登录，不启用账号系统。',
  password: '用户通过账号密码登录，凭名下归属卡密获得授权。',
  mixed: '同时支持卡密登录与账号密码登录。'
}

export function CreateSoftwareDialog({
  open,
  onOpenChange,
  onCreated
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated?: (software: SoftwareSummary) => void
}) {
  const { getCallOptions, refreshApps } = useAppStore()
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [authMode, setAuthMode] = useState<AuthMode>('key')
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    if (!open) return
    setError(null)
    setName('')
    setDesc('')
    setAuthMode('key')
  }, [open])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) {
      setError('请填写软件名称')
      return
    }
    setError(null)
    setCreating(true)
    try {
      const created = await createSoftware(getCallOptions(), name.trim(), {
        description: desc.trim(),
        auth_mode: authMode
      })
      await refreshApps()
      toast.success(`已创建「${created.name}」`)
      onOpenChange(false)
      onCreated?.(created)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建失败')
    } finally {
      setCreating(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>创建软件</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <FieldGroup className="gap-4">
            <Field data-invalid={Boolean(error) || undefined}>
              <FieldLabel htmlFor="sw-name">软件名称</FieldLabel>
              <Input
                id="sw-name"
                autoFocus
                aria-invalid={Boolean(error) || undefined}
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  setError(null)
                }}
              />
              {error ? (
                <FieldError>{error}</FieldError>
              ) : (
                <FieldDescription>1–64 个字符，不含斜杠或控制字符。</FieldDescription>
              )}
            </Field>

            <Field>
              <FieldLabel htmlFor="sw-desc">描述</FieldLabel>
              <Textarea
                id="sw-desc"
                rows={2}
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="sw-auth-mode">认证方式</FieldLabel>
              <Select value={authMode} onValueChange={(v) => setAuthMode(v as AuthMode)}>
                <SelectTrigger id="sw-auth-mode" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    <SelectItem value="key">卡密登录</SelectItem>
                    <SelectItem value="password">账号密码</SelectItem>
                    <SelectItem value="mixed">混合模式（卡密 + 账号密码）</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>{AUTH_MODE_HINTS[authMode]}</FieldDescription>
            </Field>
          </FieldGroup>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={creating}>
              {creating && <Spinner data-icon="inline-start" />}
              创建软件
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
