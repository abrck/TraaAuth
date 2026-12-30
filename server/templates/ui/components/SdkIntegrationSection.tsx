import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import {
  Button,
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  Tabs,
  TabsList,
  TabsTrigger,
  useTraa
} from '@traa/ui'

function SnippetBlock({ label, code }: { label: string; code: string }) {
  const traa = useTraa()
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">{label}</span>
        <Button
          size="xs"
          variant="ghost"
          onClick={async () => {
            if (await traa.copy(code)) void traa.toast('已复制', 'success')
          }}
        >
          <Copy data-icon="inline-start" />
          复制
        </Button>
      </div>
      <pre className="overflow-x-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs">
        {code}
      </pre>
    </div>
  )
}

const FLOW_GUIDES: Record<'key' | 'password' | 'vars', { summary: string; code: string }> = {
  key: {
    summary: '卡密登录模式：调用公开动作 login（method = "key"）直接建立授权会话；已登录会话可直接调用 unbind 解绑当前设备。',
    code: `// 1. 直接凭卡密建立会话（/api/realtime traaauth/3）
action: "login"
payload: {
  "method": "key",
  "key": "YOUR-LICENSE-KEY",
  "device": "device-fingerprint-id"
}

// 2. 已登录会话内自助解绑当前设备（无需重传卡密）
action: "unbind"
payload: {}`
  },
  password: {
    summary:
      '账号密码模式（两阶段）：先 authenticate 获取短期 auth_token 与名下归属卡密列表，按需 claim_license / renew_license / unbind 后调用 login 建立会话。',
    code: `// 1. 验证身份并获取短期 auth_token 与归属卡密列表
action: "authenticate"
payload: { "username": "alice", "password": "secret" }
// -> 返回 { auth_token, expires_in, user, licenses: [...] }

// 2a. 可选：认领未使用卡密归属到当前账号
action: "claim_license"
payload: { "auth_token": "...", "key": "NEW-LICENSE-KEY" }

// 2b. 可选：使用闲置同卡种卡密为目标归属卡密续期
action: "renew_license"
payload: { "auth_token": "...", "license_id": "<license_id>", "key": "RENEW-LICENSE-KEY" }

// 2c. 可选：登录前凭 auth_token 解绑已满设备
action: "unbind"
payload: { "auth_token": "...", "license_id": "<license_id>", "device": "<device_id>" }

// 3. 选定名下可用卡密建立授权会话
action: "login"
payload: {
  "method": "password",
  "auth_token": "...",
  "license_id": "<license_id>",
  "device": "device-fingerprint-id"
}`
  },
  vars: {
    summary:
      '环境变量读取：未登录仅返回 public 权限的已启用变量；已登录会话返回 public + auth 权限变量；internal 仅软件服务端 Lua 通过 ctx.var("KEY") 读取。',
    code: `// 1. 批量读取当前权限可见的全部已启用环境变量
action: "vars"
payload: {}
// -> 返回 { vars: { "KEY": "value" }, authenticated: true|false }

// 2. 读取单个已启用环境变量（按变量权限鉴权）
action: "vars"
payload: { "key": "API_ENDPOINT" }
// -> 返回 { key: "API_ENDPOINT", value: "...", authenticated: true|false }`
  }
}

