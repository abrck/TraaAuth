import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Columns2,
  Copy,
  Download,
  File,
  FileCode2,
  FileImage,
  FileJson,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { CodeEditor } from '@/components/editor/CodeEditor'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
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
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup
} from '@/components/ui/resizable'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { SoftwarePageView } from '@/pages/software/SoftwarePageView'
import {
  ApiError,
  createResourceEntry,
  deleteResourceEntry,
  fetchRuntimeConfig,
  hostOpenFile,
  hostSaveFile,
  moveResourceEntry,
  readResourceFile,
  saveResourceFile,
  uploadResourceChunked,
  type ManageScope
} from '@/lib/api'
import {
  discoverSoftwarePagePaths,
  isSoftwarePageFile,
  isUiSourceFile,
  parseSoftwarePageMeta,
  sortSoftwarePages,
  toRelativeResourcePath
} from '@/lib/softwarePages'
import { copyText, formatBytes } from '@/lib/format'
import { selectEffectiveDark, useAppStore } from '@/store/useAppStore'
import type { SoftwareSummary } from '@shared/types'

interface OpenTab {
  path: string
  original: string
  draft: string
  binary?: boolean
  base64?: string
  mime?: string
  size?: number
  large?: boolean
  loading?: boolean
  targetLine?: number
}

interface TreeNode {
  name: string
  path: string
  isDir: boolean
  children: TreeNode[]
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml'
}

function getFileExt(path: string): string {
  const name = path.split('/').pop() || ''
  const idx = name.lastIndexOf('.')
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : ''
}

function getImageMime(path: string): string | undefined {
  return IMAGE_MIME[getFileExt(path)]
}

function parentDirOf(path: string): string {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path
  const idx = trimmed.lastIndexOf('/')
  return idx >= 0 ? trimmed.slice(0, idx + 1) : '/'
}

function entryBaseName(path: string): string {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path
  const idx = trimmed.lastIndexOf('/')
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed
}

function renderFileIcon(name: string) {
  const ext = getFileExt(name)
  if (IMAGE_MIME[ext]) return <FileImage className="size-3.5 shrink-0 text-muted-foreground" />
  if (ext === 'json') return <FileJson className="size-3.5 shrink-0 text-muted-foreground" />
  if (
    ext === 'tsx' ||
    ext === 'jsx' ||
    ext === 'ts' ||
    ext === 'js' ||
    ext === 'lua' ||
    ext === 'html' ||
    ext === 'htm' ||
    ext === 'css'
  ) {
    return <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
  }
  if (ext === 'md' || ext === 'txt') {
    return <FileText className="size-3.5 shrink-0 text-muted-foreground" />
  }
  return <File className="size-3.5 shrink-0 text-muted-foreground" />
}

function buildTree(entries: string[], rootPrefix: string): TreeNode[] {
  const roots: TreeNode[] = []
  const map = new Map<string, TreeNode>()

  const sorted = [...entries].sort((a, b) => {
    const aDir = a.endsWith('/')
    const bDir = b.endsWith('/')
    if (aDir !== bDir) return aDir ? -1 : 1
    return a.localeCompare(b)
  })

  for (const fullPath of sorted) {
    if (!fullPath.startsWith(rootPrefix) || fullPath === rootPrefix) continue
    const rel = fullPath.slice(rootPrefix.length)
    const isDir = fullPath.endsWith('/')
    const cleanRel = isDir ? rel.slice(0, -1) : rel
    const parts = cleanRel.split('/')
    let parentPath = rootPrefix

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const leafDir = i < parts.length - 1 || isDir
      const currentPath = `${parentPath}${part}${leafDir ? '/' : ''}`
      if (!map.has(currentPath)) {
        const node: TreeNode = {
          name: part,
          path: currentPath,
          isDir: leafDir,
          children: []
        }
        map.set(currentPath, node)
        if (parentPath === rootPrefix) {
          roots.push(node)
        } else {
          map.get(parentPath)?.children.push(node)
        }
      }
      parentPath = currentPath
    }
  }
  return roots
}

