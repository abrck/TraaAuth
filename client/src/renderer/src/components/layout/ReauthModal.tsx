import React, { useEffect, useState } from 'react'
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
import { authLogin, getApiErrorMessage } from '@/lib/api'
import { useAppStore } from '@/store/useAppStore'

export function ReauthModal() {
  const {
    reauthOpen,
    serverUrl,
    currentUser,
    isWebMode,
    canRememberCreds,
    completeReauth,
    disconnect
  } = useAppStore(
    useShallow((s) => ({
      reauthOpen: s.reauthOpen,
      serverUrl: s.serverUrl,
      currentUser: s.currentUser,
      isWebMode: s.isWebMode,
      canRememberCreds: s.canRememberCreds,
      completeReauth: s.completeReauth,
      disconnect: s.disconnect
    }))
  )
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (reauthOpen) {
      setUsername(currentUser?.username || '')
      setPassword('')
      setError(null)
    }
  }, [reauthOpen, currentUser?.username])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!username.trim() || !password) {
      setError('请填写账号和密码')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const res = await authLogin(serverUrl, username.trim(), password)
      await completeReauth(
        res.token,
        res.user,
        !isWebMode && canRememberCreds ? { username: username.trim(), password } : undefined
      )
      setPassword('')
      toast.success('已重新登录')
    } catch (err) {
      setError(getApiErrorMessage(err, '登录失败'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      open={reauthOpen}
      onOpenChange={(open) => {
        if (!open) disconnect()
      }}
    >
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>登录已失效</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="reauth-user">登录账号</FieldLabel>
              <Input
                id="reauth-user"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value)
                  setError(null)
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="reauth-pass">登录密码</FieldLabel>
              <Input
                id="reauth-pass"
                type="password"
                autoFocus
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value)
                  setError(null)
                }}
              />
            </Field>
          </FieldGroup>

          {error && (
            <Alert variant="destructive">
              <AlertCircle />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={disconnect}>
              退出登录
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting && <Spinner data-icon="inline-start" />}
              重新登录
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
