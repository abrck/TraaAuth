import React, { Suspense, lazy } from 'react'
import { Box, FolderCode, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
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

export function WorkspaceContent({
  appsCount,
  activeSoftware,
  softwarePage,
  activePagesLoaded,
  activePageMeta,
  pageRefreshKey,
  canManageSoftware,
  canUseResources,
  breadcrumb,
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
  breadcrumb: React.ReactNode
  onCreateSoftware: () => void
  onOpenResources: () => void
}) {
  const fallbackView = (
    <div className="flex h-full items-center justify-center">
      <Spinner className="size-5 text-muted-foreground" />
    </div>
  )

  if (!activeSoftware) {
    return (
      <Empty className="h-full border-none">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Box />
          </EmptyMedia>
          <EmptyTitle>{appsCount === 0 ? '还没有软件' : '请从左侧选择一款软件'}</EmptyTitle>
          <EmptyDescription>
            {appsCount === 0
              ? canManageSoftware
                ? '创建第一款软件后即可管理卡密、会话与项目源码'
                : '当前账号暂无可访问软件，请联系超级管理员分配权限'
              : '展开左侧软件节点查看页面与资源'}
          </EmptyDescription>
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
          <EmptyDescription>请联系超级管理员为当前账号开启资源管理权限</EmptyDescription>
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
          breadcrumb={breadcrumb}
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
        <EmptyDescription>
          在 <code className="font-mono">ui/pages/</code> 目录下新建{' '}
          <code className="font-mono">.tsx</code> 文件后将自动挂载到此软件侧栏
        </EmptyDescription>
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
