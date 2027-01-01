import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, AlertTriangle, Code2, RefreshCw } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { ApiError, managementPortFromUrl } from '@/lib/api'
import { toRelativeResourcePath } from '@/lib/sandbox/pages'
import { clearSoftwareUiCache, loadSoftwareUiTree } from '@/lib/sandbox/sourceCache'
import { handleSandboxRpc, type ConfirmRequest } from './sandbox/rpcHandler'
import { hasPermission, selectEffectiveDark, useAppStore } from '@/store/useAppStore'
import type { SoftwarePageMeta, SoftwareSummary } from '@shared/types'

type SandboxCompiler = typeof import('@/lib/sandbox/compiler')
let cachedCompiler: SandboxCompiler | null = null
let compilerPromise: Promise<SandboxCompiler> | null = null

function loadSandboxCompiler(): Promise<SandboxCompiler> {
  if (cachedCompiler) return Promise.resolve(cachedCompiler)
  if (!compilerPromise) {
    compilerPromise = import('@/lib/sandbox/compiler')
      .then((mod) => {
        cachedCompiler = mod
        return mod
      })
      .catch((err) => {
        compilerPromise = null
        throw err
      })
  }
  return compilerPromise
}

export function SoftwarePageView({
  app,
  pageMeta,
  overrideFiles,
  compact = false,
  refreshKey = 0
}: {
  app: SoftwareSummary
  pageMeta: SoftwarePageMeta
  /** 资源管理器实时预览时传入未保存草稿，键为绝对路径或相对 ui/... 路径 */
  overrideFiles?: Record<string, string>
  compact?: boolean
  /** 递增时重新拉取源码并刷新页面数据 */
  refreshKey?: number
}) {
  const dark = useAppStore(selectEffectiveDark)
  const {
    serverUrl,
    currentUser,
    pageFilters,
    uiSourcesRevision,
    getCallOptions,
    updateAppSummary,
    removeAppSummary,
    openResourceAt,
    setSoftwarePage,
    setPageFilter,
    openSettings,
    openSoftwareSettings,
    navigateBack,
    navigateForward,
    runWithDraftGuard
  } = useAppStore(
    useShallow((s) => ({
      serverUrl: s.serverUrl,
      currentUser: s.currentUser,
      pageFilters: s.pageFilters,
      uiSourcesRevision: s.uiSourcesRevision,
      getCallOptions: s.getCallOptions,
      updateAppSummary: s.updateAppSummary,
      removeAppSummary: s.removeAppSummary,
      openResourceAt: s.openResourceAt,
      setSoftwarePage: s.setSoftwarePage,
      setPageFilter: s.setPageFilter,
      openSettings: s.openSettings,
      openSoftwareSettings: s.openSoftwareSettings,
      navigateBack: s.navigateBack,
      navigateForward: s.navigateForward,
      runWithDraftGuard: s.runWithDraftGuard
    }))
  )

  const [sandboxRuntime, setSandboxRuntime] = useState<SandboxCompiler | null>(
    () => cachedCompiler
  )
  const [uiData, setUiData] = useState<{ key: string; files: Record<string, string> } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [runtimeError, setRuntimeError] = useState<string | null>(null)
  const [sandboxReady, setSandboxReady] = useState(false)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null)

  const iframeRef = useRef<HTMLIFrameElement>(null)
  const mountSeqRef = useRef(0)
  const refreshKeyRef = useRef(refreshKey)
  const confirmResolverRef = useRef<((ok: boolean) => void) | null>(null)

  const askConfirm = useCallback(
    (req: ConfirmRequest) =>
      new Promise<boolean>((resolve) => {
        confirmResolverRef.current?.(false)
        confirmResolverRef.current = resolve
        setConfirmRequest(req)
      }),
    []
  )

  const settleConfirm = useCallback((ok: boolean) => {
    confirmResolverRef.current?.(ok)
    confirmResolverRef.current = null
    setConfirmRequest(null)
  }, [])

  useEffect(() => {
    return () => {
      confirmResolverRef.current?.(false)
      confirmResolverRef.current = null
    }
  }, [])

  const uiCacheKey = `${app.id}:${app.revision}:${uiSourcesRevision}`
  const filesMap = uiData && uiData.key === uiCacheKey ? uiData.files : null

  // 同软件持久化同一 React 沙箱实例，切走软件即销毁重建（隔离内存与状态）
  const channelId = useMemo(
    () => `traa-sb-${app.id.slice(0, 8)}-${compact ? 'prev' : 'live'}-${reloadNonce}`,
    [app.id, compact, reloadNonce]
  )

  const bootShellHtml = useMemo(
    () => (sandboxRuntime ? sandboxRuntime.buildSandboxBootShell(channelId, dark) : ''),
    // 主题切换由 postMessage 实时同步，不重载引导壳
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sandboxRuntime, channelId]
  )

  const iframeKey = channelId

  useEffect(() => {
    setSandboxReady(false)
  }, [channelId])

  const entryRelPath = useMemo(
    () => toRelativeResourcePath(app.id, pageMeta.path),
    [app.id, pageMeta.path]
  )

  const loadUiSources = useCallback(async () => {
    setLoadError(null)
    try {
      const [runtime, { files }] = await Promise.all([
        sandboxRuntime ? Promise.resolve(sandboxRuntime) : loadSandboxCompiler(),
        loadSoftwareUiTree(getCallOptions(), app.id, app.revision, uiSourcesRevision)
      ])
      if (!sandboxRuntime) setSandboxRuntime(runtime)
      setUiData({ key: `${app.id}:${app.revision}:${uiSourcesRevision}`, files })
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : '读取页面源码失败')
    }
  }, [sandboxRuntime, getCallOptions, app.id, app.revision, uiSourcesRevision])

  useEffect(() => {
    if (refreshKey !== refreshKeyRef.current) {
      refreshKeyRef.current = refreshKey
      clearSoftwareUiCache(app.id)
    }
    void loadUiSources()
  }, [loadUiSources, reloadNonce, refreshKey, app.id])

  const mergedFiles = useMemo(() => {
    if (!filesMap && !overrideFiles) return null
    const merged: Record<string, string> = { ...(filesMap || {}) }
    if (overrideFiles) {
      for (const [k, v] of Object.entries(overrideFiles)) {
        merged[toRelativeResourcePath(app.id, k)] = v
      }
    }
    return merged
  }, [filesMap, overrideFiles, app.id])

  const permissions = useMemo(
    () => ({
      canDeleteSoftware: hasPermission(currentUser, 'software_manage'),
      canEditSettings: hasPermission(currentUser, 'settings'),
      canManageLicenses: hasPermission(currentUser, 'licenses'),
      canManageSessions: hasPermission(currentUser, 'sessions'),
      canManageResources: hasPermission(currentUser, 'resources')
    }),
    [currentUser]
  )

  const currentFilters = pageFilters[pageMeta.id] || {}

  const bundle = useMemo<{ code?: string; compileError?: string } | null>(() => {
    if (!mergedFiles || !sandboxRuntime) return null
    return sandboxRuntime.compileUiBundle(entryRelPath, mergedFiles, ++mountSeqRef.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergedFiles, sandboxRuntime, entryRelPath, channelId, refreshKey])

  // 沙箱就绪后将编译好的模块表推送挂载（热刷新 < 5ms，无白屏）
  useEffect(() => {
    if (!sandboxReady || !bundle?.code) return
    const win = iframeRef.current?.contentWindow
    if (!win) return
    setRuntimeError(null)
    win.postMessage(
      {
        channel: channelId,
        type: 'mount-bundle',
        code: bundle.code,
        entry: entryRelPath,
        software: app,
        permissions,
        filters: currentFilters,
        serverUrl,
        managementPort: managementPortFromUrl(serverUrl),
        dark
      },
      '*'
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sandboxReady, bundle?.code, entryRelPath, channelId])

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { channel: channelId, type: 'theme-update', dark },
      '*'
    )
  }, [dark, channelId])

  useEffect(() => {
    if (!sandboxReady) return
    iframeRef.current?.contentWindow?.postMessage(
      {
        channel: channelId,
        type: 'context-update',
        software: app,
        permissions,
        filters: currentFilters,
        serverUrl,
        managementPort: managementPortFromUrl(serverUrl)
      },
      '*'
    )
  }, [app, permissions, currentFilters, serverUrl, sandboxReady, channelId])

  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return
      const msg = event.data
      if (!msg || msg.channel !== channelId) return

      if (msg.type === 'sandbox-ready') return setSandboxReady(true)
      if (msg.type === 'runtime-clear') return setRuntimeError(null)
      if (msg.type === 'runtime-error') return setRuntimeError(String(msg.message || '运行异常'))
      if (msg.type === 'shortcut') {
        if (msg.shortcut === 'settings') openSettings('general')
        else if (msg.shortcut === 'back') runWithDraftGuard('后退', navigateBack)
        else if (msg.shortcut === 'forward') runWithDraftGuard('前进', navigateForward)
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
        const result = await handleSandboxRpc(
          String(msg.method || ''),
          (msg.params || {}) as Record<string, unknown>,
          {
            app,
            pageMeta,
            currentUser,
            getCallOptions,
            askConfirm,
            updateAppSummary,
            removeAppSummary,
            setSoftwarePage,
            setPageFilter,
            openResourceAt,
            openSoftwareSettings
          }
        )
        reply(result)
      } catch (err) {
        reply({ error: err instanceof Error ? err.message : '操作执行失败' })
      }
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [
    channelId,
    app,
    pageMeta,
    currentUser,
    askConfirm,
    getCallOptions,
    updateAppSummary,
    removeAppSummary,
    setSoftwarePage,
    setPageFilter,
    openResourceAt,
    openSettings,
    openSoftwareSettings,
    navigateBack,
    navigateForward,
    runWithDraftGuard
  ])

  const showOverlaySpinner = (!mergedFiles || !sandboxRuntime) && !loadError

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col bg-background">
      {loadError && (
        <div className="p-4 pb-0">
          <Alert variant="destructive">
            <AlertCircle />
            <AlertDescription className="flex items-center justify-between gap-3">
              <span>{loadError}</span>
              <Button variant="outline" size="xs" onClick={() => void loadUiSources()}>
                <RefreshCw data-icon="inline-start" />
                重试
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      )}

      {bundle?.compileError && (
        <div className="p-4 pb-0">
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertTitle className="flex items-center justify-between gap-2">
              <span>页面编译错误</span>
              {!compact && permissions.canManageResources && (
                <Button size="xs" variant="outline" onClick={() => openResourceAt(pageMeta.path)}>
                  <Code2 data-icon="inline-start" />
                  在资源管理器中修复
                </Button>
              )}
            </AlertTitle>
            <AlertDescription>
              <pre className="mt-1 whitespace-pre-wrap font-mono text-xs">{bundle.compileError}</pre>
            </AlertDescription>
          </Alert>
        </div>
      )}

      {runtimeError && !bundle?.compileError && (
        <div className="p-4 pb-0">
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertDescription className="flex items-center justify-between gap-3">
              <span className="break-all font-mono text-xs">{runtimeError}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                {!compact && permissions.canManageResources && (
                  <Button size="xs" variant="outline" onClick={() => openResourceAt(pageMeta.path)}>
                    <Code2 data-icon="inline-start" />
                    编辑源码
                  </Button>
                )}
                <Button size="xs" variant="ghost" onClick={() => setReloadNonce((n) => n + 1)}>
                  <RefreshCw data-icon="inline-start" />
                  重载
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        </div>
      )}

      {showOverlaySpinner ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner className="size-5 text-muted-foreground" />
        </div>
      ) : bootShellHtml ? (
        <iframe
          ref={iframeRef}
          key={channelId}
          title={pageMeta.title}
          sandbox="allow-scripts allow-forms"
          srcDoc={bootShellHtml}
          className={cn(
            'min-h-0 w-full flex-1 border-0 bg-background',
            bundle?.compileError && 'hidden'
          )}
        />
      ) : null}

      <AlertDialog
        open={Boolean(confirmRequest)}
        onOpenChange={(open) => {
          if (!open) settleConfirm(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmRequest?.title || '确认操作'}</AlertDialogTitle>
            <AlertDialogDescription>{confirmRequest?.description || ''}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => settleConfirm(false)}>取消</AlertDialogCancel>
            <AlertDialogAction
              variant={confirmRequest?.destructive ? 'destructive' : 'default'}
              onClick={() => settleConfirm(true)}
            >
              确认
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
