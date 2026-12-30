import React from 'react'
import { RefreshCw } from 'lucide-react'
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
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { cn } from '@/lib/utils'
import { toRelativeResourcePath } from '@/lib/sandbox'
import { selectEffectiveDark, useAppStore } from '@/store/useAppStore'
import type { SoftwareSummary } from '@shared/types'
import { ResourceEditorPanel } from './ResourceEditorPanel'
import { ResourceTreePanel } from './ResourceTreePanel'
import { useResourceWorkspace } from './useResourceWorkspace'

export function ResourceWorkspacePage({
  appId,
  app,
  breadcrumb
}: {
  appId: string
  app?: SoftwareSummary
  breadcrumb?: React.ReactNode
}) {
  const dark = useAppStore(selectEffectiveDark)
  const ws = useResourceWorkspace(appId)

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-5">
        <div className="flex min-w-0 items-center gap-1.5">
          {breadcrumb ?? (
            <span className="truncate text-sm font-medium text-foreground">
              {app ? app.name : '资源管理器'}
            </span>
          )}
        </div>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="刷新"
          title="刷新"
          disabled={ws.treeLoading}
          onClick={() => void ws.loadTree()}
        >
          <RefreshCw className={cn(ws.treeLoading && 'animate-spin')} />
        </Button>
      </div>

      <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
        <ResizablePanel defaultSize="24%" minSize="16%" maxSize="42%">
          <ResourceTreePanel
            rootPrefix={ws.rootPrefix}
            app={app}
            entries={ws.entries}
            treeLoading={ws.treeLoading}
            projectError={ws.projectError}
            expanded={ws.expanded}
            setExpanded={ws.setExpanded}
            selectedPath={ws.selectedPath}
            setSelectedPath={ws.setSelectedPath}
            activePath={ws.activePath}
            tabs={ws.tabs}
            inlineCreate={ws.inlineCreate}
            setInlineCreate={ws.setInlineCreate}
            inlineRenamePath={ws.inlineRenamePath}
            setInlineRenamePath={ws.setInlineRenamePath}
            onStartInlineCreate={ws.startInlineCreate}
            onCommitInlineCreate={ws.commitInlineCreate}
            onCommitInlineRename={ws.commitInlineRename}
            onOpenFile={(p) => ws.openFile(p)}
            onUpload={ws.handleUpload}
            onDropOnDir={ws.handleDropOnDir}
            onRequestDelete={ws.setDeleteTarget}
            onReloadTree={ws.loadTree}
          />
        </ResizablePanel>

        <ResizableHandle />

        <ResizablePanel defaultSize="76%" minSize="40%">
          <ResourceEditorPanel
            rootPrefix={ws.rootPrefix}
            app={app}
            dark={dark}
            tabs={ws.tabs}
            activePath={ws.activePath}
            saving={ws.saving}
            splitPreview={ws.splitPreview}
            debouncedDrafts={ws.debouncedDrafts}
            onSelectTab={ws.setActivePath}
            onCloseTab={ws.closeTab}
            onChangeDraft={ws.changeDraft}
            onSave={ws.handleSave}
            onToggleSplitPreview={() => ws.setSplitPreview((v) => !v)}
            onDownloadActive={ws.handleDownloadActive}
          />
        </ResizablePanel>
      </ResizablePanelGroup>

      <AlertDialog
        open={Boolean(ws.deleteTarget)}
        onOpenChange={(o) => !o && ws.setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除资源</AlertDialogTitle>
            <AlertDialogDescription>
              确认删除{' '}
              <span className="font-mono">
                {ws.deleteTarget ? toRelativeResourcePath(appId, ws.deleteTarget) : ''}
              </span>
              ？受保护的入口文件无法删除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void ws.confirmDelete()}>
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
