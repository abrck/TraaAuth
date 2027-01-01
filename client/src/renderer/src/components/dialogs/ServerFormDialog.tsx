import React, { useCallback, useEffect, useState } from 'react'
import { AlertCircle } from 'lucide-react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import {
  fetchLoginDescriptor,
  getApiErrorMessage,
  normalizeServerUrl,
  serverAccountKey
} from '@/lib/api'
import { authenticateAccount, loadAccountCredentials } from '@/lib/accountAuth'
import { useLatestRequest } from '@/lib/useLatestRequest'
import { useAppStore } from '@/store/useAppStore'
import type { SavedServer } from '@shared/types'

export function ServerFormDialog({
  open,
  editing,
  onOpenChange
}: {
  open: boolean
  editing: SavedServer | null
  onOpenChange: (open: boolean) => void
}) {
  const { saveServerRecord, canRememberCreds } = useAppStore(
    useShallow((s) => ({
      saveServerRecord: s.saveServerRecord,
      canRememberCreds: s.canRememberCreds
    }))
  )
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [probedBrand, setProbedBrand] = useState<string | null>(null)
  const [needsSetup, setNeedsSetup] = useState(false)
  const [hasExistingPassword, setHasExistingPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const probeGuard = useLatestRequest()

  const probe = useCallback(
    async (rawUrl: string) => {
      const normalized = normalizeServerUrl(rawUrl)
      const seq = probeGuard.nextToken()
      if (!normalized) {
        setProbedBrand(null)
        setNeedsSetup(false)
        return
      }
      try {
        const desc = await fetchLoginDescriptor(normalized)
        if (!probeGuard.isLatest(seq)) return
        setProbedBrand(desc.brand)
        setNeedsSetup(Boolean(desc.needs_setup))
      } catch {
        if (!probeGuard.isLatest(seq)) return
        setProbedBrand(null)
        setNeedsSetup(false)
      }
    },
    [probeGuard]
  )

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setError(null)
    setProbedBrand(editing?.brand || null)
    setNeedsSetup(false)
    if (editing) {
      setName(editing.name || editing.brand || '')
      setUrl(editing.url)
      setUsername(editing.username || '')
      setPassword('')
      setHasExistingPassword(false)
      void probe(editing.url)
      void loadAccountCredentials(editing.url, editing.username).then((cred) => {
        if (cancelled) return
        if (cred) {
          setUsername((curr) => curr || cred.username)
          setPassword(cred.password)
          setHasExistingPassword(true)
        }
      })
    } else {
      setName('')
      setUrl('')
      setUsername('')
      setPassword('')
      setHasExistingPassword(false)
    }
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const normalized = normalizeServerUrl(url)
    if (!normalized) {
      setError('请填写请求地址')
      return
    }
    if (!username.trim()) {
      setError('请填写登录账号')
      return
    }
    if (!password) {
      setError('请填写登录密码')
      return
    }

    setSubmitting(true)
    setError(null)
    try {
      const { desc, session } = await authenticateAccount(
        normalized,
        username.trim(),
        password
      )
      const displayName = name.trim() || desc.brand || 'TraaAuth'
      const prevKey = editing ? serverAccountKey(editing.url, editing.username) : undefined

      await saveServerRecord(
        {
          url: normalized,
          name: displayName,
          brand: desc.brand || 'TraaAuth',
          username: session.user.username,
          lastConnectedAt: editing?.lastConnectedAt ?? Date.now()
        },
        canRememberCreds ? { username: session.user.username, password } : undefined,
        prevKey
      )
      toast.success(
        desc.needs_setup
          ? '已初始化管理员并保存账户'
          : editing
            ? '账户配置已更新'
            : '已添加账户'
      )
      onOpenChange(false)
    } catch (err) {
      setError(getApiErrorMessage(err, '连接验证失败'))
    } finally {
      setSubmitting(false)
    }
  }

  const title = editing ? '编辑账户' : '添加服务器账户'
  const submitLabel = needsSetup ? '初始化并保存' : editing ? '保存' : '添加'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="srv-name">名称</FieldLabel>
              <Input
                id="srv-name"
                autoFocus={Boolean(editing)}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={probedBrand || ''}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="srv-url">地址</FieldLabel>
              <Input
                id="srv-url"
                autoFocus={!editing && !url}
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value)
                  setError(null)
                }}
                onBlur={() => void probe(url)}
                autoComplete="url"
                className="font-mono"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="srv-user">账号</FieldLabel>
              <Input
                id="srv-user"
                autoFocus={!editing && Boolean(url)}
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value)
                  setError(null)
                }}
                autoComplete="username"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="srv-pass">密码</FieldLabel>
              <Input
                id="srv-pass"
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value)
                  setError(null)
                }}
                placeholder={hasExistingPassword ? '已保存' : ''}
                autoComplete="current-password"
              />
            </Field>
          </FieldGroup>

          {needsSetup && (
            <Alert>
              <AlertDescription className="text-xs">
                首次使用将创建该账号为超级管理员。
              </AlertDescription>
            </Alert>
          )}

          {error && (
            <Alert variant="destructive">
              <AlertCircle />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting && <Spinner data-icon="inline-start" />}
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
