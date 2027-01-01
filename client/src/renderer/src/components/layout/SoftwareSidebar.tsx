import { useMemo, useState } from 'react'
import {
  Activity,
  ChevronRight,
  Folder,
  FolderOpen,
  LogOut,
  Pin,
  Plus,
  Search,
  Settings,
  Shield,
  User
} from 'lucide-react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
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
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem
} from '@/components/ui/sidebar'
import { renderPageIcon } from '@/components/layout/PageIcon'
import { cn } from '@/lib/utils'
import { ApiError, toggleSoftwareEnabled } from '@/lib/api'
import { copyText } from '@/lib/format'
import { buildSoftwareNavItems } from '@/lib/sandbox'
import { canSeeSoftwarePage, isOwnerUser, useAppStore } from '@/store/useAppStore'
import { isSystemPage } from '@/store/types'
import type { SoftwareSummary } from '@shared/types'

export function SoftwareSidebar({
  sortedApps,
  pinnedIds,
  canManageSoftware,
  canEditSettings,
  canUseResources,
  onCreateSoftware,
  onDeleteSoftware,
  onRequestDisconnect
}: {
  sortedApps: SoftwareSummary[]
  pinnedIds: string[]
  canManageSoftware: boolean
  canEditSettings: boolean
  canUseResources: boolean
  onCreateSoftware: () => void
  onDeleteSoftware: (sw: SoftwareSummary) => void
  onRequestDisconnect: () => void
}) {
  const {
    serverUrl,
    currentUser,
    apps,
    activeSoftwareId,
    expandedSoftwareIds,
    softwarePage,
    softwarePagesBySoftware,
    softwarePagesLoaded,
    getCallOptions,
    updateAppSummary,
    enterSoftware,
    setSoftwarePage,
    toggleSoftwareExpanded,
    toggleSoftwarePin,
    openSettings,
    openSoftwareSettings,
    runWithDraftGuard
  } = useAppStore(
    useShallow((s) => ({
      serverUrl: s.serverUrl,
      currentUser: s.currentUser,
      apps: s.apps,
      activeSoftwareId: s.activeSoftwareId,
      expandedSoftwareIds: s.expandedSoftwareIds,
      softwarePage: s.softwarePage,
      softwarePagesBySoftware: s.softwarePagesBySoftware,
      softwarePagesLoaded: s.softwarePagesLoaded,
      getCallOptions: s.getCallOptions,
      updateAppSummary: s.updateAppSummary,
      enterSoftware: s.enterSoftware,
      setSoftwarePage: s.setSoftwarePage,
      toggleSoftwareExpanded: s.toggleSoftwareExpanded,
      toggleSoftwarePin: s.toggleSoftwarePin,
      openSettings: s.openSettings,
      openSoftwareSettings: s.openSoftwareSettings,
      runWithDraftGuard: s.runWithDraftGuard
    }))
  )

  const owner = isOwnerUser(currentUser)
  const inSystemView = isSystemPage(softwarePage)

  const [showFilter, setShowFilter] = useState(false)
  const [filterText, setFilterText] = useState('')

  const filteredApps = useMemo(() => {
    const q = filterText.trim().toLowerCase()
    if (!q) return sortedApps
    return sortedApps.filter(
      (a) => a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q)
    )
  }, [sortedApps, filterText])

  const pinnedApps = filteredApps.filter((a) => pinnedIds.includes(a.id))
  const unpinnedApps = filteredApps.filter((a) => !pinnedIds.includes(a.id))

  const renderSoftwareTreeNode = (sw: SoftwareSummary) => {
    const isExpanded = expandedSoftwareIds.includes(sw.id)
    const isActiveSw = !inSystemView && activeSoftwareId === sw.id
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
                      {isExpanded ? <FolderOpen className="size-4" /> : <Folder className="size-4" />}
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
              {canEditSettings && (
                <ContextMenuItem onSelect={() => openSoftwareSettings(sw.id)}>
                  软件设置
                </ContextMenuItem>
              )}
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
                    <ContextMenuItem variant="destructive" onSelect={() => onDeleteSoftware(sw)}>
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
                    onClick={onCreateSoftware}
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

          {owner && (
            <SidebarGroup>
              <SidebarGroupLabel>系统</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={softwarePage === 'system:members'}
                      onClick={() => {
                        if (softwarePage === 'system:members') return
                        runWithDraftGuard('切换到成员与权限', () =>
                          setSoftwarePage('system:members')
                        )
                      }}
                    >
                      <Shield />
                      <span>成员与权限</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={softwarePage === 'system:logs'}
                      onClick={() => {
                        if (softwarePage === 'system:logs') return
                        runWithDraftGuard('切换到运行日志', () => setSoftwarePage('system:logs'))
                      }}
                    >
                      <Activity />
                      <span>运行日志</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          )}
        </ScrollArea>
      </SidebarContent>

      <SidebarFooter className="p-2">
        <div className="flex items-center gap-1">
          <SidebarMenu className="min-w-0 flex-1">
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
                    <DropdownMenuItem onSelect={() => openSettings('account')}>
                      <User />
                      我的账户
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => openSettings('general')}>
                      <Settings />
                      偏好设置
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
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="设置"
            title="设置 (Ctrl+,)"
            onClick={() => openSettings('general')}
          >
            <Settings className="size-4 text-muted-foreground" />
          </Button>
        </div>
      </SidebarFooter>
    </Sidebar>
  )
}
