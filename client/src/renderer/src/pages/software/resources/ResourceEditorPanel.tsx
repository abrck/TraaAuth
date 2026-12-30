import React, { useMemo } from 'react'
import { ChevronRight, Columns2, Download, File, FileCode2, Save, X } from 'lucide-react'
import { toast } from 'sonner'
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
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { copyText, formatBytes } from '@/lib/format'
import { isSoftwarePageFile, parseSoftwarePageMeta, toRelativeResourcePath } from '@/lib/sandbox'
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

  const breadcrumbSegments = useMemo(() => {
    if (!activeTab) return []
    const rel = activeTab.path.startsWith(rootPrefix)
      ? activeTab.path.slice(rootPrefix.length)
      : activeTab.path
    return rel.split('/').filter(Boolean)
  }, [activeTab, rootPrefix])

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const isActive = tab.path === activePath
            const dirty = !tab.binary && !tab.large && tab.draft !== tab.original
            const name = entryBaseName(tab.path)
            return (
              <div
                key={tab.path}
                role="tab"
                aria-selected={isActive}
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

      {activeTab && (
        <div className="flex h-7 shrink-0 items-center justify-between border-b border-border/40 bg-background px-3.5 text-[11px] text-muted-foreground/80">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title="点击复制相对路径"
            onClick={async () => {
              const rel = app ? toRelativeResourcePath(app.id, activeTab.path) : activeTab.path
              if (await copyText(rel)) toast.success('已复制路径')
            }}
            className="-ml-2 h-6 min-w-0 gap-1 px-2 font-mono text-[11px] font-normal text-muted-foreground hover:text-foreground"
          >
            {breadcrumbSegments.map((seg, i) => (
              <React.Fragment key={`${seg}-${i}`}>
                {i > 0 && <ChevronRight className="size-3 shrink-0 opacity-45" />}
                <span
                  className={
                    i === breadcrumbSegments.length - 1 ? 'text-foreground/90' : 'truncate'
                  }
                >
                  {seg}
                </span>
              </React.Fragment>
            ))}
          </Button>
          <span className="shrink-0 font-mono text-[10px] opacity-70">
            {activeTab.binary
              ? formatBytes(activeTab.size)
              : isPreviewablePage
                ? '页面源码 · 保存热刷新'
                : 'UTF-8 · Ctrl+S 保存'}
          </span>
        </div>
      )}

      {!activeTab ? (
        <Empty className="flex-1 border-none">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FileCode2 />
            </EmptyMedia>
            <EmptyTitle>选择左侧文件开始编辑</EmptyTitle>
            <EmptyDescription>
              编辑 <code className="font-mono">config.lua</code>、
              <code className="font-mono">backend/</code> 或{' '}
              <code className="font-mono">ui/pages/</code> 源码，保存即动态生效
            </EmptyDescription>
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
            <EmptyDescription>
              {activeTab.large
                ? '文件超过在线文本编辑体积阈值'
                : `二进制资源（${formatBytes(activeTab.size)}）`}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" variant="outline" onClick={() => void onDownloadActive()}>
              <Download data-icon="inline-start" />
              下载到本地
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div
            className={cn(
              'h-full min-w-0',
              isPreviewablePage && splitPreview ? 'w-1/2' : 'flex-1'
            )}
          >
            <CodeEditor
              path={activeTab.path}
              value={activeTab.draft}
              dark={dark}
              targetLine={activeTab.targetLine}
              onChange={(next) => onChangeDraft(activeTab.path, next)}
              onSave={() => void onSave()}
            />
          </div>

          {isPreviewablePage && splitPreview && app && (
            <div className="flex min-h-0 w-1/2 flex-col border-l border-border/60 bg-background">
              <div className="min-h-0 flex-1">
                <SoftwarePageView
                  app={app}
                  pageMeta={parseSoftwarePageMeta(app.id, activeTab.path, activeTab.draft)}
                  overrideFiles={debouncedDrafts}
                  compact
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
