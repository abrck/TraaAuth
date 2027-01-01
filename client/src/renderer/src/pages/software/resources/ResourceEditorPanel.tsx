import { useMemo } from 'react'
import { Columns2, Download, File, FileCode2, Save, X } from 'lucide-react'
import { CodeEditor } from '@/components/editor/CodeEditor'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle
} from '@/components/ui/empty'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { formatBytes } from '@/lib/format'
import { isSoftwarePageFile, parseSoftwarePageMeta } from '@/lib/sandbox'
import { SoftwarePageView } from '@/pages/software/SoftwarePageView'
import type { SoftwareSummary } from '@shared/types'
import { entryBaseName, renderFileIcon, type OpenTab } from './treeUtils'

interface ResourceEditorPanelProps {
  rootPrefix: string
  app?: SoftwareSummary
  dark: boolean
  tabs: OpenTab[]
  activePath: string | null
  saving: boolean
  splitPreview: boolean
  debouncedDrafts: Record<string, string>
  onSelectTab: (path: string) => void
  onCloseTab: (path: string) => void
  onChangeDraft: (path: string, next: string) => void
  onSave: () => Promise<void>
  onToggleSplitPreview: () => void
  onDownloadActive: () => Promise<void>
}

export function ResourceEditorPanel({
  rootPrefix,
  app,
  dark,
  tabs,
  activePath,
  saving,
  splitPreview,
  debouncedDrafts,
  onSelectTab,
  onCloseTab,
  onChangeDraft,
  onSave,
  onToggleSplitPreview,
  onDownloadActive
}: ResourceEditorPanelProps) {
  const activeTab = useMemo(() => tabs.find((t) => t.path === activePath) || null, [tabs, activePath])

  const isPreviewablePage = Boolean(
    app &&
      activeTab &&
      !activeTab.binary &&
      !activeTab.large &&
      isSoftwarePageFile(app.id, activeTab.path)
  )

  const activeDirty = Boolean(
    activeTab && !activeTab.binary && !activeTab.large && activeTab.draft !== activeTab.original
  )

  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const tab of tabs) {
      const name = entryBaseName(tab.path)
      counts.set(name, (counts.get(name) || 0) + 1)
    }
    return new Set(Array.from(counts.entries()).filter(([, c]) => c > 1).map(([n]) => n))
  }, [tabs])

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const isActive = tab.path === activePath
            const dirty = !tab.binary && !tab.large && tab.draft !== tab.original
            const name = entryBaseName(tab.path)
            const rel = tab.path.startsWith(rootPrefix)
              ? tab.path.slice(rootPrefix.length)
              : tab.path
            const parentHint = duplicateNames.has(name)
              ? rel.split('/').slice(-2, -1)[0] || ''
              : ''
            return (
              <div
                key={tab.path}
                role="tab"
                aria-selected={isActive}
                title={rel}
                onClick={() => onSelectTab(tab.path)}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault()
                    onCloseTab(tab.path)
                  }
                }}
                className={cn(
                  'group flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs select-none transition-colors',
                  isActive
                    ? 'bg-accent font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-accent/45 hover:text-foreground'
                )}
              >
                {renderFileIcon(name)}
                <span className="max-w-[160px] truncate">{name}</span>
                {parentHint && (
                  <span className="max-w-[90px] truncate text-[11px] font-normal text-muted-foreground/75">
                    {parentHint}
                  </span>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`关闭 ${name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onCloseTab(tab.path)
                  }}
                  className="ml-0.5 size-4 text-muted-foreground hover:text-foreground"
                >
                  {dirty ? (
                    <>
                      <span className="size-1.5 rounded-full bg-primary group-hover:hidden" />
                      <X className="hidden group-hover:block" />
                    </>
                  ) : (
                    <X
                      className={cn(
                        'transition-opacity',
                        isActive
                          ? 'opacity-65 group-hover:opacity-100'
                          : 'opacity-0 group-hover:opacity-100'
                      )}
                    />
                  )}
                </Button>
              </div>
            )
          })}
        </div>

        {activeTab && (
          <div className="flex shrink-0 items-center gap-1">
            {!activeTab.binary && !activeTab.large ? (
              <>
                {isPreviewablePage && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        size="xs"
                        variant={splitPreview ? 'secondary' : 'ghost'}
                        onClick={onToggleSplitPreview}
                      >
                        <Columns2 data-icon="inline-start" />
                        预览
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">切换侧边实时预览</TooltipContent>
                  </Tooltip>
                )}
                <Button
                  size="xs"
                  variant={activeDirty ? 'default' : 'ghost'}
                  disabled={saving || !activeDirty}
                  onClick={() => void onSave()}
                >
                  {saving ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <Save data-icon="inline-start" />
                  )}
                  保存
                </Button>
              </>
            ) : (
              <Button size="xs" variant="ghost" onClick={() => void onDownloadActive()}>
                <Download data-icon="inline-start" />
                下载
              </Button>
            )}
          </div>
        )}
      </div>

      {!activeTab ? (
        <Empty className="flex-1 border-none">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FileCode2 />
            </EmptyMedia>
            <EmptyTitle>选择左侧文件开始编辑</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : activeTab.loading ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner className="size-5 text-muted-foreground" />
        </div>
      ) : activeTab.binary && activeTab.mime && activeTab.base64 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 overflow-auto p-6">
          <img
            src={`data:${activeTab.mime};base64,${activeTab.base64}`}
            alt={entryBaseName(activeTab.path)}
            className="max-h-[420px] max-w-full rounded-lg border object-contain"
          />
          <div className="text-center font-mono text-xs text-muted-foreground">
            {activeTab.path} · {formatBytes(activeTab.size)}
          </div>
        </div>
      ) : activeTab.binary || activeTab.large ? (
        <Empty className="flex-1 border-none">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <File />
            </EmptyMedia>
            <EmptyTitle className="font-mono text-sm">{activeTab.path}</EmptyTitle>
            <EmptyDescription>{formatBytes(activeTab.size)}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" variant="outline" onClick={() => void onDownloadActive()}>
              <Download data-icon="inline-start" />
              下载到本地
            </Button>
          </EmptyContent>
        </Empty>
      ) : isPreviewablePage && splitPreview && app ? (
        <ResizablePanelGroup
          orientation="horizontal"
          className="min-h-0 flex-1 overflow-hidden"
        >
          <ResizablePanel defaultSize="50%" minSize="25%" className="min-h-0 min-w-0">
            <CodeEditor
              path={activeTab.path}
              value={activeTab.draft}
              dark={dark}
              targetLine={activeTab.targetLine}
              onChange={(next) => onChangeDraft(activeTab.path, next)}
              onSave={() => void onSave()}
            />
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize="50%" minSize="25%" className="min-h-0 min-w-0 bg-background">
            <SoftwarePageView
              app={app}
              pageMeta={parseSoftwarePageMeta(app.id, activeTab.path, activeTab.draft)}
              overrideFiles={debouncedDrafts}
              compact
            />
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="h-full min-w-0 flex-1">
            <CodeEditor
              path={activeTab.path}
              value={activeTab.draft}
              dark={dark}
              targetLine={activeTab.targetLine}
              onChange={(next) => onChangeDraft(activeTab.path, next)}
              onSave={() => void onSave()}
            />
          </div>
        </div>
      )}
    </div>
  )
}
