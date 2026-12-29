import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowRight,
  Database,
  Monitor,
  Moon,
  RefreshCw,
  Search,
  Server,
  Sun,
  Trash2
} from 'lucide-react'
import { toast } from 'sonner'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Spinner,
  cn
} from '@/components/ui/Primitives'
import { Modal } from '@/components/ui/Overlay'
import {
  ApiError,
  fetchLoginDescriptor,
  listSoftware,
  manageCall,
  normalizeServerUrl
} from '@/lib/api'
import { formatLogMillis, formatUnixTime } from '@/lib/format'
import { useAppStore } from '@/store/useAppStore'
import type { DatabaseSpace, ServerLogItem, ThemePreference } from '@shared/types'

export function ServersPage() {
  const {
    serverUrl,
    brand,
    preferences,
    completeLogin,
    removeSavedServer
  } = useAppStore()

  const [switchTarget, setSwitchTarget] = useState<string | null>(null)
  const [newUrl, setNewUrl] = useState('')
  const [token, setToken] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleSwitch = async (e: React.FormEvent) => {
    e.preventDefault()
    const targetUrl = normalizeServerUrl(switchTarget || newUrl)
    if (!targetUrl || !token.trim()) {
      toast.error('请填写管理地址和令牌')
      return
    }
    setSubmitting(true)
    try {
      const desc = await fetchLoginDescriptor(targetUrl)
      const apps = await listSoftware({ serverUrl: targetUrl, token: token.trim() })
      await completeLogin({
        serverUrl: targetUrl,
        token: token.trim(),
        brand: desc.brand,
        apps
      })
      toast.success(`已切换到 ${desc.brand || targetUrl}`)
      setSwitchTarget(null)
      setNewUrl('')
      setToken('')
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '切换服务器失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title="管理服务器"
        description="查看当前连接，或在已记录的服务器之间原地切换"
        actions={
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setSwitchTarget('')
              setNewUrl('')
              setToken('')
            }}
          >
            连接其他服务器
          </Button>
        }
      />

      <Card className="p-5">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-soft text-brand shrink-0">
              <Server className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-fg">{brand}</span>
                <Badge tone="success" dot>
                  已连接
                </Badge>
              </div>
              <div className="mt-0.5 truncate font-mono text-xs text-muted">{serverUrl}</div>
            </div>
          </div>
        </div>
      </Card>

      <div className="space-y-2.5">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">已保存服务器</h2>
        {preferences.servers.map((srv) => {
          const isCurrent = normalizeServerUrl(srv.url) === normalizeServerUrl(serverUrl)
          return (
            <Card key={srv.url} className="flex items-center justify-between gap-4 px-4 py-3.5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-medium text-fg">
                    {srv.brand || 'TraaAuth 服务器'}
                  </span>
                  {isCurrent && <Badge tone="info">当前</Badge>}
                </div>
                <div className="mt-0.5 truncate font-mono text-xs text-muted">{srv.url}</div>
                {srv.lastConnectedAt && (
                  <div className="mt-0.5 text-[11px] text-muted">
                    最近连接：{formatUnixTime(Math.floor(srv.lastConnectedAt / 1000))}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!isCurrent && (
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setSwitchTarget(srv.url)
                      setToken('')
                    }}
                  >
                    切换
                    <ArrowRight className="h-3 w-3" />
                  </Button>
                )}
                {!isCurrent && (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="text-muted hover:text-danger"
                    onClick={() => void removeSavedServer(srv.url)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </Card>
          )
        })}
      </div>

      <Modal
        open={switchTarget !== null}
        onClose={() => setSwitchTarget(null)}
        title="切换服务器"
        description="将替换当前窗口的连接。管理令牌不会写入磁盘。"
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setSwitchTarget(null)}>
              取消
            </Button>
            <Button variant="primary" loading={submitting} onClick={handleSwitch}>
              连接并切换
            </Button>
          </>
        }
      >
        <form onSubmit={handleSwitch} className="space-y-4">
          <Field label="管理地址" required>
            <Input
              value={switchTarget || newUrl}
              readOnly={Boolean(switchTarget)}
              onChange={(e) => setNewUrl(e.target.value)}
              placeholder="https://admin.example.com"
            />
          </Field>
          <Field label="管理令牌" required>
            <Input
              type="password"
              autoFocus
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="输入目标服务器的管理令牌"
            />
          </Field>
        </form>
      </Modal>
    </div>
  )
}

