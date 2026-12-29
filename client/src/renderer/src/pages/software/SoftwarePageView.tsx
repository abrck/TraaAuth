import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, AlertTriangle, Code2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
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
import {
  ApiError,
  deleteSoftware,
  editSoftware,
  hostOpenFile,
  hostSaveFile,
  invokeSoftwareAction,
  manageCall,
  managementPortFromUrl,
  readResourceFile,
  toggleSoftwareEnabled
} from '@/lib/api'
import {
  buildHtmlPageDocument,
  buildSandboxBootShell,
  compileUiBundle,
  toRelativeResourcePath
} from '@/lib/softwarePages'
import { clearSoftwareUiCache, loadSoftwareUiTree } from '@/lib/uiSourceCache'
import { copyText } from '@/lib/format'
import {
  hasPermission,
  selectEffectiveDark,
  useAppStore,
  type SoftwarePageId
} from '@/store/useAppStore'
import type { SoftwarePageMeta, SoftwareSettings, SoftwareSummary } from '@shared/types'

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
    setCommandPaletteOpen,
    openSettings,
    navigateBack,
    navigateForward,
    runWithDraftGuard
  } = useAppStore()

  const [uiData, setUiData] = useState<{ key: string; files: Record<string, string> } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [runtimeError, setRuntimeError] = useState<string | null>(null)
  const [sandboxReady, setSandboxReady] = useState(false)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [confirmRequest, setConfirmRequest] = useState<{
    title: string
    description: string
    destructive?: boolean
  } | null>(null)

  const iframeRef = useRef<HTMLIFrameElement>(null)
  const mountSeqRef = useRef(0)
  const refreshKeyRef = useRef(refreshKey)
  const confirmResolverRef = useRef<((ok: boolean) => void) | null>(null)

  const askConfirm = useCallback(
    (req: { title: string; description: string; destructive?: boolean }) =>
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
    () => buildSandboxBootShell(channelId, dark),
    // 主题切换由 postMessage 实时同步，不重载引导壳
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [channelId]
  )

  const iframeKey =
    pageMeta.kind === 'html'
      ? `${channelId}-${pageMeta.path}-${refreshKey}`
      : channelId

  useEffect(() => {
    setSandboxReady(false)
  }, [iframeKey])

  const entryRelPath = useMemo(
    () => toRelativeResourcePath(app.id, pageMeta.path),
    [app.id, pageMeta.path]
  )

  // 与侧栏共享同一份软件源码缓存；仅软件修订号或全局刷新变化时重新拉取
  const loadUiSources = useCallback(async () => {
    setLoadError(null)
    try {
      const { files } = await loadSoftwareUiTree(
        getCallOptions(),
        app.id,
        app.revision,
        uiSourcesRevision
      )
      setUiData({ key: `${app.id}:${app.revision}:${uiSourcesRevision}`, files })
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : '读取页面源码失败')
    }
  }, [getCallOptions, app.id, app.revision, uiSourcesRevision])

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

  const currentFilters = pageFilters[pageMeta.id] || pageFilters[pageMeta.slug] || {}

  // 编译 TSX 多文件包或构建 HTML 文档
  const bundle = useMemo<{ code?: string; html?: string; compileError?: string } | null>(() => {
    if (!mergedFiles) return null
    if (pageMeta.kind === 'html') {
      const htmlSrc = mergedFiles[entryRelPath]
      if (htmlSrc === undefined) return { compileError: `找不到页面源码：${entryRelPath}` }
      return {
        html: buildHtmlPageDocument(htmlSrc, channelId, dark, {
          software: app,
          permissions,
          filters: currentFilters,
          serverUrl,
          managementPort: managementPortFromUrl(serverUrl)
        })
      }
    }
    const mountId = ++mountSeqRef.current
    return compileUiBundle(entryRelPath, mergedFiles, mountId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergedFiles, pageMeta.kind, entryRelPath, channelId, refreshKey])

  // 沙箱就绪后将编译好的模块表推送挂载（热刷新 < 5ms，无白屏）
  useEffect(() => {
    if (pageMeta.kind !== 'tsx' || !sandboxReady || !bundle?.code) return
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
    // 仅在源码、页面入口或沙箱就绪变化时重挂载；software/filters/dark 变化由轻量消息增量同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageMeta.kind, sandboxReady, bundle?.code, entryRelPath, channelId])

  // 增量同步深浅色主题（不重载页面）
  useEffect(() => {
    const win = iframeRef.current?.contentWindow
    if (!win) return
    win.postMessage({ channel: channelId, type: 'theme-update', dark }, '*')
  }, [dark, channelId])

  // 增量同步软件元数据与筛选条件（不重载页面）
  useEffect(() => {
    if (!sandboxReady) return
    const win = iframeRef.current?.contentWindow
    if (!win) return
    win.postMessage(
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

  // 宿主 RPC 与快捷键桥接
  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return
      const msg = event.data
      if (!msg || msg.channel !== channelId) return

      if (msg.type === 'sandbox-ready') {
        setSandboxReady(true)
        return
      }
      if (msg.type === 'runtime-clear') {
        setRuntimeError(null)
        return
      }
      if (msg.type === 'runtime-error') {
        setRuntimeError(String(msg.message || '运行异常'))
        return
      }
      if (msg.type === 'shortcut') {
        if (msg.shortcut === 'command-palette') setCommandPaletteOpen(true)
        else if (msg.shortcut === 'settings') openSettings('general')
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
        const params = (msg.params || {}) as Record<string, unknown>
        switch (msg.method) {
          case 'get_software':
            reply({ result: app })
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
          case 'edit_software': {
            if (!hasPermission(currentUser, 'settings')) {
              reply({ error: '当前账号没有修改软件设置权限' })
              break
            }
            const nextName = String(params.name || app.name)
            const patch = (params.settings || {}) as SoftwareSettings
            const ok = await askConfirm({
              title: '确认修改软件设置',
              description: `页面请求将软件「${app.name}」更新为「${nextName}」。`
            })
            if (!ok) {
              reply({ error: '已取消操作' })
              break
            }
            const updated = await editSoftware(getCallOptions(), app, nextName, patch)
            updateAppSummary(updated)
            reply({ result: updated })
            break
          }
          case 'toggle_enabled': {
            if (!hasPermission(currentUser, 'settings')) {
              reply({ error: '当前账号没有启停软件权限' })
              break
            }
            const nextEnabled = Boolean(params.enabled)
            const ok = await askConfirm({
              title: nextEnabled ? '确认启用软件' : '确认停用软件',
              description: `页面请求${nextEnabled ? '启用' : '停用'}软件「${app.name}」。`
            })
            if (!ok) {
              reply({ error: '已取消操作' })
              break
            }
            const updated = await toggleSoftwareEnabled(
              getCallOptions(),
              app,
              nextEnabled
            )
            updateAppSummary(updated)
            reply({ result: updated })
            break
          }
          case 'delete_software': {
            if (!hasPermission(currentUser, 'software_manage')) {
              reply({ error: '当前账号没有删除软件权限' })
              break
            }
            const ok = await askConfirm({
              title: '确认删除软件',
              description: `页面请求永久删除软件「${app.name}」及其全部业务数据。`,
              destructive: true
            })
            if (!ok) {
              reply({ error: '已取消操作' })
              break
            }
            await deleteSoftware(getCallOptions(), app)
            removeAppSummary(app.id)
            reply({ result: true })
            break
          }
          case 'signing_key': {
            const res = await manageCall<{ public_key?: string }>(
              { ...getCallOptions(), scope: app.id },
              { op: 'signing_key' }
            )
            reply({ result: res })
            break
          }
          case 'save_file': {
            const res = await hostSaveFile({
              defaultName: String(params.defaultName || 'export.txt'),
              content: String(params.content || ''),
              base64: Boolean(params.base64)
            })
            reply({ result: res })
            break
          }
          case 'open_file': {
            const res = await hostOpenFile({
              binary: Boolean(params.binary),
              maxBytes: typeof params.maxBytes === 'number' ? params.maxBytes : undefined,
              filters: Array.isArray(params.filters)
                ? (params.filters as Array<{ name: string; extensions: string[] }>)
                : undefined
            })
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
            const rawPage = String(params.page || '')
            const filters =
              params.filters && typeof params.filters === 'object'
                ? (params.filters as Record<string, string>)
                : undefined
            if (
              (rawPage === 'resources' || rawPage === 'data' || rawPage === 'diagnostics') &&
              !hasPermission(currentUser, 'resources')
            ) {
              reply({ error: '当前账号没有资源管理权限' })
              break
            }
            if (rawPage) {
              const target: SoftwarePageId =
                rawPage === 'resources' ||
                rawPage === 'data' ||
                rawPage === 'diagnostics' ||
                rawPage.startsWith('page:')
                  ? (rawPage as SoftwarePageId)
                  : (`page:${rawPage}` as SoftwarePageId)
              setSoftwarePage(target, filters)
            }
            reply({ result: true })
            break
          }
          case 'set_filter': {
            setPageFilter(pageMeta.id, String(params.key || ''), String(params.value || ''))
            reply({ result: true })
            break
          }
          case 'open_source': {
            if (!hasPermission(currentUser, 'resources')) {
              reply({ error: '当前账号没有资源管理权限' })
              break
            }
            const rawPath = String(params.path || pageMeta.path)
            const fullPath = rawPath.startsWith('/')
              ? rawPath
              : `/resources/${app.id}/${rawPath.replace(/^\/+/, '')}`
            openResourceAt(fullPath, typeof params.line === 'number' ? params.line : undefined)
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
  }, [
    channelId,
    app,
    pageMeta.id,
    pageMeta.path,
    currentUser,
    askConfirm,
    getCallOptions,
    updateAppSummary,
    removeAppSummary,
    setSoftwarePage,
    setPageFilter,
    openResourceAt,
    setCommandPaletteOpen,
    openSettings,
    navigateBack,
    navigateForward,
    runWithDraftGuard
  ])

  const showOverlaySpinner = !mergedFiles && !loadError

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
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => openResourceAt(pageMeta.path)}
                >
                  <Code2 data-icon="inline-start" />
                  在资源管理器中修复
                </Button>
              )}
            </AlertTitle>
            <AlertDescription>
              <pre className="mt-1 whitespace-pre-wrap font-mono text-xs">
                {bundle.compileError}
              </pre>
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
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setReloadNonce((n) => n + 1)}
                >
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
      ) : pageMeta.kind === 'html' ? (
        bundle?.html ? (
          <iframe
            ref={iframeRef}
            key={iframeKey}
            title={pageMeta.title}
            sandbox="allow-scripts allow-forms"
            srcDoc={bundle.html}
            className="min-h-0 w-full flex-1 border-0 bg-background"
          />
        ) : null
      ) : (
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
      )}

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
