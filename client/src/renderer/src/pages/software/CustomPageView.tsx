import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Code2, ExternalLink, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { Badge, Button, Card, Spinner } from '@/components/ui/Primitives'
import {
  ApiError,
  invokeSoftwareAction,
  manageCall,
  readResourceFile
} from '@/lib/api'
import {
  buildSandboxDocument,
  parseCustomPageMeta,
  type SandboxThemeTokens
} from '@/lib/customPages'
import { copyText } from '@/lib/format'
import {
  selectEffectiveDark,
  useAppStore,
  type SoftwarePageId
} from '@/store/useAppStore'
import type { CustomPageMeta, SoftwareSummary } from '@shared/types'

function resolveThemeTokens(dark: boolean): SandboxThemeTokens {
  return dark
    ? {
        mode: 'dark',
        bg: '#0c0e12',
        surface: '#141820',
        surfaceHover: '#1b202b',
        border: 'rgba(255, 255, 255, 0.08)',
        fg: '#f1f5f9',
        muted: '#8b95a5',
        brand: '#129fb2'
      }
    : {
        mode: 'light',
        bg: '#ffffff',
        surface: '#ffffff',
        surfaceHover: '#f2f4f7',
        border: 'rgba(15, 23, 42, 0.085)',
        fg: '#111827',
        muted: '#6b7280',
        brand: '#087887'
      }
}