function flattenVisibleTree(
  nodes: TreeNode[],
  expanded: Set<string>,
  filtering: boolean
): TreeNode[] {
  const out: TreeNode[] = []
  const walk = (list: TreeNode[]) => {
    for (const n of list) {
      out.push(n)
      if (n.isDir && (filtering || expanded.has(n.path))) {
        walk(n.children)
      }
    }
  }
  walk(nodes)
  return out
}

function InlineNameInput({
  initialValue,
  selectStem,
  placeholder,
  onCommit,
  onCancel
}: {
  initialValue: string
  selectStem?: boolean
  placeholder?: string
  onCommit: (value: string) => void
  onCancel: () => void
}) {
  const [val, setVal] = useState(initialValue)
  const inputRef = useRef<HTMLInputElement>(null)
  const settledRef = useRef(false)

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    if (selectStem && initialValue) {
      const dot = initialValue.lastIndexOf('.')
      el.setSelectionRange(0, dot > 0 ? dot : initialValue.length)
    } else {
      el.select()
    }
  }, [initialValue, selectStem])

  const commit = () => {
    if (settledRef.current) return
    settledRef.current = true
    const trimmed = val.trim()
    if (!trimmed) {
      onCancel()
      return
    }
    onCommit(trimmed)
  }

  const cancel = () => {
    if (settledRef.current) return
    settledRef.current = true
    onCancel()
  }

  return (
    <Input
      ref={inputRef}
      value={val}
      placeholder={placeholder}
      onChange={(e) => setVal(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={() => {
        if (val.trim() && val.trim() !== initialValue) commit()
        else cancel()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          cancel()
        }
      }}
      className="h-6 min-w-0 flex-1 px-2 text-xs"
    />
  )
}

