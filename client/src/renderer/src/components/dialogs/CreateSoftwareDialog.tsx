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
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, createSoftware } from '@/lib/api'
import { useAppStore } from '@/store/useAppStore'
import type { SoftwareSummary } from '@shared/types'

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
  const [verifyDevice, setVerifyDevice] = useState(true)
  const [freeMode, setFreeMode] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    if (!open) return
    setError(null)
    setName('')
    setDesc('')
    setVerifyDevice(true)
    setFreeMode(false)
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
        verify_device: verifyDevice,
        free_mode: freeMode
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

            <FieldGroup className="gap-2.5">
              <FieldLabel htmlFor="sw-verify">
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldTitle>校验设备</FieldTitle>
                  </FieldContent>
                  <Switch
                    id="sw-verify"
                    checked={verifyDevice}
                    onCheckedChange={(v) => setVerifyDevice(Boolean(v))}
                  />
                </Field>
              </FieldLabel>
              <FieldLabel htmlFor="sw-free">
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldTitle>免费模式</FieldTitle>
                  </FieldContent>
                  <Switch
                    id="sw-free"
                    checked={freeMode}
                    onCheckedChange={(v) => setFreeMode(Boolean(v))}
                  />
                </Field>
              </FieldLabel>
            </FieldGroup>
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
