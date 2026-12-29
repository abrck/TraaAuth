import React, { useState } from 'react'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/Overlay'
import { Button, Field, Input } from '@/components/ui/Primitives'
import { ApiError, listSoftware } from '@/lib/api'
import { useAppStore } from '@/store/useAppStore'

export function ReauthModal() {
  const { reauthOpen, serverUrl, completeReauth, disconnect } = useAppStore()
  const [token, setToken] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!token.trim()) {
      setError('请输入管理令牌')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      await listSoftware({ serverUrl, token: token.trim() })
      completeReauth(token.trim())
      setToken('')
      toast.success('已重新验证管理令牌')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '验证失败，请核对管理令牌')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      open={reauthOpen}
      onClose={() => {}}
      title="管理令牌已失效"
      description="当前页面与未保存草稿均已保留，请重新输入管理令牌以继续操作。"
      size="sm"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-lg border border-border bg-sidebar px-3 py-2 text-xs text-muted font-mono truncate">
          {serverUrl}
        </div>

        <Field label="管理令牌" required>
          <Input
            type="password"
            autoFocus
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="输入该服务器的管理令牌"
          />
        </Field>

        {error && (
          <div className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
            {error}
          </div>
        )}

        <div className="flex items-center justify-between pt-2">
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setToken('')
              disconnect()
            }}
          >
            断开连接
          </Button>
          <Button type="submit" variant="primary" loading={submitting}>
            重新验证
          </Button>
        </div>
      </form>
    </Modal>
  )
}
