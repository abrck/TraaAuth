import './sandbox.css'
import React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AlertTriangle, Code2 } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  CHANNEL,
  TraaContext,
  applyDark,
  handleBridgeMessage,
  installSandboxGlobals,
  traaApi,
  useTraa,
  type TraaBridgeApi
} from './bridge'
import { createBuiltinModules } from './uiExports'

declare global {
  interface Window {
    __TRAA_CHANNEL__?: string
    __TRAA_DARK__?: boolean
    __TRAA_REGISTRY__?: Record<
      string,
      (
        require: (id: string) => unknown,
        module: { exports: Record<string, unknown> },
        exports: Record<string, unknown>
      ) => void
    >
    __TRAA_CSS__?: Record<string, string>
    __TRAA_JSON__?: Record<string, unknown>
    __TRAA_MOUNT_ENTRY__?: (entry: string, mountId: number) => void
    React?: typeof React
    traa?: TraaBridgeApi
  }
}

installSandboxGlobals()

const BUILTIN_MODULES = createBuiltinModules(traaApi, useTraa)

function normalizePosix(fromFile: string, rel: string): string {
  const parts = fromFile.split('/').slice(0, -1)
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 0) parts.pop()
    } else {
      parts.push(seg)
    }
  }
  return parts.join('/')
}

function createModuleLoader() {
  const registry = window.__TRAA_REGISTRY__ || {}
  const cssMap = window.__TRAA_CSS__ || {}
  const jsonMap = window.__TRAA_JSON__ || {}
  const cache = new Map<string, { exports: unknown }>()
  const appliedCss = new Set<string>()

  const resolveKey = (fromFile: string, specifier: string): string | null => {
    const base = specifier.startsWith('.')
      ? normalizePosix(fromFile, specifier)
      : specifier.replace(/^\/+/, '')
    const candidates = [
      base,
      `${base}.tsx`,
      `${base}.ts`,
      `${base}.jsx`,
      `${base}.js`,
      `${base}.json`,
      `${base}.css`,
      `${base}/index.tsx`,
      `${base}/index.ts`,
      `${base}/index.jsx`,
      `${base}/index.js`
    ]
    for (const c of candidates) {
      if (c in registry || c in cssMap || c in jsonMap) return c
    }
    return null
  }

  const reqFrom = (fromFile: string) => (specifier: string): unknown => {
    if (specifier in BUILTIN_MODULES) {
      return BUILTIN_MODULES[specifier]
    }
    const resolved = resolveKey(fromFile, specifier)
    if (!resolved) {
      throw new Error(`找不到模块 "${specifier}"（从 ${fromFile} 导入）`)
    }
    if (resolved in cssMap) {
      if (!appliedCss.has(resolved)) {
        appliedCss.add(resolved)
        const style = document.createElement('style')
        style.setAttribute('data-traa-user-css', resolved)
        style.textContent = cssMap[resolved]
        document.head.appendChild(style)
      }
      return {}
    }
    if (resolved in jsonMap) {
      return jsonMap[resolved]
    }
    const hit = cache.get(resolved)
    if (hit) return hit.exports
    const mod: { exports: Record<string, unknown> } = { exports: {} }
    cache.set(resolved, mod)
    registry[resolved](reqFrom(resolved), mod, mod.exports)
    return mod.exports
  }

  return reqFrom
}

function ErrorAlertCard({
  title,
  message,
  entry
}: {
  title: string
  message: string
  entry: string
}) {
  return (
    <div className="p-6">
      <Alert variant="destructive">
        <AlertTriangle />
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription className="mt-1 flex flex-col gap-2">
          <pre className="whitespace-pre-wrap font-mono text-xs">{message}</pre>
          {traaApi.permissions.canManageResources && (
            <div>
              <Button size="xs" variant="outline" onClick={() => void traaApi.openSource(entry)}>
                <Code2 data-icon="inline-start" />
                编辑源码
              </Button>
            </div>
          )}
        </AlertDescription>
      </Alert>
    </div>
  )
}

class SandboxErrorBoundary extends React.Component<
  { entry: string; onError: (msg: string) => void; children: React.ReactNode },
  { error: string | null }
> {
  state: { error: string | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error: error?.message || String(error) }
  }

  componentDidCatch(error: Error) {
    this.props.onError(error?.message || String(error))
  }

  render() {
    if (this.state.error) {
      return (
        <ErrorAlertCard
          title="页面渲染异常"
          message={this.state.error}
          entry={this.props.entry}
        />
      )
    }
    return this.props.children
  }
}

let root: Root | null = null

function mountEntry(entry: string, mountId: number) {
  document.querySelectorAll('style[data-traa-user-css]').forEach((el) => el.remove())
  const container = document.getElementById('sandbox-root')
  if (!container) return
  if (!root) {
    root = createRoot(container)
  }

  try {
    const reqFrom = createModuleLoader()
    const mod = reqFrom(entry)(entry) as Record<string, unknown>
    const PageComp = (mod?.default || mod) as React.ComponentType | undefined
    if (typeof PageComp !== 'function') {
      throw new Error(`页面 ${entry} 必须使用 export default function Page() 导出 React 组件`)
    }
    parent.postMessage({ channel: CHANNEL, type: 'runtime-clear' }, '*')
    root.render(
      <TraaContext.Provider value={traaApi}>
        <SandboxErrorBoundary
          key={`${entry}:${mountId}`}
          entry={entry}
          onError={(message) =>
            parent.postMessage({ channel: CHANNEL, type: 'runtime-error', message }, '*')
          }
        >
          <ScrollArea className="h-full w-full [&>[data-slot=scroll-area-viewport]>div]:!block">
            <div className="min-h-full px-6 py-5">
              <PageComp />
            </div>
          </ScrollArea>
        </SandboxErrorBoundary>
      </TraaContext.Provider>
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    parent.postMessage({ channel: CHANNEL, type: 'runtime-error', message }, '*')
    root.render(<ErrorAlertCard title="页面加载失败" message={message} entry={entry} />)
  }
}

window.__TRAA_MOUNT_ENTRY__ = mountEntry
applyDark(Boolean(window.__TRAA_DARK__))

window.addEventListener('message', (ev) => {
  const msg = ev.data as Record<string, unknown> | null
  if (!msg || msg.channel !== CHANNEL) return
  if (handleBridgeMessage(msg)) return

  if (msg.type === 'mount-bundle') {
    // 通过 <script> 标签执行编译后的页面模块表（仅需 unsafe-inline，无需 unsafe-eval）
    const script = document.createElement('script')
    script.textContent = String(msg.code || '')
    document.head.appendChild(script)
    script.remove()
  }
})

parent.postMessage({ channel: CHANNEL, type: 'sandbox-ready' }, '*')
