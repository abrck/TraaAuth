import { useCallback, useEffect, useMemo, useState } from 'react'
import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Separator } from '@/components/ui/separator'
import { fetchSigningKey, getApiErrorMessage, managementPortFromUrl } from '@/lib/api'
import { copyText } from '@/lib/format'
import { useAppStore } from '@/store/useAppStore'
import type { SoftwareSummary } from '@shared/types'

function escapeCString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function buildC11Snippet(
  rawAddress: string,
  appId: string,
  publicKey: string,
  managementPort?: number
): { code?: string; error?: string } {
  const trimmed = rawAddress.trim().replace(/\/+$/, '')
  if (!trimmed) return {}
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { error: '请输入完整的公开授权地址（如 http://api.example.com:8081）' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: '公开授权地址仅支持 http:// 或 https://' }
  }
  if (parsed.pathname && parsed.pathname !== '/') {
    return { error: '公开授权地址只需填写协议、主机与端口，不要包含路径' }
  }
  if (parsed.search || parsed.hash || parsed.username || parsed.password) {
    return { error: '公开授权地址不能包含查询参数、锚点或认证信息' }
  }
  if (managementPort) {
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80
    if (port === managementPort) {
      return {
        error: `端口 ${managementPort} 是管理端口，请填写公开授权端口（默认 8081）`
      }
    }
  }
  const url = `${parsed.protocol}//${parsed.host}`
  const pin = publicKey || '<SIGNING_PUBLIC_KEY>'
  return {
    code: `#define TRAAAUTH_IMPLEMENTATION
#include "traaauth.h"

int main(void) {
    int err = TRAA_OK;
    traa_client* client = traa_create(&(traa_config){
        .url        = "${escapeCString(url)}",
        .app_id     = "${escapeCString(appId)}",
        .public_key = "${escapeCString(pin)}",
    }, &err);
    if (!client) return 1;

    int rc = traa_login(client, &(traa_login_opts){
        .card = "<LICENSE_KEY>",
    });
    if (rc != TRAA_OK) {
        traa_destroy(client);
        return 1;
    }

    char* vars = NULL;
    if (traa_get_vars(client, NULL, &vars) == TRAA_OK) {
        traa_free(vars);
    }

    traa_logout(client);
    traa_destroy(client);
    return 0;
}`
  }
}

function defaultPublicAddress(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl || 'http://127.0.0.1:8080')
    parsed.port = '8081'
    parsed.pathname = ''
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return 'http://127.0.0.1:8081'
  }
}

export function SdkSection({ software }: { software: SoftwareSummary }) {
  const { serverUrl, getCallOptions } = useAppStore(
    useShallow((s) => ({ serverUrl: s.serverUrl, getCallOptions: s.getCallOptions }))
  )
  const [publicKey, setPublicKey] = useState('')
  const [keyError, setKeyError] = useState<string | null>(null)
  const [address, setAddress] = useState(() => defaultPublicAddress(serverUrl))

  const loadKey = useCallback(async () => {
    setKeyError(null)
    try {
      const res = await fetchSigningKey(getCallOptions())
      setPublicKey(res.public_key || '')
    } catch (err) {
      setKeyError(getApiErrorMessage(err, '读取签名公钥失败'))
    }
  }, [getCallOptions])

  useEffect(() => {
    void loadKey()
  }, [loadKey, software.id])

  const managementPort = useMemo(() => managementPortFromUrl(serverUrl), [serverUrl])
  const snippet = useMemo(
    () => buildC11Snippet(address, software.id, publicKey, managementPort),
    [address, software.id, publicKey, managementPort]
  )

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
        <Field data-invalid={Boolean(snippet.error)}>
          <FieldLabel htmlFor="public-auth-address">公开授权地址</FieldLabel>
          <Input
            id="public-auth-address"
            aria-invalid={Boolean(snippet.error)}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="http://api.example.com:8081"
            className="font-mono text-xs"
          />
          {snippet.error && <FieldError>{snippet.error}</FieldError>}
        </Field>

        {snippet.code && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">
                C11 SDK（traaauth.h）
              </span>
              <Button
                size="xs"
                variant="ghost"
                onClick={async () => {
                  if (snippet.code && (await copyText(snippet.code))) {
                    toast.success('已复制')
                  }
                }}
              >
                <Copy data-icon="inline-start" />
                复制
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs leading-relaxed">
              {snippet.code}
            </pre>
          </div>
        )}
      </FieldGroup>
    </div>
  )
}