export function SdkIntegrationSection({ appId }: { appId: string }) {
  const traa = useTraa()
  const [publicKey, setPublicKey] = useState('')
  const [keyError, setKeyError] = useState<string | null>(null)
  const [address, setAddress] = useState(() =>
    (traa.serverUrl || 'http://127.0.0.1:8080').replace(/:\d+$/, ':8081')
  )
  const [snippets, setSnippets] = useState<{ url?: string; c11?: string } | null>(null)
  const [snippetError, setSnippetError] = useState<string | null>(null)
  const [flowTab, setFlowTab] = useState<'key' | 'password' | 'vars'>('key')
  const snippetSeqRef = useRef(0)

  const loadKey = useCallback(async () => {
    setKeyError(null)
    try {
      const res = await traa.signingKey()
      setPublicKey(res.public_key || '')
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : '读取签名公钥失败')
    }
  }, [appId])

  useEffect(() => {
    void loadKey()
  }, [loadKey])

  const loadSnippets = useCallback(async () => {
    if (!address.trim()) return
    const seq = ++snippetSeqRef.current
    setSnippetError(null)
    try {
      const res = await traa.invoke<{ url?: string; c11?: string }>('integration', {
        address: address.trim(),
        ...(traa.managementPort ? { management_port: traa.managementPort } : {})
      })
      if (seq !== snippetSeqRef.current) return
      setSnippets(res)
    } catch (err) {
      if (seq !== snippetSeqRef.current) return
      setSnippets(null)
      setSnippetError(err instanceof Error ? err.message : '生成接入代码失败')
    }
  }, [address, traa.managementPort])

  useEffect(() => {
    const t = window.setTimeout(() => void loadSnippets(), 260)
    return () => window.clearTimeout(t)
  }, [loadSnippets])

  const activeGuide = FLOW_GUIDES[flowTab]

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-xs font-medium text-muted-foreground">SDK 接入凭据</h2>
      <ItemGroup>
        <Item variant="outline" size="sm">
          <ItemContent className="min-w-0">
            <ItemTitle className="text-xs">软件 ID</ItemTitle>
            <ItemDescription className="truncate font-mono text-xs">{appId}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button
              size="xs"
              variant="ghost"
              onClick={async () => {
                if (await traa.copy(appId)) void traa.toast('已复制', 'success')
              }}
            >
              <Copy data-icon="inline-start" />
              复制
            </Button>
          </ItemActions>
        </Item>
        <Item variant="outline" size="sm">
          <ItemContent className="min-w-0">
            <ItemTitle className="text-xs">签名公钥（Ed25519）</ItemTitle>
            {keyError ? (
              <FieldError>{keyError}</FieldError>
            ) : (
              <ItemDescription className="truncate font-mono text-xs">
                {publicKey || '加载中…'}
              </ItemDescription>
            )}
          </ItemContent>
          <ItemActions>
            {keyError ? (
              <Button size="xs" variant="outline" onClick={() => void loadKey()}>
                重试
              </Button>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                disabled={!publicKey}
                onClick={async () => {
                  if (await traa.copy(publicKey)) void traa.toast('已复制', 'success')
                }}
              >
                <Copy data-icon="inline-start" />
                复制
              </Button>
            )}
          </ItemActions>
        </Item>
      </ItemGroup>

      <FieldGroup>
        <Field data-invalid={Boolean(snippetError)}>
          <FieldLabel htmlFor="public-auth-address">公开授权地址</FieldLabel>
          <Input
            id="public-auth-address"
            aria-invalid={Boolean(snippetError)}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="https://api.example.com"
            className="font-mono text-sm"
          />
          {snippetError && <FieldError>{snippetError}</FieldError>}
        </Field>
        {snippets?.c11 && <SnippetBlock label="C11 SDK（纯头文件 traaauth.h）" code={snippets.c11} />}
      </FieldGroup>

      <div className="flex flex-col gap-2.5 pt-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">公开认证流程参考</span>
          <Tabs
            value={flowTab}
            onValueChange={(v) => setFlowTab(v as 'key' | 'password' | 'vars')}
          >
            <TabsList>
              <TabsTrigger value="key">卡密登录</TabsTrigger>
              <TabsTrigger value="password">账号密码</TabsTrigger>
              <TabsTrigger value="vars">环境变量</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <p className="text-xs text-muted-foreground">{activeGuide.summary}</p>
        <SnippetBlock label="公开动作调用示例" code={activeGuide.code} />
      </div>
    </section>
  )
}
