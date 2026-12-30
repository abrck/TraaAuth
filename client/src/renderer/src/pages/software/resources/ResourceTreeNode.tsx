import React from 'react'
import {
  ChevronDown,
  ChevronRight,
  Copy,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  Trash2,
  Upload
} from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { cn } from '@/lib/utils'
import { copyText } from '@/lib/format'
import { toRelativeResourcePath } from '@/lib/sandbox'
import type { SoftwareSummary } from '@shared/types'
import { InlineNameInput, renderFileIcon, type OpenTab, type TreeNode } from './treeUtils'

export function ResourceTreeNode({
  node,
  depth,
  app,
  expanded,
  filtering,
  selectedPath,
  activePath,
  inlineRenamePath,
  dragTargetDir,
  tabs,
  inlineCreate,
  renderInlineCreateRow,
  onSelect,
  onToggleDir,
  onOpenFile,
  onStartInlineCreate,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onUpload,
  onRequestDelete,
  onDragStartNode,
  onDragEndNode,
  onDragOverDir,
  onDragLeaveDir,
  onDropDir
}: {
  node: TreeNode
  depth: number
  app?: SoftwareSummary
  expanded: Set<string>
  filtering: boolean
  selectedPath: string | null
  activePath: string | null
  inlineRenamePath: string | null
  dragTargetDir: string | null
  tabs: OpenTab[]
  inlineCreate: { parent: string; folder: boolean } | null
  renderInlineCreateRow: (depth: number) => React.ReactNode
  onSelect: (path: string) => void
  onToggleDir: (path: string) => void
  onOpenFile: (path: string) => Promise<void>
  onStartInlineCreate: (folder: boolean, parent: string) => void
  onStartRename: (path: string) => void
  onCommitRename: (oldPath: string, nextName: string) => Promise<void>
  onCancelRename: () => void
  onUpload: (targetDir: string) => Promise<void>
  onRequestDelete: (path: string) => void
  onDragStartNode: (path: string) => void
  onDragEndNode: () => void
  onDragOverDir: (path: string) => void
  onDragLeaveDir: (path: string) => void
  onDropDir: (e: React.DragEvent, targetDir: string) => void
}) {
  const isExpanded = expanded.has(node.path) || filtering
  const isSelected = selectedPath === node.path
  const isActiveFile = activePath === node.path
  const isRenaming = inlineRenamePath === node.path
  const isDropOver = dragTargetDir === node.path
  const isDirty = tabs.some((t) => t.path === node.path && !t.binary && t.draft !== t.original)

  return (
    <div>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            role="treeitem"
            aria-selected={isSelected}
            aria-expanded={node.isDir ? isExpanded : undefined}
            draggable={!isRenaming}
            onDragStart={(e) => {
              e.stopPropagation()
              onDragStartNode(node.path)
              e.dataTransfer.setData('application/x-traa-path', node.path)
              e.dataTransfer.effectAllowed = 'move'
            }}
            onDragEnd={onDragEndNode}
            onDragOver={(e) => {
              if (!node.isDir) return
              e.preventDefault()
              e.stopPropagation()
              onDragOverDir(node.path)
            }}
            onDragLeave={(e) => {
              e.stopPropagation()
              onDragLeaveDir(node.path)
            }}
            onDrop={(e) => {
              if (!node.isDir) return
              onDropDir(e, node.path)
            }}
            onClick={(e) => {
              e.stopPropagation()
              onSelect(node.path)
              if (node.isDir) onToggleDir(node.path)
              else void onOpenFile(node.path)
            }}
            onContextMenu={() => onSelect(node.path)}
            style={{ paddingLeft: `${depth * 16 + 10}px` }}
            className={cn(
              'group relative mx-1.5 flex h-[30px] cursor-pointer items-center gap-1.5 rounded-md pr-2.5 text-[13px] select-none transition-colors',
              isDropOver
                ? 'bg-accent text-accent-foreground ring-1 ring-inset ring-ring'
                : isSelected
                  ? 'bg-accent text-accent-foreground'
                  : isActiveFile
                    ? 'bg-accent/60 text-foreground'
                    : 'text-foreground/85 hover:bg-accent/50'
            )}
          >
            {Array.from({ length: depth }).map((_, i) => (
              <span
                key={i}
                aria-hidden
                style={{ left: `${i * 16 + 16}px` }}
                className="pointer-events-none absolute inset-y-1 w-px bg-border/60"
              />
            ))}

            {node.isDir ? (
              <>
                {isExpanded ? (
                  <ChevronDown className="size-3 shrink-0 text-muted-foreground/80" />
                ) : (
                  <ChevronRight className="size-3 shrink-0 text-muted-foreground/80" />
                )}
                {isExpanded ? (
                  <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                )}
              </>
            ) : (
              <>
                <span className="w-3 shrink-0" />
                {renderFileIcon(node.name)}
              </>
            )}

            {isRenaming ? (
              <InlineNameInput
                initialValue={node.name}
                selectStem={!node.isDir}
                onCommit={(nextName) => void onCommitRename(node.path, nextName)}
                onCancel={onCancelRename}
              />
            ) : (
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
            )}

            {isDirty && !isRenaming && (
              <span className="ml-auto size-1.5 shrink-0 rounded-full bg-primary" />
            )}
          </div>
        </ContextMenuTrigger>

        <ContextMenuContent className="w-44">
          <ContextMenuGroup>
            {node.isDir ? (
              <>
                <ContextMenuItem onSelect={() => onStartInlineCreate(false, node.path)}>
                  <FilePlus2 />
                  新建文件
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onStartInlineCreate(true, node.path)}>
                  <FolderPlus />
                  新建目录
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => void onUpload(node.path)}>
                  <Upload />
                  上传到此目录
                </ContextMenuItem>
              </>
            ) : (
              <ContextMenuItem onSelect={() => void onOpenFile(node.path)}>打开</ContextMenuItem>
            )}
          </ContextMenuGroup>
          <ContextMenuSeparator />
          <ContextMenuGroup>
            <ContextMenuItem onSelect={() => onStartRename(node.path)}>
              <Pencil />
              重命名
              <ContextMenuShortcut>F2</ContextMenuShortcut>
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={async () => {
                if (await copyText(app ? toRelativeResourcePath(app.id, node.path) : node.path)) {
                  toast.success('已复制路径')
                }
              }}
            >
              <Copy />
              复制相对路径
            </ContextMenuItem>
          </ContextMenuGroup>
          <ContextMenuSeparator />
          <ContextMenuGroup>
            <ContextMenuItem variant="destructive" onSelect={() => onRequestDelete(node.path)}>
              <Trash2 />
              删除
            </ContextMenuItem>
          </ContextMenuGroup>
        </ContextMenuContent>
      </ContextMenu>

      {node.isDir && isExpanded && (
        <div>
          {inlineCreate?.parent === node.path && renderInlineCreateRow(depth + 1)}
          {node.children.map((child) => (
            <ResourceTreeNode
              key={child.path}
              node={child}
              depth={depth + 1}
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
              onSelect={onSelect}
              onToggleDir={onToggleDir}
              onOpenFile={onOpenFile}
              onStartInlineCreate={onStartInlineCreate}
              onStartRename={onStartRename}
              onCommitRename={onCommitRename}
              onCancelRename={onCancelRename}
              onUpload={onUpload}
              onRequestDelete={onRequestDelete}
              onDragStartNode={onDragStartNode}
              onDragEndNode={onDragEndNode}
              onDragOverDir={onDragOverDir}
              onDragLeaveDir={onDragLeaveDir}
              onDropDir={onDropDir}
            />
          ))}
        </div>
      )}
    </div>
  )
}
