import React, { useEffect, useState } from 'react'
import { ArrowRight, CheckCircle2, Clock, ShieldCheck, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { BrandLogo, Button, Card, Field, Input, cn } from '@/components/ui/Primitives'
import { ApiError, fetchLoginDescriptor, listSoftware, normalizeServerUrl } from '@/lib/api'
import { formatUnixTime } from '@/lib/format'
import { useAppStore } from '@/store/useAppStore'

export function LoginPage() {
  const {
    startupServerUrl,
    preferences,
    completeLogin,
    removeSavedServer
  } = useAppStore()

  const initialUrl = startupServerUrl || preferences.lastServerUrl || preferences.servers[0]?.url || ''
  const [url, setUrl] = useState(initialUrl)
  const [token, setToken] = useState('')
  const [probedBrand, setProbedBrand] = useState<string | null>(null)
  const [probing, setProbing] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const normalized = normalizeServerUrl(initialUrl)
    if (!normalized) return
    let active = true
    setProbing(true)
    fetchLoginDescriptor(normalized)
      .then((desc) => {
        if (active) setProbedBrand(desc.brand)
      })
      .catch(() => {
        if (active) setProbedBrand(null)
      })
      .finally(() => {
        if (active) setProbing(false)
      })
    return () => {
      active = false
    }
  }, [initialUrl])

  const handleUrlChange = (nextUrl: string) => {
    setUrl(nextUrl)
    // 地址变化时清空已输入令牌（契约安全要求）
    if (token) setToken('')
    setProbedBrand(null)
    setError(null)
  }

  const selectSavedServer = async (savedUrl: string) => {
    setUrl(savedUrl)
    setToken('')
    setError(null)
    setProbing(true)
    try {
      const desc = await fetchLoginDescriptor(savedUrl)
      setProbedBrand(desc.brand)
    } catch {
      setProbedBrand(null)
    } finally {
      setProbing(false)
    }
  }

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault()
    const normalized = normalizeServerUrl(url)
    if (!normalized) {
      setError('请填写服务器管理地址')
      return
    }
    if (!token.trim()) {
      setError('请填写管理令牌')
      return
    }
    setConnecting(true)
    setError(null)
    try {
      // 必须先取得有效登录描述，再向同一地址提交凭据
      const desc = await fetchLoginDescriptor(normalized)
      const apps = await listSoftware({ serverUrl: normalized, token: token.trim() })
      await completeLogin({
        serverUrl: normalized,
        token: token.trim(),
        brand: desc.brand,
        apps
      })
      toast.success(`已连接到 ${desc.brand || normalized}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '连接服务器失败')
    } finally {
      setConnecting(false)
    }
  }

  return (
    <div className="flex flex-1 overflow-y-auto bg-bg">
      <div className="mx-auto flex w-full max-w-4xl flex-col justify-center px-6 py-12">
        <div className="mb-8 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-soft text-brand">
            <BrandLogo className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-fg">
              {probedBrand || 'TraaAuth'}
            </h1>
            <p className="text-[13px] text-muted">
              连接到自托管授权服务端，在一个工作台中管理软件、卡密与 Lua 业务
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* 左侧登录表单 */}
          <Card className="p-6 lg:col-span-7 shadow-xs">
            <div className="mb-5 flex items-center justify-between">
              <div>
                <h2 className="text-[15px] font-semibold text-fg">连接服务器</h2>
                <p className="mt-0.5 text-xs text-muted">
                  管理令牌仅保存在本次运行内存中，不会写入磁盘
                </p>
              </div>
              {probedBrand && !probing && (
                <span className="inline-flex items-center gap-1 rounded-full bg-success/12 px-2.5 py-1 text-[11px] font-medium text-success">
                  <CheckCircle2 className="h-3 w-3" />
                  已识别 {probedBrand}
                </span>
              )}
            </div>

            <form onSubmit={handleConnect} className="space-y-4">
              <Field
                label="管理地址"
                htmlFor="login-url"
                required
                help="支持公网 HTTPS 管理地址或本机 http://127.0.0.1:端口"
              >
                <Input
                  id="login-url"
                  value={url}
                  onChange={(e) => handleUrlChange(e.target.value)}
                  placeholder="https://admin.example.com 或 http://127.0.0.1:8080"
                  autoComplete="url"
                />
              </Field>

              <Field label="管理令牌" htmlFor="login-token" required>
                <Input
                  id="login-token"
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="输入安装时生成的管理令牌"
                  autoComplete="off"
                />
              </Field>

              {error && (
                <div className="rounded-lg border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs text-danger">
                  {error}
                </div>
              )}

              <div className="flex items-center justify-between pt-2">
                <div className="flex items-center gap-1.5 text-[11px] text-muted">
                  <ShieldCheck className="h-3.5 w-3.5 text-brand" />
                  <span>先核验 /api/login 再提交凭据</span>
                </div>
                <Button type="submit" variant="primary" loading={connecting} className="px-5">
                  <span>连接</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </form>
          </Card>

          {/* 右侧已保存服务器 */}
          <Card className="flex flex-col p-6 lg:col-span-5 bg-sidebar/40">
            <div className="mb-4">
              <h2 className="text-[15px] font-semibold text-fg">已保存服务器</h2>
              <p className="mt-0.5 text-xs text-muted">快速回填之前连接过的管理地址</p>
            </div>

            {preferences.servers.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-border py-10 text-center">
                <p className="text-xs font-medium text-fg-secondary">暂无历史记录</p>
                <p className="mt-1 text-[11px] text-muted">成功连接后会自动保存在这里</p>
              </div>
            ) : (
              <div className="space-y-2 overflow-y-auto max-h-72 pr-0.5">
                {preferences.servers.map((srv) => {
                  const selected = normalizeServerUrl(url) === normalizeServerUrl(srv.url)
                  return (
                    <div
                      key={srv.url}
                      className={cn(
                        'group flex items-center justify-between gap-2 rounded-xl border p-3 transition-all',
                        selected
                          ? 'border-brand/50 bg-brand-soft/60'
                          : 'border-border bg-surface hover:border-border-strong'
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => void selectSavedServer(srv.url)}
                        className="min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <div className="truncate text-[13px] font-medium text-fg">
                          {srv.brand || 'TraaAuth 服务器'}
                        </div>
                        <div className="truncate font-mono text-[11px] text-muted">{srv.url}</div>
                        {srv.lastConnectedAt && (
                          <div className="mt-1 inline-flex items-center gap-1 text-[10px] text-muted">
                            <Clock className="h-2.5 w-2.5" />
                            <span>{formatUnixTime(Math.floor(srv.lastConnectedAt / 1000))}</span>
                          </div>
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={`删除服务器 ${srv.url}`}
                        onClick={() => void removeSavedServer(srv.url)}
                        className="rounded-md p-1.5 text-muted opacity-0 group-hover:opacity-100 hover:bg-danger/10 hover:text-danger transition-all cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  )
}
