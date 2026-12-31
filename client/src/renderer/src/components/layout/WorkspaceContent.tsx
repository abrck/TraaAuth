import { Suspense, lazy } from 'react'
import { Box, FolderCode, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle
} from '@/components/ui/empty'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Spinner } from '@/components/ui/spinner'
import type { SoftwarePageId } from '@/store/useAppStore'
import type { SoftwarePageMeta, SoftwareSummary } from '@shared/types'

const ResourceWorkspacePage = lazy(() =>
  import('@/pages/software/resources').then((m) => ({
    default: m.ResourceWorkspacePage
  }))
)
const DiagnosticsPage = lazy(() =>
  import('@/pages/software/DiagnosticsPage').then((m) => ({
    default: m.DiagnosticsPage
  }))
)
const SoftwarePageView = lazy(() =>
  import('@/pages/software/SoftwarePageView').then((m) => ({
    default: m.SoftwarePageView
  }))
)
const MembersTab = lazy(() =>
  import('@/components/dialogs/settings/MembersTab').then((m) => ({
    default: m.MembersTab
  }))
)
const LogsTab = lazy(() =>
  import('@/components/dialogs/settings/LogsTab').then((m) => ({
    default: m.LogsTab
  }))
)

export function WorkspaceContent({
  appsCount,
  activeSoftware,
  softwarePage,
  activePagesLoaded,
  activePageMeta,
  pageRefreshKey,
  canManageSoftware,
  canUseResources,
  isOwner,
  onCreateSoftware,
  onOpenResources
}: {
  appsCount: number
  activeSoftware: SoftwareSummary | null
  softwarePage: SoftwarePageId
  activePagesLoaded: boolean
  activePageMeta: SoftwarePageMeta | null
  pageRefreshKey: number
  canManageSoftware: boolean
  canUseResources: boolean
  isOwner: boolean
  onCreateSoftware: () => void
  onOpenResources: () => void
}) {
  const fallbackView = (
    <div className="flex h-full items-center justify-center">
      <Spinner className="size-5 text-muted-foreground" />
    </div>
  )

  if (softwarePage === 'system:members' && isOwner) {
    return (
      <ScrollArea className="min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]>div]:!block">
        <div className="px-6 py-5">
          <Suspense fallback={fallbackView}>
            <MembersTab refreshKey={pageRefreshKey} />
          </Suspense>
        </div>
      </ScrollArea>
    )
  }

  if (softwarePage === 'system:logs' && isOwner) {
    return (
      <div className="flex min-h-0 flex-1 flex-col px-6 py-5">
        <Suspense fallback={fallbackView}>
          <LogsTab refreshKey={pageRefreshKey} />
        </Suspense>
      </div>
    )
  }

  if (!activeSoftware) {
    return (
      <Empty className="h-full border-none">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Box />
          </EmptyMedia>
          <EmptyTitle>{appsCount === 0 ? '还没有软件' : '请从左侧选择一款软件'}</EmptyTitle>
        </EmptyHeader>
        {appsCount === 0 && canManageSoftware && (
          <EmptyContent>
            <Button size="sm" onClick={onCreateSoftware}>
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
    (softwarePage === 'resources' || softwarePage === 'diagnostics')
  ) {
    return (
      <Empty className="h-full border-none">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FolderCode />
          </EmptyMedia>
          <EmptyTitle>当前账号没有资源管理权限</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }

  if (softwarePage === 'resources') {
    return (
      <Suspense fallback={fallbackView}>
        <ResourceWorkspacePage
          appId={activeSoftware.id}
          app={activeSoftware}
          refreshKey={pageRefreshKey}
        />
      </Suspense>
    )
  }

  if (softwarePage === 'diagnostics') {
    return (
      <ScrollArea className="min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]>div]:!block">
        <div className="px-6 py-5">
          <Suspense fallback={fallbackView}>
            <DiagnosticsPage app={activeSoftware} refreshKey={pageRefreshKey} />
          </Suspense>
        </div>
      </ScrollArea>
    )
  }

  if (!activePagesLoaded) return fallbackView

  if (activePageMeta) {
    return (
      <Suspense fallback={fallbackView}>
        <SoftwarePageView
          app={activeSoftware}
          pageMeta={activePageMeta}
          refreshKey={pageRefreshKey}
        />
      </Suspense>
    )
  }

  return (
    <Empty className="h-full border-none">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FolderCode />
        </EmptyMedia>
        <EmptyTitle>此软件项目尚未包含界面页面</EmptyTitle>
      </EmptyHeader>
      {canUseResources && (
        <EmptyContent>
          <Button size="sm" variant="outline" onClick={onOpenResources}>
            <FolderCode data-icon="inline-start" />
            打开资源管理器
          </Button>
        </EmptyContent>
      )}
    </Empty>
  )
}
