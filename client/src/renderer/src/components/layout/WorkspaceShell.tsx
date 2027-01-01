import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { usePanelRef } from 'react-resizable-panels'
import { RefreshCw } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { matchWorkspaceShortcut } from '@shared/shortcuts'
import {
  DeleteSoftwareAlertDialog,
  useLazyMount
} from '@/components/dialogs/DialogPrimitives'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { cn } from '@/lib/utils'
import { extractSoftwarePages } from '@/lib/sandbox/pages'
import { loadSoftwareUiTree } from '@/lib/sandbox/sourceCache'
import {
  canSeeSoftwarePage,
  hasPermission,
  isOwnerUser,
  serverScopeKey,
  useAppStore
} from '@/store/useAppStore'
import { isSystemPage } from '@/store/types'
import type { SoftwareSummary } from '@shared/types'
import { SoftwareSidebar } from './SoftwareSidebar'
import { WorkspaceContent } from './WorkspaceContent'
import { WorkspaceHeader } from './WorkspaceHeader'

const CreateSoftwareDialog = lazy(() =>
  import('@/components/dialogs/CreateSoftwareDialog').then((m) => ({
    default: m.CreateSoftwareDialog
  }))
)
const SettingsDialog = lazy(() =>
  import('@/components/dialogs/SettingsDialog').then((m) => ({
    default: m.SettingsDialog
  }))
)
const SoftwareSettingsDialog = lazy(() =>
  import('@/components/dialogs/SoftwareSettingsDialog').then((m) => ({
    default: m.SoftwareSettingsDialog
  }))
)

