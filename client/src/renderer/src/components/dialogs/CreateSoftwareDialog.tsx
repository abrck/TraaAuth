import React, { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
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
  FieldError,
  FieldGroup,
  FieldLabel
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { createSoftware, getApiErrorMessage } from '@/lib/api'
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
  const { getCallOptions, refreshApps } = useAppStore(
    useShallow((s) => ({
      getCallOptions: s.getCallOptions,
      refreshApps: s.refreshApps
    }))
  )
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    if (!open) return
    setError(null)
    setName('')
    setDesc('')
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
        description: desc.trim()
      })
      await refreshApps()
      toast.success(`已创建「${created.name}」`)
      onOpenChange(false)
      onCreated?.(created)
    } catch (err) {
      setError(getApiErrorMessage(err, '创建失败'))
    } finally {
      setCreating(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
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
              {error && <FieldError>{error}</FieldError>}
            </Field>

            <Field>
              <FieldLabel htmlFor="sw-desc">描述</FieldLabel>
              <Textarea
                id="sw-desc"
                rows={2}
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder="可选"
              />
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
