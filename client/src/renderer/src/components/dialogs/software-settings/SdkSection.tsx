import { useCallback, useEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Separator } from '@/components/ui/separator'
import {
  ApiError,
  fetchSigningKey,
  invokeSoftwareAction,
  managementPortFromUrl
} from '@/lib/api'
import { copyText } from '@/lib/format'
import { useAppStore } from '@/store/useAppStore'
import type { SoftwareSummary } from '@shared/types'

export function SdkSection({ software }: { software: SoftwareSummary }) {
  const { serverUrl, getCallOptions } = useAppStore()
  const [publicKey, setPublicKey] = useState('')
  const [keyError, setKeyError] = useState<string | null>(null)
  const [address, setAddress] = useState(() =>
    (serverUrl || 'http://127.0.0.1:8080').replace(/:\d+$/, ':8081')
  )
  const [snippets, setSnippets] = useState<{ c11?: string } | null>(null)
  const [snippetError, setSnippetError] = useState<string | null>(null)
  const snippetSeqRef = useRef(0)

  const loadKey = useCallback(async () => {
    setKeyError(null)
    try {
      const res = await fetchSigningKey(getCallOptions())
      setPublicKey(res.public_key || '')
    } catch (err) {
      setKeyError(err instanceof ApiError ? err.message : '读取签名公钥失败')
    }
  }, [getCallOptions])

  useEffect(() => {
    void loadKey()
  }, [loadKey, software.id])

  const loadSnippets = useCallback(async () => {
    if (!address.trim()) return
    const seq = ++snippetSeqRef.current
    setSnippetError(null)
    const managementPort = managementPortFromUrl(serverUrl)
    try {
      const res = await invokeSoftwareAction<{ c11?: string }>(
        getCallOptions(),
        software,
        'integration',
        {
          address: address.trim(),
          ...(managementPort ? { management_port: managementPort } : {})
        }
      )
      if (seq !== snippetSeqRef.current) return
      setSnippets(res)
    } catch (err) {
      if (seq !== snippetSeqRef.current) return
      setSnippets(null)
      setSnippetError(err instanceof ApiError ? err.message : '生成接入代码失败')
    }
  }, [address, serverUrl, getCallOptions, software])

  useEffect(() => {
    const t = window.setTimeout(() => void loadSnippets(), 260)
    return () => window.clearTimeout(t)
  }, [loadSnippets])

  const copyEnv = async () => {
    const lines = [
      `TRAA_APP_ID=${software.id}`,
      ...(publicKey ? [`TRAA_SIGNING_PUBLIC_KEY=${publicKey}`] : []),
      ...(address.trim() ? [`TRAA_AUTH_URL=${address.trim()}`] : [])
    ]
    if (await copyText(lines.join('\n'))) toast.success('已复制 .env 配置')
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-2 pr-10">
        <h2 className="text-sm font-semibold">SDK 接入</h2>
        <Button size="xs" variant="outline" disabled={!publicKey} onClick={() => void copyEnv()}>
          <Copy data-icon="inline-start" />
          复制 .env
        </Button>
      </div>

      <div className="flex flex-col divide-y rounded-lg border text-xs">
        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
          <span className="shrink-0 text-muted-foreground">软件 ID</span>
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-mono">{software.id}</span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="复制软件 ID"
              onClick={async () => {
                if (await copyText(software.id)) toast.success('已复制')
              }}
            >
              <Copy />
            </Button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
          <span className="shrink-0 text-muted-foreground">Ed25519 公钥</span>
          {keyError ? (
            <div className="flex items-center gap-2">
              <span className="text-destructive">{keyError}</span>
              <Button size="xs" variant="outline" onClick={() => void loadKey()}>
                重试
              </Button>
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-mono">{publicKey || '加载中…'}</span>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="复制签名公钥"
                disabled={!publicKey}
                onClick={async () => {
                  if (await copyText(publicKey)) toast.success('已复制')
                }}
              >
                <Copy />
              </Button>
            </div>
          )}
        </div>
      </div>

      <Separator />

      <FieldGroup className="gap-4">
        <Field data-invalid={Boolean(snippetError)}>
          <FieldLabel htmlFor="public-auth-address">公开授权地址</FieldLabel>
          <Input
            id="public-auth-address"
            aria-invalid={Boolean(snippetError)}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="https://api.example.com"
            className="font-mono text-xs"
          />
          {snippetError && <FieldError>{snippetError}</FieldError>}
        </Field>

        {snippets?.c11 && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">
                C11 SDK（traaauth.h）
              </span>
              <Button
                size="xs"
                variant="ghost"
                onClick={async () => {
                  if (snippets.c11 && (await copyText(snippets.c11))) {
                    toast.success('已复制')
                  }
                }}
              >
                <Copy data-icon="inline-start" />
                复制
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs leading-relaxed">
              {snippets.c11}
            </pre>
          </div>
        )}
      </FieldGroup>
    </div>
  )
}