export function WorkspaceShell({ onRequestDisconnect }: { onRequestDisconnect: () => void }) {
  const {
    serverUrl,
    currentUser,
    apps,
    activeSoftwareId,
    expandedSoftwareIds,
    softwarePage,
    navHistory,
    navIndex,
    preferences,
    softwarePagesBySoftware,
    softwarePagesLoaded,
    uiSourcesRevision,
    settingsDialogOpen,
    softwareSettingsTargetId,
    getCallOptions,
    enterSoftware,
    setSoftwarePage,
    navigateBack,
    navigateForward,
    setSoftwarePages,
    updatePreferences,
    openSettings,
    runWithDraftGuard
  } = useAppStore(
    useShallow((s) => ({
      serverUrl: s.serverUrl,
      currentUser: s.currentUser,
      apps: s.apps,
      activeSoftwareId: s.activeSoftwareId,
      expandedSoftwareIds: s.expandedSoftwareIds,
      softwarePage: s.softwarePage,
      navHistory: s.navHistory,
      navIndex: s.navIndex,
      preferences: s.preferences,
      softwarePagesBySoftware: s.softwarePagesBySoftware,
      softwarePagesLoaded: s.softwarePagesLoaded,
      uiSourcesRevision: s.uiSourcesRevision,
      settingsDialogOpen: s.settingsDialogOpen,
      softwareSettingsTargetId: s.softwareSettingsTargetId,
      getCallOptions: s.getCallOptions,
      enterSoftware: s.enterSoftware,
      setSoftwarePage: s.setSoftwarePage,
      navigateBack: s.navigateBack,
      navigateForward: s.navigateForward,
      setSoftwarePages: s.setSoftwarePages,
      updatePreferences: s.updatePreferences,
      openSettings: s.openSettings,
      runWithDraftGuard: s.runWithDraftGuard
    }))
  )

  const canManageSoftware = hasPermission(currentUser, 'software_manage')
  const canEditSettings = hasPermission(currentUser, 'settings')
  const canUseResources = hasPermission(currentUser, 'resources')

  const activeSoftware = useMemo(
    () => apps.find((a) => a.id === activeSoftwareId) || null,
    [apps, activeSoftwareId]
  )

  const [createOpen, setCreateOpen] = useState(false)
  const createMounted = useLazyMount(createOpen)
  const settingsMounted = useLazyMount(settingsDialogOpen)
  const swSettingsMounted = useLazyMount(Boolean(softwareSettingsTargetId))
  const [deleteTarget, setDeleteTarget] = useState<SoftwareSummary | null>(null)
  const [pageRefreshKey, setPageRefreshKey] = useState(0)
  const scannedSigRef = useRef<Record<string, string>>({})
  const scanSeqRef = useRef<Record<string, number>>({})
  const sidebarPanelRef = usePanelRef()
  const sidebarCollapsedRef = useRef(preferences.sidebarCollapsed)
  sidebarCollapsedRef.current = preferences.sidebarCollapsed

  useLayoutEffect(() => {
    const panel = sidebarPanelRef.current
    if (!panel) return
    if (preferences.sidebarCollapsed) {
      if (!panel.isCollapsed()) panel.collapse()
    } else if (panel.isCollapsed()) {
      panel.expand()
    }
  }, [preferences.sidebarCollapsed, sidebarPanelRef])

  const scanSoftwarePages = useCallback(
    async (sw: SoftwareSummary) => {
      const seq = (scanSeqRef.current[sw.id] || 0) + 1
      scanSeqRef.current[sw.id] = seq
      try {
        const { entries, files } = await loadSoftwareUiTree(
          getCallOptions(),
          sw.id,
          sw.revision,
          uiSourcesRevision
        )
        if (scanSeqRef.current[sw.id] !== seq) return
        setSoftwarePages(sw.id, extractSoftwarePages(sw.id, entries, files))
      } catch {
        if (scanSeqRef.current[sw.id] !== seq) return
        setSoftwarePages(sw.id, [])
      }
    },
    [getCallOptions, setSoftwarePages, uiSourcesRevision]
  )

  useEffect(() => {
    const targets = new Set<string>(expandedSoftwareIds)
    if (activeSoftwareId) targets.add(activeSoftwareId)
    if (softwareSettingsTargetId) targets.add(softwareSettingsTargetId)
    for (const id of targets) {
      const sw = apps.find((a) => a.id === id)
      if (!sw) continue
      const sig = `${sw.revision}:${uiSourcesRevision}`
      if (scannedSigRef.current[id] === sig) continue
      scannedSigRef.current[id] = sig
      void scanSoftwarePages(sw)
    }
  }, [
    apps,
    activeSoftwareId,
    expandedSoftwareIds,
    softwareSettingsTargetId,
    uiSourcesRevision,
    scanSoftwarePages
  ])

  const activeVisiblePages = useMemo(() => {
    if (!activeSoftware) return []
    return (softwarePagesBySoftware[activeSoftware.id] || []).filter(
      (p) => p.slug !== 'settings' && canSeeSoftwarePage(currentUser, p.perm)
    )
  }, [activeSoftware, softwarePagesBySoftware, currentUser])

  const activePagesLoaded = Boolean(activeSoftware && softwarePagesLoaded[activeSoftware.id])

  const owner = isOwnerUser(currentUser)
  const inSystemView = isSystemPage(softwarePage)

  useEffect(() => {
    if (inSystemView && !owner) {
      setSoftwarePage(activeVisiblePages[0]?.id || 'page:overview')
      return
    }
    if (inSystemView || !activeSoftware || !activePagesLoaded) return
    const pageHidden =
      softwarePage.startsWith('page:') && !activeVisiblePages.some((p) => p.id === softwarePage)
    const toolBlocked =
      !canUseResources && (softwarePage === 'resources' || softwarePage === 'diagnostics')
    if ((pageHidden || toolBlocked) && activeVisiblePages.length > 0) {
      setSoftwarePage(activeVisiblePages[0].id)
    }
  }, [
    owner,
    inSystemView,
    activeSoftware,
    activePagesLoaded,
    activeVisiblePages,
    softwarePage,
    canUseResources,
    setSoftwarePage
  ])

  const canGoBack = navIndex > 0
  const canGoForward = navIndex >= 0 && navIndex < navHistory.length - 1

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const shortcut = matchWorkspaceShortcut(e)
      if (!shortcut) return
      if (shortcut === 'back') {
        if (!canGoBack) return
        e.preventDefault()
        runWithDraftGuard('后退', navigateBack)
      } else if (shortcut === 'forward') {
        if (!canGoForward) return
        e.preventDefault()
        runWithDraftGuard('前进', navigateForward)
      } else if (shortcut === 'settings') {
        e.preventDefault()
        openSettings('general')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [canGoBack, canGoForward, navigateBack, navigateForward, openSettings, runWithDraftGuard])

  const scopeKey = serverScopeKey(serverUrl)
  const pinnedIds = preferences.pinnedSoftware?.[scopeKey] || []
  const lastOpenedMap = preferences.softwareLastOpened?.[scopeKey] || {}

  const sortedApps = useMemo(
    () =>
      [...apps].sort((a, b) => {
        const ap = pinnedIds.includes(a.id)
        const bp = pinnedIds.includes(b.id)
        if (ap !== bp) return ap ? -1 : 1
        return (lastOpenedMap[b.id] || 0) - (lastOpenedMap[a.id] || 0)
      }),
    [apps, pinnedIds, lastOpenedMap]
  )

  const activePageMeta = useMemo(() => {
    if (inSystemView || !activeSoftware || !softwarePage.startsWith('page:')) return null
    return activeVisiblePages.find((p) => p.id === softwarePage) || null
  }, [inSystemView, activeSoftware, softwarePage, activeVisiblePages])

  const pageTitle = useMemo(() => {
    if (softwarePage === 'system:members') return '成员与权限'
    if (softwarePage === 'system:logs') return '运行日志'
    if (activePageMeta) return activePageMeta.title
    if (softwarePage === 'resources') return '资源管理器'
    if (softwarePage === 'diagnostics') return '运行诊断'
    return ''
  }, [activePageMeta, softwarePage])

  const showPageHeader = Boolean(inSystemView || activeSoftware)

  const handleRefresh = useCallback(() => {
    setPageRefreshKey((k) => k + 1)
    if (
      !inSystemView &&
      activeSoftware &&
      !activePageMeta &&
      softwarePage !== 'diagnostics' &&
      softwarePage !== 'resources'
    ) {
      void scanSoftwarePages(activeSoftware)
    }
  }, [inSystemView, activeSoftware, activePageMeta, softwarePage, scanSoftwarePages])

  return (
    <SidebarProvider
      open={!preferences.sidebarCollapsed}
      onOpenChange={(open) => void updatePreferences({ sidebarCollapsed: !open })}
      className="flex h-full min-h-0 flex-col overflow-hidden bg-sidebar"
    >
      <WorkspaceHeader canGoBack={canGoBack} canGoForward={canGoForward} />

      <ResizablePanelGroup
        orientation="horizontal"
        className="min-h-0 flex-1 overflow-hidden bg-sidebar"
      >
        <ResizablePanel
          panelRef={sidebarPanelRef}
          defaultSize="248px"
          minSize="200px"
          maxSize="380px"
          collapsible
          collapsedSize="0px"
          onResize={(size) => {
            const collapsed = size.inPixels <= 1
            if (collapsed !== sidebarCollapsedRef.current) {
              void updatePreferences({ sidebarCollapsed: collapsed })
            }
          }}
          className="min-h-0 overflow-hidden"
        >
          <SoftwareSidebar
            sortedApps={sortedApps}
            pinnedIds={pinnedIds}
            canManageSoftware={canManageSoftware}
            canEditSettings={canEditSettings}
            canUseResources={canUseResources}
            onCreateSoftware={() => setCreateOpen(true)}
            onDeleteSoftware={setDeleteTarget}
            onRequestDisconnect={onRequestDisconnect}
          />
        </ResizablePanel>

        <ResizableHandle
          className={
            preferences.sidebarCollapsed
              ? 'pointer-events-none w-0 bg-transparent opacity-0'
              : 'w-2 cursor-col-resize bg-transparent after:w-0.5 hover:after:bg-border/80'
          }
        />

        <ResizablePanel minSize="40%" className="min-h-0">
          <div className={cn('h-full min-h-0 p-2 pt-0', !preferences.sidebarCollapsed && 'pl-0')}>
            <SidebarInset className="h-full min-h-0 overflow-hidden rounded-xl border border-border/50 shadow-sm">
              <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                {showPageHeader && (
                  <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border/60 px-5">
                    <div className="flex min-w-0 items-center gap-2">
                      <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
                        {pageTitle}
                      </h1>
                      {!inSystemView && activeSoftware && !activeSoftware.enabled && (
                        <Badge variant="secondary">已停用</Badge>
                      )}
                    </div>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="刷新当前页"
                      title="刷新当前页"
                      onClick={handleRefresh}
                    >
                      <RefreshCw />
                    </Button>
                  </div>
                )}

                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  <WorkspaceContent
                    appsCount={apps.length}
                    activeSoftware={activeSoftware}
                    softwarePage={softwarePage}
                    activePagesLoaded={activePagesLoaded}
                    activePageMeta={activePageMeta}
                    pageRefreshKey={pageRefreshKey}
                    canManageSoftware={canManageSoftware}
                    canUseResources={canUseResources}
                    isOwner={owner}
                    onCreateSoftware={() => setCreateOpen(true)}
                    onOpenResources={() => setSoftwarePage('resources')}
                  />
                </div>
              </div>
            </SidebarInset>
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>

      {createMounted && (
        <Suspense fallback={null}>
          <CreateSoftwareDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            onCreated={(sw) => enterSoftware(sw.id)}
          />
        </Suspense>
      )}

      {settingsMounted && (
        <Suspense fallback={null}>
          <SettingsDialog onRequestDisconnect={onRequestDisconnect} />
        </Suspense>
      )}

      {swSettingsMounted && (
        <Suspense fallback={null}>
          <SoftwareSettingsDialog />
        </Suspense>
      )}

      <DeleteSoftwareAlertDialog
        software={deleteTarget}
        onClose={() => setDeleteTarget(null)}
      />
    </SidebarProvider>
  )
}
