import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { usePanelRef } from 'react-resizable-panels'
import {
  Box,
  Check,
  ChevronLeft,
  ChevronRight,
  Folder,
  FolderCode,
  FolderOpen,
  LogOut,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Settings,
  User
} from 'lucide-react'
import { toast } from 'sonner'
import logoUrl from '@assets/traaauth.svg'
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
import { Badge } from '@/components/ui/badge'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbSeparator
} from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle
} from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import {
  Menubar,
  MenubarContent,
  MenubarGroup,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarShortcut,
  MenubarTrigger
} from '@/components/ui/menubar'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup
} from '@/components/ui/resizable'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarTrigger
} from '@/components/ui/sidebar'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { CreateSoftwareDialog } from '@/components/dialogs/CreateSoftwareDialog'
import { SettingsDialog } from '@/components/dialogs/SettingsDialog'
import { renderPageIcon } from '@/components/layout/CommandPalette'
import { DataPage, DiagnosticsPage } from '@/pages/software/DeveloperPages'
import { SoftwarePageView } from '@/pages/software/SoftwarePageView'
import {
  ApiError,
  deleteSoftware,
  toggleSoftwareEnabled
} from '@/lib/api'
import {
  buildSoftwareNavItems,
  discoverSoftwarePagePaths,
  parseSoftwarePageMeta,
  sortSoftwarePages,
  toRelativeResourcePath
} from '@/lib/softwarePages'
import { loadSoftwareUiTree } from '@/lib/uiSourceCache'
import { copyText } from '@/lib/format'
import {
  canSeeSoftwarePage,
  hasPermission,
  isOwnerUser,
  serverScopeKey,
  useAppStore
} from '@/store/useAppStore'
import type { SoftwareSummary } from '@shared/types'

const ResourceWorkspacePage = lazy(() =>
  import('@/pages/software/ResourceWorkspacePage').then((m) => ({
    default: m.ResourceWorkspacePage
  }))
)

