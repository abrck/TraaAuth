import React, { useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ChevronsDownUp,
  File,
  FileCode2,
  FilePlus2,
  Folder,
  FolderPlus,
  Plus,
  RefreshCw,
  Search,
  Upload
} from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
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
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { SoftwareSummary } from '@shared/types'
import { ResourceTreeNode } from './ResourceTreeNode'
import {
  InlineNameInput,
  buildTree,
  flattenVisibleTree,
  parentDirOf,
  type OpenTab
} from './treeUtils'

interface ResourceTreePanelProps {
  rootPrefix: string
  app?: SoftwareSummary
  entries: string[]
  treeLoading: boolean
  projectError: string | null
  expanded: Set<string>
  setExpanded: React.Dispatch<React.SetStateAction<Set<string>>>
  selectedPath: string | null
  setSelectedPath: (path: string | null) => void
  activePath: string | null
  tabs: OpenTab[]
  inlineCreate: { parent: string; folder: boolean; pageTemplate?: boolean } | null
  setInlineCreate: (val: { parent: string; folder: boolean; pageTemplate?: boolean } | null) => void
  inlineRenamePath: string | null
  setInlineRenamePath: (path: string | null) => void
  onStartInlineCreate: (folder: boolean, parent?: string, pageTemplate?: boolean) => void
  onCommitInlineCreate: (name: string) => Promise<void>
  onCommitInlineRename: (oldPath: string, nextName: string) => Promise<void>
  onOpenFile: (path: string) => Promise<void>
  onUpload: (targetDir?: string) => Promise<void>
  onDropOnDir: (e: React.DragEvent, targetDir: string, draggingNodePath: string | null) => Promise<void>
  onRequestDelete: (path: string) => void
  onReloadTree: () => Promise<void>
}