export function ServerLogsPage() {
  const { getCallOptions } = useAppStore()
  const [items, setItems] = useState<ServerLogItem[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await manageCall<{ items?: ServerLogItem[] }>(
        { ...getCallOptions(), scope: 'server' },
        { op: 'server_logs' }
      )
      setItems(Array.isArray(data.items) ? data.items : [])
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载服务器日志失败')
    } finally {
      setLoading(false)
    }
  }, [getCallOptions])

  useEffect(() => {
    void load()
  }, [load])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (row) =>
        row.message.toLowerCase().includes(q) ||
        row.source.toLowerCase().includes(q) ||
        row.level.toLowerCase().includes(q)
    )
  }, [items, query])

  const levelTone = (level: string) => {
    if (level.includes('错') || level.toLowerCase().includes('err')) return 'danger'
    if (level.includes('警') || level.toLowerCase().includes('warn')) return 'warning'
    return 'default'
  }

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="运行日志"
        description="当前服务端进程的事件摘要"
        actions={
          <Button variant="outline" size="sm" loading={loading} onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </Button>
        }
      />

      <div className="mb-4 max-w-sm relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="筛选日志级别、来源或内容…"
          className="pl-8.5"
        />
      </div>

      {error ? (
        <Card className="p-4 text-xs text-danger border-danger/30 bg-danger/5">{error}</Card>
      ) : loading && items.length === 0 ? (
        <Spinner label="加载日志…" />
      ) : filtered.length === 0 ? (
        <EmptyState title="暂无服务器日志" />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-border bg-sidebar/60 text-[11px] font-medium text-muted">
                <tr>
                  <th className="px-4 py-2.5 w-40">时间</th>
                  <th className="px-4 py-2.5 w-24">级别</th>
                  <th className="px-4 py-2.5 w-32">来源</th>
                  <th className="px-4 py-2.5">内容</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((row, idx) => (
                  <tr key={row.id ?? idx} className="hover:bg-surface-hover/60 transition-colors">
                    <td className="px-4 py-2.5 font-mono text-xs text-muted whitespace-nowrap">
                      {formatLogMillis(row.time)}
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge tone={levelTone(row.level)}>{row.level}</Badge>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-fg-secondary">{row.source}</td>
                    <td className="px-4 py-2.5 text-fg break-all">{row.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  )
}

export function DatabaseSchemaPage() {
  const { getCallOptions } = useAppStore()
  const [spaces, setSpaces] = useState<DatabaseSpace[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await manageCall<DatabaseSpace[]>(
        { ...getCallOptions(), scope: 'server' },
        { op: 'database_schema' }
      )
      setSpaces(Array.isArray(data) ? data : [])
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '读取数据库结构失败')
    } finally {
      setLoading(false)
    }
  }, [getCallOptions])

  useEffect(() => {
    void load()
  }, [load])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return spaces
    return spaces.filter(
      (sp) =>
        sp.name.toLowerCase().includes(q) ||
        sp.fields.some((f) => f.name.toLowerCase().includes(q)) ||
        sp.indexes.some((i) => i.name.toLowerCase().includes(q))
    )
  }, [spaces, query])

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="数据库结构"
        description="Tarantool 空间、字段与索引定义（只读元信息，不读取业务数据）"
        actions={
          <Button variant="outline" size="sm" loading={loading} onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </Button>
        }
      />

      <div className="mb-4 max-w-sm relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="筛选空间名、字段或索引…"
          className="pl-8.5"
        />
      </div>

      {error ? (
        <Card className="p-4 text-xs text-danger border-danger/30 bg-danger/5">{error}</Card>
      ) : loading && spaces.length === 0 ? (
        <Spinner label="加载数据库结构…" />
      ) : filtered.length === 0 ? (
        <EmptyState icon={<Database className="h-5 w-5" />} title="暂无匹配的数据库空间" />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {filtered.map((sp) => (
            <Card key={sp.name} className="p-4">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-border">
                <code className="font-mono text-sm font-semibold text-fg">{sp.name}</code>
                <Badge tone={sp.system ? 'default' : 'info'}>
                  {sp.system ? '系统空间' : '应用空间'}
                </Badge>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-4 text-xs">
                <div>
                  <div className="mb-1.5 text-[11px] font-medium text-muted">
                    字段 ({sp.fields.length})
                  </div>
                  <div className="space-y-1">
                    {sp.fields.map((f) => (
                      <div key={f.name} className="flex items-center justify-between font-mono">
                        <span className="text-fg truncate">{f.name}</span>
                        <span className="text-muted ml-2">{f.type}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="mb-1.5 text-[11px] font-medium text-muted">
                    索引 ({sp.indexes.length})
                  </div>
                  <div className="space-y-1">
                    {sp.indexes.map((i) => (
                      <div key={i.name} className="flex items-center justify-between font-mono">
                        <span className="text-fg truncate">{i.name}</span>
                        <span className="text-muted ml-2">{i.type}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}

export function PreferencesPage() {
  const { preferences, updatePreferences, appVersion } = useAppStore()

  const themeOptions: Array<{ value: ThemePreference; label: string; icon: React.ReactNode }> = [
    { value: 'system', label: '跟随系统', icon: <Monitor className="h-4 w-4" /> },
    { value: 'light', label: '浅色模式', icon: <Sun className="h-4 w-4" /> },
    { value: 'dark', label: '深色模式', icon: <Moon className="h-4 w-4" /> }
  ]

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title="偏好设置" description="本机外观、布局密度与客户端信息" />

      <Card className="p-5 space-y-5">
        <div>
          <h3 className="text-sm font-semibold text-fg">外观主题</h3>
          <p className="mt-0.5 text-xs text-muted">自动同步至沙箱自定义页面</p>
          <div className="mt-3 grid grid-cols-3 gap-3">
            {themeOptions.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => void updatePreferences({ theme: opt.value })}
                className={cn(
                  'flex items-center justify-center gap-2 rounded-xl border py-3 text-xs font-medium transition-all cursor-pointer',
                  preferences.theme === opt.value
                    ? 'border-brand bg-brand-soft text-brand'
                    : 'border-border bg-bg text-fg-secondary hover:border-border-strong'
                )}
              >
                {opt.icon}
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="border-t border-border pt-5">
          <h3 className="text-sm font-semibold text-fg">界面密度</h3>
          <div className="mt-3 flex gap-3">
            {(['comfortable', 'compact'] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => void updatePreferences({ density: d })}
                className={cn(
                  'rounded-lg border px-4 py-2 text-xs font-medium transition-all cursor-pointer',
                  preferences.density === d
                    ? 'border-brand bg-brand-soft text-brand'
                    : 'border-border bg-bg text-fg-secondary hover:border-border-strong'
                )}
              >
                {d === 'comfortable' ? '舒适（默认）' : '紧凑（高信息密度）'}
              </button>
            ))}
          </div>
        </div>
      </Card>

      <Card className="p-5 text-xs text-muted space-y-1">
        <div className="text-sm font-semibold text-fg">关于 TraaAuth 桌面端</div>
        <div>版本：v{appVersion}（Electron + React + TypeScript + CodeMirror 6）</div>
        <div>协议：管理接口 traaauth/2 · 终端实时协议 traaauth/3</div>
      </Card>
    </div>
  )
}