export function WorkspaceShell({ onRequestDisconnect }: { onRequestDisconnect: () => void }) {
  const {
    isWebMode,
    platform,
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
    getCallOptions,
    refreshApps,
    updateAppSummary,
    removeAppSummary,
    enterSoftware,
    setSoftwarePage,
    navigateBack,
    navigateForward,
    toggleSoftwareExpanded,
    toggleSoftwarePin,
    setSoftwarePages,
    updatePreferences,
    setCommandPaletteOpen,
    openSettings,
    runWithDraftGuard
  } = useAppStore()

  const owner = isOwnerUser(currentUser)
  const canManageSoftware = hasPermission(currentUser, 'software_manage')
  const canEditSettings = hasPermission(currentUser, 'settings')
  const canUseResources = hasPermission(currentUser, 'resources')

  const activeSoftware = useMemo(
    () => apps.find((a) => a.id === activeSoftwareId) || null,
    [apps, activeSoftwareId]
  )

  const [showFilter, setShowFilter] = useState(false)
  const [filterText, setFilterText] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<SoftwareSummary | null>(null)
  const [deleting, setDeleting] = useState(false)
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
        const paths = discoverSoftwarePagePaths(sw.id, entries)
        const metas = paths.map((p) =>
          parseSoftwarePageMeta(sw.id, p, files[toRelativeResourcePath(sw.id, p)] || '')
        )
        setSoftwarePages(sw.id, sortSoftwarePages(metas))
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
    for (const id of targets) {
      const sw = apps.find((a) => a.id === id)
      if (!sw) continue
      const sig = `${sw.revision}:${uiSourcesRevision}`
      if (scannedSigRef.current[id] === sig) continue
      scannedSigRef.current[id] = sig
      void scanSoftwarePages(sw)
    }
  }, [apps, activeSoftwareId, expandedSoftwareIds, uiSourcesRevision, scanSoftwarePages])

  const activeVisiblePages = useMemo(() => {
    if (!activeSoftware) return []
    return (softwarePagesBySoftware[activeSoftware.id] || []).filter((p) =>
      canSeeSoftwarePage(currentUser, p.perm)
    )
  }, [activeSoftware, softwarePagesBySoftware, currentUser])

  const activePagesLoaded = Boolean(activeSoftware && softwarePagesLoaded[activeSoftware.id])

  useEffect(() => {
    if (!activeSoftware || !activePagesLoaded) return
    const pageHidden =
      softwarePage.startsWith('page:') &&
      !activeVisiblePages.some((p) => p.id === softwarePage)
    const toolBlocked =
      !canUseResources &&
      (softwarePage === 'resources' || softwarePage === 'data' || softwarePage === 'diagnostics')
    if (!pageHidden && !toolBlocked) return
    if (activeVisiblePages.length > 0) {
      setSoftwarePage(activeVisiblePages[0].id)
    }
  }, [
    activeSoftware,
    activePagesLoaded,
    activeVisiblePages,
    softwarePage,
    canUseResources,
    setSoftwarePage
  ])

  const isMac = !isWebMode && platform === 'darwin'
  const showWinOverlayGap = !isWebMode && !isMac
  const canGoBack = navIndex > 0
  const canGoForward = navIndex >= 0 && navIndex < navHistory.length - 1

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowLeft') {
        if (!canGoBack) return
        e.preventDefault()
        runWithDraftGuard('后退', navigateBack)
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowRight') {
        if (!canGoForward) return
        e.preventDefault()
        runWithDraftGuard('前进', navigateForward)
      } else if ((e.metaKey || e.ctrlKey) && e.key === ',') {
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

  const filteredApps = useMemo(() => {
    const q = filterText.trim().toLowerCase()
    if (!q) return sortedApps
    return sortedApps.filter(
      (a) => a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q)
    )
  }, [sortedApps, filterText])

  const pinnedApps = filteredApps.filter((a) => pinnedIds.includes(a.id))
  const unpinnedApps = filteredApps.filter((a) => !pinnedIds.includes(a.id))

  const activePageMeta = useMemo(() => {
    if (!activeSoftware || !softwarePage.startsWith('page:')) return null
    return activeVisiblePages.find((p) => p.id === softwarePage) || null
  }, [activeSoftware, softwarePage, activeVisiblePages])

  const activeContextLabel = useMemo(() => {
    if (activePageMeta) return activePageMeta.title
    if (softwarePage === 'resources') return '资源管理器'
    if (softwarePage === 'data') return '业务数据'
    if (softwarePage === 'diagnostics') return '运行诊断'
    return ''
  }, [activePageMeta, softwarePage])

  const showShellContextBar = Boolean(
    activeSoftware && softwarePage !== 'resources' && softwarePage !== 'data'
  )

  const fallbackView = (
    <div className="flex h-full items-center justify-center">
      <Spinner className="size-5 text-muted-foreground" />
    </div>
  )

  const renderSoftwareBreadcrumb = () => {
    if (!activeSoftware) return null
    return (
      <div className="flex min-w-0 items-center gap-1.5">
        <Breadcrumb>
          <BreadcrumbList className="flex-nowrap gap-1">
            <BreadcrumbItem>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-label={`切换软件，当前：${activeSoftware.name}`}
                    className="-ml-2 max-w-[180px] font-normal text-muted-foreground hover:text-foreground"
                  >
                    <span className="truncate">{activeSoftware.name}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-52">
                  <DropdownMenuGroup>
                    {sortedApps.map((sw) => {
                      const current = sw.id === activeSoftware.id
                      return (
                        <DropdownMenuItem
                          key={sw.id}
                          onSelect={() => {
                            if (current) return
                            runWithDraftGuard(`切换到 ${sw.name}`, () =>
                              enterSoftware(sw.id, softwarePage)
                            )
                          }}
                        >
                          <span className="truncate">{sw.name}</span>
                          {!sw.enabled && (
                            <span className="ml-1 text-[10px] text-muted-foreground">已停用</span>
                          )}
                          {current && <Check className="ml-auto shrink-0" />}
                        </DropdownMenuItem>
                      )
                    })}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </BreadcrumbItem>

            {activeContextLabel && (
              <>
                <BreadcrumbSeparator>/</BreadcrumbSeparator>
                <BreadcrumbItem>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`切换页面，当前：${activeContextLabel}`}
                        className="max-w-[200px] px-2 font-medium tracking-tight text-foreground"
                      >
                        <span className="truncate">{activeContextLabel}</span>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-48">
                      <DropdownMenuGroup>
                        {buildSoftwareNavItems(activeVisiblePages, canUseResources).map((item) => {
                          const current = softwarePage === item.id
                          return (
                            <DropdownMenuItem
                              key={item.id}
                              onSelect={() => {
                                if (current) return
                                runWithDraftGuard(
                                  `切换到 ${activeSoftware.name} · ${item.label}`,
                                  () => setSoftwarePage(item.id)
                                )
                              }}
                            >
                              {renderPageIcon(item.icon)}
                              <span className="truncate">{item.label}</span>
                              {current && <Check className="ml-auto shrink-0" />}
                            </DropdownMenuItem>
                          )
                        })}
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </BreadcrumbItem>
              </>
            )}
          </BreadcrumbList>
        </Breadcrumb>

        {!activeSoftware.enabled && <Badge variant="secondary">已停用</Badge>}
      </div>
    )
  }

  const renderSoftwareContent = () => {
    if (!activeSoftware) {
      return (
        <Empty className="h-full border-none">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Box />
            </EmptyMedia>
            <EmptyTitle>
              {apps.length === 0 ? '还没有软件' : '请从左侧选择一款软件'}
            </EmptyTitle>
            <EmptyDescription>
              {apps.length === 0
                ? canManageSoftware
                  ? '创建第一款软件后即可管理卡密、会话与项目源码'
                  : '当前账号暂无可访问软件，请联系超级管理员分配权限'
                : '展开左侧软件节点查看页面与资源'}
            </EmptyDescription>
          </EmptyHeader>
          {apps.length === 0 && canManageSoftware && (
            <EmptyContent>
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <Plus data-icon="inline-start" />
                新建软件
              </Button>
            </EmptyContent>
          )}
        </Empty>
      )
    }

    if (
      !canUseResources &&
      (softwarePage === 'resources' || softwarePage === 'data' || softwarePage === 'diagnostics')
    ) {
      return (
        <Empty className="h-full border-none">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FolderCode />
            </EmptyMedia>
            <EmptyTitle>当前账号没有资源管理权限</EmptyTitle>
            <EmptyDescription>
              请联系超级管理员为当前账号开启资源管理权限
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )
    }

    if (softwarePage === 'resources') {
      return (
        <Suspense fallback={fallbackView}>
          <ResourceWorkspacePage
            scope={activeSoftware.id}
            app={activeSoftware}
            breadcrumb={renderSoftwareBreadcrumb()}
          />
        </Suspense>
      )
    }
    if (softwarePage === 'data') {
      return <DataPage app={activeSoftware} breadcrumb={renderSoftwareBreadcrumb()} />
    }
    if (softwarePage === 'diagnostics') {
      return (
        <ScrollArea className="min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]>div]:!block">
          <div className="px-6 py-5">
            <DiagnosticsPage app={activeSoftware} refreshKey={pageRefreshKey} />
          </div>
        </ScrollArea>
      )
    }

    if (!activePagesLoaded) {
      return fallbackView
    }

    if (activePageMeta) {
      return (
        <SoftwarePageView
          app={activeSoftware}
          pageMeta={activePageMeta}
          refreshKey={pageRefreshKey}
        />
      )
    }

    return (
      <Empty className="h-full border-none">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FolderCode />
          </EmptyMedia>
          <EmptyTitle>此软件项目尚未包含界面页面</EmptyTitle>
          <EmptyDescription>
            在 <code className="font-mono">ui/pages/</code> 目录下新建{' '}
            <code className="font-mono">.tsx</code> 或 <code className="font-mono">.html</code>{' '}
            文件后将自动挂载到此软件侧栏
          </EmptyDescription>
        </EmptyHeader>
        {canUseResources && (
          <EmptyContent>
            <Button size="sm" variant="outline" onClick={() => setSoftwarePage('resources')}>
              <FolderCode data-icon="inline-start" />
              打开资源管理器
            </Button>
          </EmptyContent>
        )}
      </Empty>
    )
  }

  const renderSoftwareTreeNode = (sw: SoftwareSummary) => {
    const isExpanded = expandedSoftwareIds.includes(sw.id)
    const isActiveSw = activeSoftwareId === sw.id
    const isPinned = pinnedIds.includes(sw.id)
    const swPages = (softwarePagesBySoftware[sw.id] || []).filter((p) =>
      canSeeSoftwarePage(currentUser, p.perm)
    )
    const swLoaded = Boolean(softwarePagesLoaded[sw.id])

    return (
      <Collapsible
        key={sw.id}
        open={isExpanded}
        onOpenChange={() => toggleSoftwareExpanded(sw.id)}
        className="group/collapsible"
      >
        <ContextMenu>
          <SidebarMenuItem>
            <ContextMenuTrigger asChild>
              <CollapsibleTrigger asChild>
                <SidebarMenuButton
                  tooltip={sw.name}
                  isActive={isActiveSw && !isExpanded}
                  className={cn('group/swrow', !sw.enabled && 'text-muted-foreground')}
                >
                  <span className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                    <span className="inline-flex group-hover/swrow:hidden">
                      {isExpanded ? (
                        <FolderOpen className="size-4" />
                      ) : (
                        <Folder className="size-4" />
                      )}
                    </span>
                    <ChevronRight
                      className={cn(
                        'hidden size-3.5 transition-transform duration-150 group-hover/swrow:inline-flex',
                        isExpanded && 'rotate-90'
                      )}
                    />
                  </span>
                  <span className="truncate font-medium">{sw.name}</span>
                </SidebarMenuButton>
              </CollapsibleTrigger>
            </ContextMenuTrigger>

            <SidebarMenuAction
              showOnHover={!isPinned}
              aria-label={isPinned ? '取消固定' : '固定'}
              className={cn(isPinned ? 'text-foreground' : 'text-muted-foreground')}
              onClick={() => void toggleSoftwarePin(serverUrl, sw.id)}
            >
              <Pin />
            </SidebarMenuAction>

            <CollapsibleContent>
              <SidebarMenuSub>
                {!swLoaded && swPages.length === 0 ? (
                  <div className="px-2 py-1.5 text-[11px] text-muted-foreground/70">加载页面…</div>
                ) : (
                  buildSoftwareNavItems(swPages, canUseResources).map((item) => {
                    const active = isActiveSw && softwarePage === item.id
                    return (
                      <SidebarMenuSubItem key={item.id}>
                        <SidebarMenuButton
                          size="sm"
                          isActive={active}
                          onClick={() => {
                            if (active) return
                            runWithDraftGuard(`切换到 ${sw.name} · ${item.label}`, () =>
                              enterSoftware(sw.id, item.id)
                            )
                          }}
                        >
                          {renderPageIcon(item.icon)}
                          <span>{item.label}</span>
                        </SidebarMenuButton>
                      </SidebarMenuSubItem>
                    )
                  })
                )}
              </SidebarMenuSub>
            </CollapsibleContent>
          </SidebarMenuItem>

          <ContextMenuContent className="w-44">
            <ContextMenuGroup>
              <ContextMenuItem
                onSelect={() => runWithDraftGuard(`打开 ${sw.name}`, () => enterSoftware(sw.id))}
              >
                打开软件
              </ContextMenuItem>
              {canUseResources && (
                <ContextMenuItem
                  onSelect={() =>
                    runWithDraftGuard(`打开 ${sw.name} 资源管理器`, () =>
                      enterSoftware(sw.id, 'resources')
                    )
                  }
                >
                  资源管理器
                </ContextMenuItem>
              )}
              <ContextMenuItem onSelect={() => void toggleSoftwarePin(serverUrl, sw.id)}>
                {isPinned ? '取消固定' : '固定到顶部'}
              </ContextMenuItem>
              <ContextMenuItem
                onSelect={async () => {
                  if (await copyText(sw.id)) toast.success('已复制软件 ID')
                }}
              >
                复制软件 ID
              </ContextMenuItem>
            </ContextMenuGroup>
            {(canEditSettings || canManageSoftware) && (
              <>
                <ContextMenuSeparator />
                <ContextMenuGroup>
                  {canEditSettings && (
                    <ContextMenuItem
                      onSelect={async () => {
                        try {
                          const updated = await toggleSoftwareEnabled(
                            getCallOptions(),
                            sw,
                            !sw.enabled
                          )
                          updateAppSummary(updated)
                          toast.success(updated.enabled ? '已启用' : '已停用')
                        } catch (err) {
                          toast.error(err instanceof ApiError ? err.message : '操作失败')
                        }
                      }}
                    >
                      {sw.enabled ? '停用软件' : '启用软件'}
                    </ContextMenuItem>
                  )}
                  {canManageSoftware && (
                    <ContextMenuItem variant="destructive" onSelect={() => setDeleteTarget(sw)}>
                      删除软件
                    </ContextMenuItem>
                  )}
                </ContextMenuGroup>
              </>
            )}
          </ContextMenuContent>
        </ContextMenu>
      </Collapsible>
    )
  }

  return (
    <SidebarProvider
      open={!preferences.sidebarCollapsed}
      onOpenChange={(open) => void updatePreferences({ sidebarCollapsed: !open })}
      className="flex h-full min-h-0 flex-col overflow-hidden bg-sidebar"
    >
      {/* 44px 顶部标题栏，右上角仅保留系统最小化/最大化/关闭三键 */}
      <header
        className={cn(
          !isWebMode && 'app-drag',
          'flex h-11 w-full shrink-0 items-center gap-1.5 bg-sidebar px-3 select-none',
          showWinOverlayGap && 'pr-[148px]'
        )}
      >
        <div className={cn('app-no-drag flex min-w-0 items-center gap-1', isMac && 'pl-16')}>
          <img src={logoUrl} alt="TraaAuth" className="mr-1 size-[18px] shrink-0" />
          <SidebarTrigger />
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            disabled={!canGoBack}
            aria-label="后退"
            title="后退 (Alt+←)"
            onClick={() => runWithDraftGuard('后退', navigateBack)}
          >
            <ChevronLeft />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            disabled={!canGoForward}
            aria-label="前进"
            title="前进 (Alt+→)"
            onClick={() => runWithDraftGuard('前进', navigateForward)}
          >
            <ChevronRight />
          </Button>

          <Menubar className="ml-0.5 h-auto gap-0.5 border-none bg-transparent p-0 shadow-none">
            <MenubarMenu>
              <MenubarTrigger className="h-7 rounded-md px-2 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-accent-foreground">
                文件
              </MenubarTrigger>
              <MenubarContent>
                <MenubarGroup>
                  {canManageSoftware && (
                    <MenubarItem onSelect={() => setCreateOpen(true)}>新建软件</MenubarItem>
                  )}
                  <MenubarItem
                    onSelect={() => void refreshApps().catch((e) => toast.error(e.message))}
                  >
                    刷新软件列表
                  </MenubarItem>
                </MenubarGroup>
                <MenubarSeparator />
                <MenubarGroup>
                  <MenubarItem onSelect={() => openSettings('general')}>
                    设置
                    <MenubarShortcut>Ctrl+,</MenubarShortcut>
                  </MenubarItem>
                </MenubarGroup>
                <MenubarSeparator />
                <MenubarGroup>
                  <MenubarItem onSelect={onRequestDisconnect}>退出登录</MenubarItem>
                  {!isWebMode && (
                    <MenubarItem onSelect={() => void window.traaHost?.windowControl('close')}>
                      关闭窗口
                      <MenubarShortcut>Alt+F4</MenubarShortcut>
                    </MenubarItem>
                  )}
                </MenubarGroup>
              </MenubarContent>
            </MenubarMenu>

            <MenubarMenu>
              <MenubarTrigger className="h-7 rounded-md px-2 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-accent-foreground">
                编辑
              </MenubarTrigger>
              <MenubarContent>
                <MenubarGroup>
                  <MenubarItem onSelect={() => document.execCommand('undo')}>
                    撤销
                    <MenubarShortcut>Ctrl+Z</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem onSelect={() => document.execCommand('redo')}>
                    重做
                    <MenubarShortcut>Ctrl+Y</MenubarShortcut>
                  </MenubarItem>
                </MenubarGroup>
                <MenubarSeparator />
                <MenubarGroup>
                  <MenubarItem onSelect={() => document.execCommand('cut')}>
                    剪切
                    <MenubarShortcut>Ctrl+X</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem onSelect={() => document.execCommand('copy')}>
                    复制
                    <MenubarShortcut>Ctrl+C</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem onSelect={() => document.execCommand('paste')}>
                    粘贴
                    <MenubarShortcut>Ctrl+V</MenubarShortcut>
                  </MenubarItem>
                </MenubarGroup>
                <MenubarSeparator />
                <MenubarGroup>
                  <MenubarItem onSelect={() => document.execCommand('selectAll')}>
                    全选
                    <MenubarShortcut>Ctrl+A</MenubarShortcut>
                  </MenubarItem>
                </MenubarGroup>
              </MenubarContent>
            </MenubarMenu>

            <MenubarMenu>
              <MenubarTrigger className="h-7 rounded-md px-2 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-accent-foreground">
                视图
              </MenubarTrigger>
              <MenubarContent>
                <MenubarGroup>
                  <MenubarItem
                    onSelect={() =>
                      void updatePreferences({ sidebarCollapsed: !preferences.sidebarCollapsed })
                    }
                  >
                    {preferences.sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
                    <MenubarShortcut>Ctrl+B</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem onSelect={() => setCommandPaletteOpen(true)}>
                    命令面板
                    <MenubarShortcut>Ctrl+K</MenubarShortcut>
                  </MenubarItem>
                </MenubarGroup>
                <MenubarSeparator />
                <MenubarGroup>
                  <MenubarItem
                    disabled={!canGoBack}
                    onSelect={() => runWithDraftGuard('后退', navigateBack)}
                  >
                    后退
                    <MenubarShortcut>Alt+←</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem
                    disabled={!canGoForward}
                    onSelect={() => runWithDraftGuard('前进', navigateForward)}
                  >
                    前进
                    <MenubarShortcut>Alt+→</MenubarShortcut>
                  </MenubarItem>
                </MenubarGroup>
                <MenubarSeparator />
                <MenubarGroup>
                  <MenubarItem
                    onSelect={() => runWithDraftGuard('重新加载', () => window.location.reload())}
                  >
                    重新加载界面
                  </MenubarItem>
                </MenubarGroup>
              </MenubarContent>
            </MenubarMenu>

            <MenubarMenu>
              <MenubarTrigger className="h-7 rounded-md px-2 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-accent-foreground">
                帮助
              </MenubarTrigger>
              <MenubarContent>
                <MenubarGroup>
                  <MenubarItem onSelect={() => setCommandPaletteOpen(true)}>
                    搜索软件与页面
                    <MenubarShortcut>Ctrl+K</MenubarShortcut>
                  </MenubarItem>
                  {owner && (
                    <>
                      <MenubarItem onSelect={() => openSettings('logs')}>运行日志</MenubarItem>
                      <MenubarItem onSelect={() => openSettings('schema')}>数据库结构</MenubarItem>
                    </>
                  )}
                </MenubarGroup>
                <MenubarSeparator />
                <MenubarGroup>
                  <MenubarItem onSelect={() => openSettings('about')}>关于 TraaAuth</MenubarItem>
                </MenubarGroup>
              </MenubarContent>
            </MenubarMenu>
          </Menubar>
        </div>
      </header>

      {/* 官方 shadcn/ui Resizable + Sidebar 一体化工作台：支持完全隐藏（0px 无残留图标条）与鼠标拖拽调宽 */}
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
          <Sidebar collapsible="none" className="h-full w-full bg-sidebar">
            <SidebarContent className="overflow-hidden pt-1">
              <ScrollArea className="h-full min-h-0">
                {pinnedApps.length > 0 && (
                  <SidebarGroup>
                    <SidebarGroupLabel>置顶</SidebarGroupLabel>
                    <SidebarGroupContent>
                      <SidebarMenu>{pinnedApps.map(renderSoftwareTreeNode)}</SidebarMenu>
                    </SidebarGroupContent>
                  </SidebarGroup>
                )}

                <SidebarGroup>
                  <div className="flex items-center justify-between pr-1">
                    <SidebarGroupLabel>软件 ({apps.length})</SidebarGroupLabel>
                    <div className="flex items-center gap-0.5">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label="筛选软件"
                        onClick={() => {
                          setShowFilter((v) => !v)
                          if (showFilter) setFilterText('')
                        }}
                      >
                        <Search />
                      </Button>
                      {canManageSoftware && (
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label="新建软件"
                          onClick={() => setCreateOpen(true)}
                        >
                          <Plus />
                        </Button>
                      )}
                    </div>
                  </div>

                  {showFilter && (
                    <div className="px-2 pb-2">
                      <Input
                        autoFocus
                        value={filterText}
                        onChange={(e) => setFilterText(e.target.value)}
                        placeholder="筛选软件…"
                        className="h-7 text-xs"
                      />
                    </div>
                  )}

                  <SidebarGroupContent>
                    <SidebarMenu>
                      {unpinnedApps.map(renderSoftwareTreeNode)}
                      {filteredApps.length === 0 && (
                        <p className="px-2 py-2 text-xs text-muted-foreground">
                          {apps.length === 0 ? '暂无软件' : '无匹配软件'}
                        </p>
                      )}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>
              </ScrollArea>
            </SidebarContent>

            <SidebarFooter className="p-2">
              <SidebarMenu>
                <SidebarMenuItem>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <SidebarMenuButton tooltip={currentUser?.username || '账户'}>
                        <User />
                        <span className="truncate">{currentUser?.username || '账户'}</span>
                      </SidebarMenuButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent side="top" align="start" className="w-44">
                      <DropdownMenuGroup>
                        <DropdownMenuItem onSelect={() => openSettings('general')}>
                          <Settings />
                          设置
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuItem variant="destructive" onSelect={onRequestDisconnect}>
                          <LogOut />
                          退出登录
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarFooter>
          </Sidebar>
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
            <SidebarInset className="h-full min-h-0 overflow-hidden rounded-2xl border border-border/50 shadow-sm">
              <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                {/* 主画布顶部软件归属栏与通栏分割线 */}
                {showShellContextBar && activeSoftware && (
                  <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-5">
                    {renderSoftwareBreadcrumb()}

                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="刷新"
                      title="刷新"
                      onClick={() => {
                        setPageRefreshKey((k) => k + 1)
                        if (!activePageMeta && softwarePage !== 'diagnostics') {
                          void scanSoftwarePages(activeSoftware)
                        }
                      }}
                    >
                      <RefreshCw />
                    </Button>
                  </div>
                )}

                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  {renderSoftwareContent()}
                </div>
              </div>
            </SidebarInset>
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>

      <CreateSoftwareDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(sw) => enterSoftware(sw.id)}
      />

      <SettingsDialog onRequestDisconnect={onRequestDisconnect} />

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除软件</AlertDialogTitle>
            <AlertDialogDescription>
              删除「{deleteTarget?.name}」及其全部业务数据，此操作无法撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={async () => {
                if (!deleteTarget) return
                setDeleting(true)
                try {
                  await deleteSoftware(getCallOptions(), deleteTarget)
                  removeAppSummary(deleteTarget.id)
                  toast.success(`已删除「${deleteTarget.name}」`)
                  setDeleteTarget(null)
                } catch (err) {
                  toast.error(err instanceof ApiError ? err.message : '删除失败')
                } finally {
                  setDeleting(false)
                }
              }}
            >
              {deleting && <Spinner data-icon="inline-start" />}
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SidebarProvider>
  )
}