export function ResourceTreePanel({
  rootPrefix,
  app,
  entries,
  treeLoading,
  projectError,
  expanded,
  setExpanded,
  selectedPath,
  setSelectedPath,
  activePath,
  tabs,
  inlineCreate,
  setInlineCreate,
  inlineRenamePath,
  setInlineRenamePath,
  onStartInlineCreate,
  onCommitInlineCreate,
  onCommitInlineRename,
  onOpenFile,
  onUpload,
  onDropOnDir,
  onRequestDelete,
  onReloadTree
}: ResourceTreePanelProps) {
  const [showFilter, setShowFilter] = useState(false)
  const [filter, setFilter] = useState('')
  const [dragTargetDir, setDragTargetDir] = useState<string | null>(null)
  const [draggingNodePath, setDraggingNodePath] = useState<string | null>(null)
  const filterInputRef = useRef<HTMLInputElement>(null)

  const filtering = Boolean(filter.trim())
  const tree = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const visibleEntries = q ? entries.filter((e) => e.toLowerCase().includes(q)) : entries
    return buildTree(visibleEntries, rootPrefix)
  }, [entries, filter, rootPrefix])

  const flatVisible = useMemo(
    () => flattenVisibleTree(tree, expanded, filtering),
    [tree, expanded, filtering]
  )

  const toggleDir = (dirPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(dirPath)) next.delete(dirPath)
      else next.add(dirPath)
      return next
    })
  }

  const handleTreeKeyDown = (e: React.KeyboardEvent) => {
    if (inlineCreate || inlineRenamePath) return
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      setShowFilter(true)
      window.setTimeout(() => filterInputRef.current?.focus(), 0)
      return
    }
    if (flatVisible.length === 0) return

    const idx = selectedPath ? flatVisible.findIndex((n) => n.path === selectedPath) : -1
    const current = idx >= 0 ? flatVisible[idx] : null

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      const next = flatVisible[Math.min(flatVisible.length - 1, idx + 1)]
      if (next) setSelectedPath(next.path)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const prev = flatVisible[Math.max(0, idx <= 0 ? 0 : idx - 1)]
      if (prev) setSelectedPath(prev.path)
    } else if (e.key === 'ArrowRight' && current?.isDir) {
      e.preventDefault()
      if (!expanded.has(current.path)) {
        setExpanded((prev) => new Set([...prev, current.path]))
      } else if (current.children.length > 0) {
        setSelectedPath(current.children[0].path)
      }
    } else if (e.key === 'ArrowLeft' && current) {
      e.preventDefault()
      if (current.isDir && expanded.has(current.path)) {
        toggleDir(current.path)
      } else {
        const parent = parentDirOf(current.path)
        if (parent !== rootPrefix) setSelectedPath(parent)
      }
    } else if (e.key === 'Enter' && current) {
      e.preventDefault()
      if (current.isDir) toggleDir(current.path)
      else void onOpenFile(current.path)
    } else if (e.key === 'F2' && current) {
      e.preventDefault()
      setInlineRenamePath(current.path)
    } else if (e.key === 'Delete' && current) {
      e.preventDefault()
      onRequestDelete(current.path)
    }
  }

  const handleDrop = (e: React.DragEvent, targetDir: string) => {
    setDragTargetDir(null)
    const dragSrc = draggingNodePath
    setDraggingNodePath(null)
    void onDropOnDir(e, targetDir, dragSrc)
  }

  const renderInlineCreateRow = (depth: number) => {
    if (!inlineCreate) return null
    return (
      <div
        className="flex h-7 items-center gap-1.5 pr-2"
        style={{ paddingLeft: `${depth * 14 + 8}px` }}
      >
        {inlineCreate.folder ? (
          <Folder className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <File className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <InlineNameInput
          initialValue=""
          placeholder={
            inlineCreate.pageTemplate
              ? '页面名（如 stats）…'
              : inlineCreate.folder
                ? '目录名…'
                : '文件名（如 stats.tsx）…'
          }
          onCommit={(name) => void onCommitInlineCreate(name)}
          onCancel={() => setInlineCreate(null)}
        />
      </div>
    )
  }

  return (
    <div
      className={cn(
        'flex h-full min-h-0 flex-col bg-background transition-colors',
        dragTargetDir === rootPrefix && 'bg-accent/45'
      )}
      onDragOver={(e) => {
        e.preventDefault()
        setDragTargetDir(rootPrefix)
      }}
      onDragLeave={() => {
        if (dragTargetDir === rootPrefix) setDragTargetDir(null)
      }}
      onDrop={(e) => handleDrop(e, rootPrefix)}
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-1 border-b border-border/60 px-2.5">
        <span className="truncate text-xs font-medium text-muted-foreground">文件</span>

        <div className="flex shrink-0 items-center gap-0.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon-xs" variant="ghost" aria-label="新建或上传" title="新建或上传">
                <Plus />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => onStartInlineCreate(false, undefined, true)}>
                  <FileCode2 />
                  新建业务页面
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onStartInlineCreate(false)}>
                  <FilePlus2 />
                  新建文件
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onStartInlineCreate(true)}>
                  <FolderPlus />
                  新建目录
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => void onUpload()}>
                  <Upload />
                  上传文件
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-xs"
                variant={showFilter ? 'secondary' : 'ghost'}
                aria-label="文件搜索"
                onClick={() => {
                  setShowFilter((v) => {
                    if (v) setFilter('')
                    return !v
                  })
                }}
              >
                <Search />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">文件搜索</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="全部折叠"
                onClick={() => setExpanded(new Set())}
              >
                <ChevronsDownUp />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">全部折叠</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {showFilter && (
        <div className="border-b border-border/60 px-2 py-1.5">
          <InputGroup className="h-7">
            <InputGroupAddon align="inline-start">
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              ref={filterInputRef}
              autoFocus
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setFilter('')
                  setShowFilter(false)
                }
              }}
              placeholder="搜索文件…"
              className="text-xs"
            />
          </InputGroup>
        </div>
      )}

      {projectError && (
        <div className="border-b border-border/50 p-2">
          <Alert variant="destructive" className="px-2.5 py-2">
            <AlertCircle />
            <AlertDescription className="text-[11px] leading-snug">{projectError}</AlertDescription>
          </Alert>
        </div>
      )}

      <ContextMenu>
        <ContextMenuTrigger asChild>
          <ScrollArea
            className="min-h-0 flex-1 outline-none"
            tabIndex={0}
            onKeyDown={handleTreeKeyDown}
            onClick={() => setSelectedPath(null)}
          >
            <div role="tree" className="py-1">
              {inlineCreate?.parent === rootPrefix && renderInlineCreateRow(0)}
              {treeLoading && entries.length === 0 ? (
                <div className="flex justify-center py-8">
                  <Spinner className="size-4 text-muted-foreground" />
                </div>
              ) : tree.length === 0 && !inlineCreate ? (
                <div className="py-10 text-center text-xs text-muted-foreground">
                  {dragTargetDir ? '松开上传文件' : '目录为空'}
                </div>
              ) : (
                tree.map((node) => (
                  <ResourceTreeNode
                    key={node.path}
                    node={node}
                    depth={0}
                    app={app}
                    expanded={expanded}
                    filtering={filtering}
                    selectedPath={selectedPath}
                    activePath={activePath}
                    inlineRenamePath={inlineRenamePath}
                    dragTargetDir={dragTargetDir}
                    tabs={tabs}
                    inlineCreate={inlineCreate}
                    renderInlineCreateRow={renderInlineCreateRow}
                    onSelect={setSelectedPath}
                    onToggleDir={toggleDir}
                    onOpenFile={onOpenFile}
                    onStartInlineCreate={onStartInlineCreate}
                    onStartRename={setInlineRenamePath}
                    onCommitRename={onCommitInlineRename}
                    onCancelRename={() => setInlineRenamePath(null)}
                    onUpload={(dir) => onUpload(dir)}
                    onRequestDelete={onRequestDelete}
                    onDragStartNode={setDraggingNodePath}
                    onDragEndNode={() => {
                      setDraggingNodePath(null)
                      setDragTargetDir(null)
                    }}
                    onDragOverDir={setDragTargetDir}
                    onDragLeaveDir={(path) => {
                      if (dragTargetDir === path) setDragTargetDir(null)
                    }}
                    onDropDir={handleDrop}
                  />
                ))
              )}
            </div>
          </ScrollArea>
        </ContextMenuTrigger>

        <ContextMenuContent className="w-44">
          <ContextMenuGroup>
            <ContextMenuItem onSelect={() => onStartInlineCreate(false, rootPrefix)}>
              <FilePlus2 />
              新建文件
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => onStartInlineCreate(true, rootPrefix)}>
              <FolderPlus />
              新建目录
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => void onUpload(rootPrefix)}>
              <Upload />
              上传文件
            </ContextMenuItem>
          </ContextMenuGroup>
          <ContextMenuSeparator />
          <ContextMenuGroup>
            <ContextMenuItem onSelect={() => void onReloadTree()}>
              <RefreshCw />
              刷新
            </ContextMenuItem>
          </ContextMenuGroup>
        </ContextMenuContent>
      </ContextMenu>
    </div>
  )
}