export function CustomPageView({
  app,
  pageMeta,
  overrideSource,
  compact = false,
  onFallbackBuiltin
}: {
  app: SoftwareSummary
  pageMeta: CustomPageMeta
  overrideSource?: string
  compact?: boolean
  onFallbackBuiltin?: () => void
}) {
  const dark = useAppStore(selectEffectiveDark)
  const {
    getCallOptions,
    customPageRevision,
    openResourceAt,
    setSoftwarePage
  } = useAppStore()

  const [source, setSource] = useState<string | null>(overrideSource ?? pageMeta.source ?? null)
  const [loading, setLoading] = useState(overrideSource === undefined)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [runtimeError, setRuntimeError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)

  const iframeRef = useRef<HTMLIFrameElement>(null)
  const channelId = useMemo(
    () => `traa-sb-${app.id.slice(0, 8)}-${pageMeta.id}-${reloadNonce}-${customPageRevision}`,
    [app.id, pageMeta.id, reloadNonce, customPageRevision]
  )

  const fetchLatest = useCallback(async () => {
    if (overrideSource !== undefined) {
      setSource(overrideSource)
      setLoading(false)
      return
    }
    setLoading(true)
    setLoadError(null)
    try {
      const res = await readResourceFile(getCallOptions(), app.id, pageMeta.path)
      setSource(res.text ?? '')
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : '读取自定义页面源码失败')
    } finally {
      setLoading(false)
    }
  }, [overrideSource, getCallOptions, app.id, pageMeta.path])

  useEffect(() => {
    void fetchLatest()
  }, [fetchLatest, customPageRevision, reloadNonce])

  const liveMeta = useMemo(
    () => (source !== null ? parseCustomPageMeta(pageMeta.path, source) : pageMeta),
    [pageMeta, source]
  )

  const compiled = useMemo(() => {
    if (source === null) return null
    return buildSandboxDocument(liveMeta, source, resolveThemeTokens(dark), channelId)
  }, [liveMeta, source, channelId])

  // 明暗主题切换时热同步给沙箱（无需重载 iframe）
  useEffect(() => {
    const win = iframeRef.current?.contentWindow
    if (!win) return
    win.postMessage(
      { channel: channelId, type: 'theme-update', tokens: resolveThemeTokens(dark) },
      '*'
    )
  }, [dark, channelId])

  // 安全 RPC 桥：仅允许访问当前软件 ID 作用域，绝不透出管理令牌或其它软件
  useEffect(() => {
    setRuntimeError(null)
    const onMessage = async (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return
      const msg = event.data
      if (!msg || msg.channel !== channelId) return

      if (msg.type === 'runtime-error') {
        setRuntimeError(String(msg.message || '运行异常'))
        return
      }
      if (msg.type !== 'rpc-request') return

      const reply = (payload: { result?: unknown; error?: string }) => {
        iframeRef.current?.contentWindow?.postMessage(
          { channel: channelId, type: 'rpc-response', id: msg.id, ...payload },
          '*'
        )
      }

      try {
        const params = (msg.params || {}) as Record<string, unknown>
        switch (msg.method) {
          case 'get_software':
            reply({
              result: {
                id: app.id,
                name: app.name,
                enabled: app.enabled,
                revision: app.revision,
                settings: app.settings
              }
            })
            break
          case 'invoke': {
            const action = String(params.action || '')
            const input =
              params.input && typeof params.input === 'object'
                ? (params.input as Record<string, unknown>)
                : {}
            const result = await invokeSoftwareAction(getCallOptions(), app, action, input)
            reply({ result })
            break
          }
          case 'run': {
            const result = await manageCall(
              { ...getCallOptions(), scope: app.id },
              { op: 'run', id: app.id, input: String(params.input || '') }
            )
            reply({ result })
            break
          }
          case 'read_resource': {
            const relPath = String(params.path || '')
            const fullPath = relPath.startsWith(`/resources/${app.id}/`)
              ? relPath
              : `/resources/${app.id}/${relPath.replace(/^\/+/, '')}`
            const res = await readResourceFile(getCallOptions(), app.id, fullPath)
            reply({ result: res })
            break
          }
          case 'toast': {
            const message = String(params.message || '')
            const tone = String(params.tone || 'info')
            if (tone === 'success') toast.success(message)
            else if (tone === 'error') toast.error(message)
            else if (tone === 'warning') toast.warning(message)
            else toast(message)
            reply({ result: true })
            break
          }
          case 'navigate': {
            const page = String(params.page || '') as SoftwarePageId
            const filters =
              params.filters && typeof params.filters === 'object'
                ? (params.filters as Record<string, string>)
                : undefined
            if (page) setSoftwarePage(page, filters)
            reply({ result: true })
            break
          }
          case 'copy': {
            const ok = await copyText(String(params.text || ''))
            reply({ result: ok })
            break
          }
          default:
            reply({ error: `沙箱不支持的操作：${String(msg.method)}` })
        }
      } catch (err) {
        reply({ error: err instanceof Error ? err.message : '操作执行失败' })
      }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [channelId, app, getCallOptions, setSoftwarePage])

  return (
    <div className={compact ? 'flex h-full flex-col' : 'mx-auto flex h-full max-w-6xl flex-col'}>
      {!compact && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-brand shrink-0" />
              <h1 className="text-[19px] font-semibold tracking-tight text-fg">{liveMeta.title}</h1>
              <Badge tone="info">{liveMeta.kind.toUpperCase()} 沙箱</Badge>
              {liveMeta.replace && <Badge tone="default">覆盖：{liveMeta.replace}</Badge>}
            </div>
            <div className="mt-1 flex items-center gap-2 text-xs text-muted">
              <span>{liveMeta.description || '软件自定义扩展页面，保存源码即热刷新'}</span>
              <span>·</span>
              <code className="font-mono text-[11px]">{pageMeta.path}</code>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onFallbackBuiltin && (
              <Button variant="outline" size="xs" onClick={onFallbackBuiltin}>
                <ExternalLink className="h-3 w-3" />
                查看内置原页面
              </Button>
            )}
            <Button
              variant="outline"
              size="xs"
              onClick={() => openResourceAt(pageMeta.path)}
            >
              <Code2 className="h-3 w-3" />
              编辑源码
            </Button>
            <Button
              variant="outline"
              size="xs"
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              <RefreshCw className="h-3 w-3" />
              热重载
            </Button>
          </div>
        </div>
      )}

      {loadError && (
        <Card className="mb-3 border-danger/30 bg-danger/10 p-4 text-xs text-danger">
          {loadError}
        </Card>
      )}

      {compiled?.compileError && (
        <Card className="mb-3 border-danger/30 bg-danger/10 p-4 text-xs text-danger">
          <div className="mb-1 flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-4 w-4" />
            编译错误
          </div>
          <pre className="mt-1 whitespace-pre-wrap font-mono text-[11px]">
            {compiled.compileError}
          </pre>
        </Card>
      )}

      {runtimeError && (
        <Card className="mb-3 border-warning/30 bg-warning/10 px-4 py-2.5 text-xs text-warning flex items-center gap-2">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span className="font-mono break-all">运行异常：{runtimeError}</span>
        </Card>
      )}

      {loading ? (
        <Spinner label="编译并加载沙箱页面…" />
      ) : compiled?.html ? (
        <div className="relative flex-1 min-h-[420px] overflow-hidden rounded-xl border border-border bg-bg">
          <iframe
            ref={iframeRef}
            key={channelId}
            title={liveMeta.title}
            sandbox="allow-scripts"
            srcDoc={compiled.html}
            className="h-full w-full border-0 bg-transparent"
          />
          {!compact && (
            <div className="pointer-events-none absolute bottom-2 right-3 inline-flex items-center gap-1 rounded-full border border-border bg-elevated/90 px-2 py-0.5 text-[10px] text-muted">
              <ShieldCheck className="h-3 w-3 text-brand" />
              <span>隔离沙箱 · 仅限当前软件权限</span>
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