export function ResourceWorkspacePage({
  scope,
  app,
  breadcrumb
}: {
  scope: ManageScope
  app?: SoftwareSummary
  breadcrumb?: React.ReactNode
}) {
  const dark = useAppStore(selectEffectiveDark)
  const {
    getCallOptions,
    updateAppSummary,
    pendingResourceTarget,
    clearPendingResourceTarget,
    setSoftwarePages,
    bumpUiSourcesRevision,
    setDirtyCount
  } = useAppStore()

  const rootPrefix = `/resources/${scope}/`
  const appId = app?.id

  const [entries, setEntries] = useState<string[]>([])
  const [treeLoading, setTreeLoading] = useState(true)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [showFilter, setShowFilter] = useState(false)
  const [filter, setFilter] = useState('')
  const filterInputRef = useRef<HTMLInputElement>(null)
  const [expanded, setExpanded] = useState<Set<string>>(
    () =>
      new Set([
        `${rootPrefix}ui/`,
        `${rootPrefix}ui/pages/`,
        `${rootPrefix}backend/`,
        `${rootPrefix}config/`
      ])
  )
  const [selectedPath, setSelectedPath] = useState<string | null>(null)

  const [tabs, setTabs] = useState<OpenTab[]>([])
  const [activePath, setActivePath] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [splitPreview, setSplitPreview] = useState(false)

  // VS Code / Zed 风格树内行内创建与行内重命名（无模态弹窗）
  const [inlineCreate, setInlineCreate] = useState<{ parent: string; folder: boolean } | null>(null)
  const [inlineRenamePath, setInlineRenamePath] = useState<string | null>(null)
  const [dragTargetDir, setDragTargetDir] = useState<string | null>(null)
  const [draggingNodePath, setDraggingNodePath] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)

  // 实时预览草稿防抖（250ms），避免每击一键重编沙箱
  const [debouncedDrafts, setDebouncedDrafts] = useState<Record<string, string>>({})

  const refreshPagesIndex = useCallback(
    async (nextEntries: string[]) => {
      if (!appId) return
      const paths = discoverSoftwarePagePaths(appId, nextEntries)
      const metas = await Promise.all(
        paths.map(async (p) => {
          try {
            const res = await readResourceFile(getCallOptions(), appId, p)
            return parseSoftwarePageMeta(appId, p, res.text || '')
          } catch {
            return parseSoftwarePageMeta(appId, p, '')
          }
        })
      )
      setSoftwarePages(appId, sortSoftwarePages(metas))
    },
    [appId, getCallOptions, setSoftwarePages]
  )

  const loadTree = useCallback(async () => {
    setTreeLoading(true)
    try {
      const snap = await fetchRuntimeConfig(getCallOptions(), scope, { index_only: true })
      const nextEntries = Array.isArray(snap.entries) ? snap.entries : []
      setEntries(nextEntries)
      setProjectError(snap.project_error || null)
      if (appId) {
        void refreshPagesIndex(nextEntries)
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '加载资源目录失败')
    } finally {
      setTreeLoading(false)
    }
  }, [getCallOptions, scope, appId, refreshPagesIndex])

  useEffect(() => {
    setTabs([])
    setActivePath(null)
    setSelectedPath(null)
    setInlineCreate(null)
    setInlineRenamePath(null)
    setExpanded(
      new Set([
        `${rootPrefix}ui/`,
        `${rootPrefix}ui/pages/`,
        `${rootPrefix}backend/`,
        `${rootPrefix}config/`
      ])
    )
  }, [rootPrefix])

  useEffect(() => {
    void loadTree()
  }, [loadTree])

  useEffect(() => {
    const count = tabs.filter((t) => !t.binary && !t.large && t.draft !== t.original).length
    setDirtyCount(count)
    return () => setDirtyCount(0)
  }, [tabs, setDirtyCount])

  useEffect(() => {
    if (!app) return
    const timer = window.setTimeout(() => {
      const overrides: Record<string, string> = {}
      for (const tab of tabs) {
        if (!tab.binary && !tab.large && !tab.loading && isUiSourceFile(app.id, tab.path)) {
          overrides[tab.path] = tab.draft
        }
      }
      setDebouncedDrafts(overrides)
    }, 240)
    return () => window.clearTimeout(timer)
  }, [tabs, app])

  const expandAncestors = useCallback(
    (path: string) => {
      const dirs: string[] = []
      let cur = parentDirOf(path)
      while (cur.startsWith(rootPrefix) && cur !== rootPrefix) {
        dirs.push(cur)
        cur = parentDirOf(cur)
      }
      if (dirs.length > 0) {
        setExpanded((prev) => new Set([...prev, ...dirs]))
      }
    },
    [rootPrefix]
  )

  const openFile = useCallback(
    async (path: string, line?: number) => {
      setActivePath(path)
      setSelectedPath(path)
      expandAncestors(path)
      const existing = tabs.find((t) => t.path === path)
      if (existing) {
        if (line) {
          setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, targetLine: line } : t)))
        }
        return
      }
      setTabs((prev) => [...prev, { path, original: '', draft: '', loading: true, targetLine: line }])
      try {
        const mime = getImageMime(path)
        const isRasterImage = Boolean(mime && mime !== 'image/svg+xml')
        const res = await readResourceFile(getCallOptions(), scope, path, isRasterImage)
        let base64 = res.source
        const isBinary = isRasterImage || (res.text === undefined && !res.large)
        if (isBinary && !base64 && !res.large) {
          try {
            const bin = await readResourceFile(getCallOptions(), scope, path, true)
            base64 = bin.source
          } catch {
            // 超过体积阈值等情况仅展示文件信息
          }
        }
        setTabs((prev) =>
          prev.map((t) =>
            t.path === path
              ? {
                  ...t,
                  loading: false,
                  original: res.text ?? '',
                  draft: res.text ?? '',
                  binary: isBinary,
                  base64,
                  mime,
                  large: Boolean(res.large),
                  size: res.size
                }
              : t
          )
        )
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : '打开文件失败')
        setTabs((prev) => prev.filter((t) => t.path !== path))
      }
    },
    [tabs, getCallOptions, scope, expandAncestors]
  )

  useEffect(() => {
    if (!pendingResourceTarget) return
    const targetPath = pendingResourceTarget.path.startsWith('/')
      ? pendingResourceTarget.path
      : `${rootPrefix}${pendingResourceTarget.path}`
    void openFile(targetPath, pendingResourceTarget.line)
    clearPendingResourceTarget()
  }, [pendingResourceTarget, rootPrefix, openFile, clearPendingResourceTarget])

  const activeTab = useMemo(() => tabs.find((t) => t.path === activePath) || null, [tabs, activePath])

  const isPreviewablePage = Boolean(
    app && activeTab && !activeTab.binary && !activeTab.large && isSoftwarePageFile(app.id, activeTab.path)
  )

  const targetDirForHeader = useMemo(() => {
    if (!selectedPath) return rootPrefix
    if (selectedPath.endsWith('/')) return selectedPath
    const parent = parentDirOf(selectedPath)
    return parent.startsWith(rootPrefix) ? parent : rootPrefix
  }, [selectedPath, rootPrefix])

  const startInlineCreate = (folder: boolean, parent?: string) => {
    const dir = parent || targetDirForHeader
    if (dir !== rootPrefix) {
      setExpanded((prev) => new Set([...prev, dir]))
    }
    setInlineRenamePath(null)
    setInlineCreate({ parent: dir, folder })
  }

  const commitInlineCreate = async (name: string) => {
    if (!inlineCreate) return
    const { parent, folder } = inlineCreate
    setInlineCreate(null)
    try {
      const res = await createResourceEntry(getCallOptions(), scope, parent, name, folder)
      if (parent !== rootPrefix) {
        setExpanded((prev) => new Set([...prev, parent]))
      }
      await loadTree()
      if (app && res.path && isUiSourceFile(app.id, res.path)) {
        bumpUiSourcesRevision()
      }
      if (!folder && res.path) {
        void openFile(res.path)
      } else if (res.path) {
        setSelectedPath(res.path)
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '创建失败')
    }
  }

  const commitInlineRename = async (oldPath: string, nextName: string) => {
    setInlineRenamePath(null)
    if (nextName === entryBaseName(oldPath)) return
    const parent = parentDirOf(oldPath)
    try {
      const res = await moveResourceEntry(getCallOptions(), scope, oldPath, parent, nextName)
      const nextPath = res.path
      setTabs((prev) =>
        prev.map((t) => {
          if (t.path === oldPath) return { ...t, path: nextPath }
          if (oldPath.endsWith('/') && t.path.startsWith(oldPath)) {
            return { ...t, path: nextPath + t.path.slice(oldPath.length) }
          }
          return t
        })
      )
      if (activePath === oldPath) setActivePath(nextPath)
      else if (activePath && oldPath.endsWith('/') && activePath.startsWith(oldPath)) {
        setActivePath(nextPath + activePath.slice(oldPath.length))
      }
      setSelectedPath(nextPath)
      await loadTree()
      bumpUiSourcesRevision()
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '重命名失败')
    }
  }

  const moveNodeToDir = async (sourcePath: string, targetDir: string) => {
    const name = entryBaseName(sourcePath)
    if (parentDirOf(sourcePath) === targetDir) return
    if (sourcePath.endsWith('/') && targetDir.startsWith(sourcePath)) return
    try {
      const res = await moveResourceEntry(getCallOptions(), scope, sourcePath, targetDir, name)
      const nextPath = res.path
      setTabs((prev) =>
        prev.map((t) => {
          if (t.path === sourcePath) return { ...t, path: nextPath }
          if (sourcePath.endsWith('/') && t.path.startsWith(sourcePath)) {
            return { ...t, path: nextPath + t.path.slice(sourcePath.length) }
          }
          return t
        })
      )
      if (activePath === sourcePath) setActivePath(nextPath)
      else if (activePath && sourcePath.endsWith('/') && activePath.startsWith(sourcePath)) {
        setActivePath(nextPath + activePath.slice(sourcePath.length))
      }
      setSelectedPath(nextPath)
      if (targetDir !== rootPrefix) {
        setExpanded((prev) => new Set([...prev, targetDir]))
      }
      await loadTree()
      bumpUiSourcesRevision()
      toast.success('已移动')
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '移动失败')
    }
  }

  const handleSave = async () => {
    if (!activeTab || activeTab.binary || activeTab.large) return
    if (activeTab.draft === activeTab.original) return
    setSaving(true)
    try {
      const res = await saveResourceFile(
        getCallOptions(),
        scope,
        activeTab.path,
        activeTab.original,
        activeTab.draft
      )
      setTabs((prev) =>
        prev.map((t) => (t.path === activeTab.path ? { ...t, original: t.draft } : t))
      )
      if (res.app) {
        updateAppSummary(res.app)
      }
      if (app && isUiSourceFile(app.id, activeTab.path)) {
        bumpUiSourcesRevision()
        void refreshPagesIndex(entries)
        toast.success('已保存并热刷新')
      } else {
        toast.success('已保存并动态生效')
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const uploadBase64ToDir = async (fileName: string, base64: string, dir?: string) => {
    const targetPath = `${dir || targetDirForHeader}${fileName}`
    await uploadResourceChunked(getCallOptions(), scope, targetPath, base64)
    toast.success(`已上传 ${fileName}`)
    await loadTree()
    bumpUiSourcesRevision()
  }

  const handleUpload = async (targetDir?: string) => {
    const file = await hostOpenFile({ binary: true, maxBytes: 8 * 1024 * 1024 })
    if (file.error) {
      toast.error(file.error)
      return
    }
    if (file.canceled || !file.base64 || !file.name) return
    try {
      await uploadBase64ToDir(file.name, file.base64, targetDir)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '上传失败')
    }
  }

  const handleDropOnDir = async (e: React.DragEvent, targetDir: string) => {
    e.preventDefault()
    e.stopPropagation()
    setDragTargetDir(null)

    const internalPath = e.dataTransfer.getData('application/x-traa-path') || draggingNodePath
    setDraggingNodePath(null)
    if (internalPath) {
      await moveNodeToDir(internalPath, targetDir)
      return
    }

    const files = Array.from(e.dataTransfer.files || [])
    if (files.length === 0) return
    for (const file of files) {
      if (file.size > 8 * 1024 * 1024) {
        toast.error(`${file.name} 超过 8 MiB 限制`)
        continue
      }
      try {
        const buf = await file.arrayBuffer()
        const bytes = new Uint8Array(buf)
        let bin = ''
        for (let i = 0; i < bytes.length; i++) {
          bin += String.fromCharCode(bytes[i])
        }
        await uploadBase64ToDir(file.name, btoa(bin), targetDir)
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : `上传 ${file.name} 失败`)
      }
    }
  }

  const handleDownloadActive = async () => {
    if (!activeTab) return
    const fileName = entryBaseName(activeTab.path)
    if (activeTab.binary) {
      let base64 = activeTab.base64
      if (!base64) {
        try {
          const bin = await readResourceFile(getCallOptions(), scope, activeTab.path, true)
          base64 = bin.source
        } catch (err) {
          toast.error(err instanceof ApiError ? err.message : '读取文件失败')
          return
        }
      }
      if (!base64) return
      const res = await hostSaveFile({ defaultName: fileName, content: base64, base64: true })
      if (!res.canceled && !res.error) toast.success('已保存文件')
      else if (res.error) toast.error(res.error)
      return
    }
    const res = await hostSaveFile({ defaultName: fileName, content: activeTab.draft })
    if (!res.canceled && !res.error) toast.success('已导出文件')
  }

  const closeTab = (path: string) => {
    const next = tabs.filter((t) => t.path !== path)
    setTabs(next)
    if (activePath === path) {
      setActivePath(next[next.length - 1]?.path || null)
    }
  }

  const tree = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const visibleEntries = q ? entries.filter((e) => e.toLowerCase().includes(q)) : entries
    return buildTree(visibleEntries, rootPrefix)
  }, [entries, filter, rootPrefix])

  const flatVisible = useMemo(
    () => flattenVisibleTree(tree, expanded, Boolean(filter.trim())),
    [tree, expanded, filter]
  )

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
        setExpanded((prev) => {
          const next = new Set(prev)
          next.delete(current.path)
          return next
        })
      } else {
        const parent = parentDirOf(current.path)
        if (parent !== rootPrefix) setSelectedPath(parent)
      }
    } else if (e.key === 'Enter' && current) {
      e.preventDefault()
      if (current.isDir) {
        setExpanded((prev) => {
          const next = new Set(prev)
          if (next.has(current.path)) next.delete(current.path)
          else next.add(current.path)
          return next
        })
      } else {
        void openFile(current.path)
      }
    } else if (e.key === 'F2' && current) {
      e.preventDefault()
      setInlineRenamePath(current.path)
    } else if (e.key === 'Delete' && current) {
      e.preventDefault()
      setDeleteTarget(current.path)
    }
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
          placeholder={inlineCreate.folder ? '目录名…' : '文件名（如 stats.tsx）…'}
          onCommit={(name) => void commitInlineCreate(name)}
          onCancel={() => setInlineCreate(null)}
        />
      </div>
    )
  }

  const renderNode = (node: TreeNode, depth = 0) => {
    const isExpanded = expanded.has(node.path) || Boolean(filter.trim())
    const isSelected = selectedPath === node.path
    const isActiveFile = activePath === node.path
    const isRenaming = inlineRenamePath === node.path
    const isDropOver = dragTargetDir === node.path
    const isDirty = tabs.some((t) => t.path === node.path && !t.binary && t.draft !== t.original)

    return (
      <div key={node.path}>
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              role="treeitem"
              aria-selected={isSelected}
              aria-expanded={node.isDir ? isExpanded : undefined}
              draggable={!isRenaming}
              onDragStart={(e) => {
                e.stopPropagation()
                setDraggingNodePath(node.path)
                e.dataTransfer.setData('application/x-traa-path', node.path)
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragEnd={() => {
                setDraggingNodePath(null)
                setDragTargetDir(null)
              }}
              onDragOver={(e) => {
                if (!node.isDir) return
                e.preventDefault()
                e.stopPropagation()
                setDragTargetDir(node.path)
              }}
              onDragLeave={(e) => {
                e.stopPropagation()
                if (dragTargetDir === node.path) setDragTargetDir(null)
              }}
              onDrop={(e) => {
                if (!node.isDir) return
                void handleDropOnDir(e, node.path)
              }}
              onClick={(e) => {
                e.stopPropagation()
                setSelectedPath(node.path)
                if (node.isDir) {
                  setExpanded((prev) => {
                    const next = new Set(prev)
                    if (next.has(node.path)) next.delete(node.path)
                    else next.add(node.path)
                    return next
                  })
                } else {
                  void openFile(node.path)
                }
              }}
              onContextMenu={() => setSelectedPath(node.path)}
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
              {/* 层级缩进引导线 */}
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
                  onCommit={(nextName) => void commitInlineRename(node.path, nextName)}
                  onCancel={() => setInlineRenamePath(null)}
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
                  <ContextMenuItem onSelect={() => startInlineCreate(false, node.path)}>
                    <FilePlus2 />
                    新建文件
                  </ContextMenuItem>
                  <ContextMenuItem onSelect={() => startInlineCreate(true, node.path)}>
                    <FolderPlus />
                    新建目录
                  </ContextMenuItem>
                  <ContextMenuItem onSelect={() => void handleUpload(node.path)}>
                    <Upload />
                    上传到此目录
                  </ContextMenuItem>
                </>
              ) : (
                <ContextMenuItem onSelect={() => void openFile(node.path)}>打开</ContextMenuItem>
              )}
            </ContextMenuGroup>
            <ContextMenuSeparator />
            <ContextMenuGroup>
              <ContextMenuItem onSelect={() => setInlineRenamePath(node.path)}>
                <Pencil />
                重命名
                <ContextMenuShortcut>F2</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem
                onSelect={async () => {
                  if (
                    await copyText(app ? toRelativeResourcePath(app.id, node.path) : node.path)
                  ) {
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
              <ContextMenuItem variant="destructive" onSelect={() => setDeleteTarget(node.path)}>
                <Trash2 />
                删除
              </ContextMenuItem>
            </ContextMenuGroup>
          </ContextMenuContent>
        </ContextMenu>

        {node.isDir && isExpanded && (
          <div>
            {inlineCreate?.parent === node.path && renderInlineCreateRow(depth + 1)}
            {node.children.map((c) => renderNode(c, depth + 1))}
          </div>
        )}
      </div>
    )
  }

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
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      {/* 与其他业务页完全统一的顶部归属栏与刷新图标 */}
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
          disabled={treeLoading}
          onClick={() => void loadTree()}
        >
          <RefreshCw className={cn(treeLoading && 'animate-spin')} />
        </Button>
      </div>

      <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
        <ResizablePanel defaultSize="24%" minSize="16%" maxSize="42%">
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
            onDrop={(e) => void handleDropOnDir(e, rootPrefix)}
          >
        {/* 树面板工具栏（与右侧编辑器标签行 h-10 齐平） */}
        <div className="flex h-10 shrink-0 items-center justify-between gap-1 border-b border-border/60 px-2.5">
          <span className="truncate text-xs font-medium text-muted-foreground">文件</span>

          <div className="flex shrink-0 items-center gap-0.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-xs" variant="ghost" aria-label="新建或上传" title="新建或上传">
                  <Plus />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-36">
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={() => startInlineCreate(false)}>
                    <FilePlus2 />
                    新建文件
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => startInlineCreate(true)}>
                    <FolderPlus />
                    新建目录
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={() => void handleUpload()}>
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

        {/* 文件树区（空白处也可右键操作，支持键盘方向键 + F2 + Delete） */}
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
                  tree.map((node) => renderNode(node, 0))
                )}
              </div>
            </ScrollArea>
          </ContextMenuTrigger>

          <ContextMenuContent className="w-44">
            <ContextMenuGroup>
              <ContextMenuItem onSelect={() => startInlineCreate(false, rootPrefix)}>
                <FilePlus2 />
                新建文件
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => startInlineCreate(true, rootPrefix)}>
                <FolderPlus />
                新建目录
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => void handleUpload(rootPrefix)}>
                <Upload />
                上传文件
              </ContextMenuItem>
            </ContextMenuGroup>
            <ContextMenuSeparator />
            <ContextMenuGroup>
              <ContextMenuItem onSelect={() => void loadTree()}>
                <RefreshCw />
                刷新
              </ContextMenuItem>
            </ContextMenuGroup>
          </ContextMenuContent>
        </ContextMenu>
          </div>
        </ResizablePanel>

        <ResizableHandle />

        {/* 右侧编辑与实时预览区 */}
        <ResizablePanel defaultSize="76%" minSize="40%">
          <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
        {/* 编辑器标签行（与左侧工具栏 h-10 齐平） */}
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
                  onClick={() => setActivePath(tab.path)}
                  onMouseDown={(e) => {
                    if (e.button === 1) {
                      e.preventDefault()
                      closeTab(tab.path)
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
                      closeTab(tab.path)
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
                          onClick={() => setSplitPreview((v) => !v)}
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
                    onClick={() => void handleSave()}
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
                <Button size="xs" variant="ghost" onClick={() => void handleDownloadActive()}>
                  <Download data-icon="inline-start" />
                  下载
                </Button>
              )}
            </div>
          )}
        </div>

        {/* 轻量路径面包屑条 */}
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

        {/* 主内容区 */}
        {!activeTab ? (
          <Empty className="flex-1 border-none">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <FileCode2 />
              </EmptyMedia>
              <EmptyTitle>选择左侧文件开始编辑</EmptyTitle>
              <EmptyDescription>
                在 <code className="font-mono">ui/pages/</code> 新建或修改{' '}
                <code className="font-mono">.tsx</code> /{' '}
                <code className="font-mono">.html</code> 页面，保存即在侧栏热刷新生效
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
              <Button size="sm" variant="outline" onClick={() => void handleDownloadActive()}>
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
                onChange={(next) =>
                  setTabs((prev) =>
                    prev.map((t) => (t.path === activeTab.path ? { ...t, draft: next } : t))
                  )
                }
                onSave={() => void handleSave()}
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
        </ResizablePanel>
      </ResizablePanelGroup>

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除资源</AlertDialogTitle>
            <AlertDialogDescription>
              确认删除{' '}
              <span className="font-mono">
                {deleteTarget && app ? toRelativeResourcePath(app.id, deleteTarget) : deleteTarget}
              </span>
              ？受保护的入口文件无法删除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={async () => {
                if (!deleteTarget) return
                try {
                  await deleteResourceEntry(getCallOptions(), scope, deleteTarget)
                  setTabs((prev) =>
                    prev.filter(
                      (t) =>
                        t.path !== deleteTarget &&
                        !(deleteTarget.endsWith('/') && t.path.startsWith(deleteTarget))
                    )
                  )
                  if (
                    activePath === deleteTarget ||
                    (activePath && deleteTarget.endsWith('/') && activePath.startsWith(deleteTarget))
                  ) {
                    setActivePath(null)
                  }
                  toast.success('已删除')
                  setDeleteTarget(null)
                  await loadTree()
                  bumpUiSourcesRevision()
                } catch (err) {
                  toast.error(err instanceof ApiError ? err.message : '删除失败')
                }
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
