import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import { getHost } from '@/host'
import {
  ApiError,
  createResourceEntry,
  deleteResourceEntry,
  fetchAppFiles,
  moveResourceEntry,
  readResourceFile,
  saveResourceFile,
  uploadResourceChunked
} from '@/lib/api'
import { bytesToBase64 } from '@/lib/format'
import {
  clearSoftwareUiCache,
  discoverSoftwarePagePaths,
  isUiSourceFile,
  parseSoftwarePageMeta,
  sortSoftwarePages
} from '@/lib/sandbox'
import { useAppStore } from '@/store/useAppStore'
import { entryBaseName, getImageMime, parentDirOf, type OpenTab } from './treeUtils'

function defaultExpandedDirs(rootPrefix: string): Set<string> {
  return new Set([`${rootPrefix}ui/`, `${rootPrefix}ui/pages/`, `${rootPrefix}backend/`])
}

function buildPageTemplate(slug: string): string {
  const title = slug.replace(/\.tsx$/i, '')
  return `// @title ${title}
// @icon file-code
// @order 80

import React from 'react'
import { Card, CardContent, CardHeader, CardTitle, useTraa } from '@traa/ui'

export default function CustomPage() {
  const traa = useTraa()
  return (
    <div className="flex w-full flex-col gap-4">
      <Card size="sm">
        <CardHeader>
          <CardTitle>${title}</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          {traa.software?.name}
        </CardContent>
      </Card>
    </div>
  )
}
`
}

export function useResourceWorkspace(appId: string, refreshKey = 0) {
  const {
    getCallOptions,
    updateAppSummary,
    pendingResourceTarget,
    clearPendingResourceTarget,
    setSoftwarePages,
    bumpUiSourcesRevision,
    setDirtyCount
  } = useAppStore(
    useShallow((s) => ({
      getCallOptions: s.getCallOptions,
      updateAppSummary: s.updateAppSummary,
      pendingResourceTarget: s.pendingResourceTarget,
      clearPendingResourceTarget: s.clearPendingResourceTarget,
      setSoftwarePages: s.setSoftwarePages,
      bumpUiSourcesRevision: s.bumpUiSourcesRevision,
      setDirtyCount: s.setDirtyCount
    }))
  )

  const rootPrefix = `/resources/${appId}/`

  const [entries, setEntries] = useState<string[]>([])
  const [treeLoading, setTreeLoading] = useState(true)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(() => defaultExpandedDirs(rootPrefix))
  const [selectedPath, setSelectedPath] = useState<string | null>(null)

  const [tabs, setTabs] = useState<OpenTab[]>([])
  const [activePath, setActivePath] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [splitPreview, setSplitPreview] = useState(false)

  const [inlineCreate, setInlineCreate] = useState<{
    parent: string
    folder: boolean
    pageTemplate?: boolean
  } | null>(null)
  const [inlineRenamePath, setInlineRenamePath] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [debouncedDrafts, setDebouncedDrafts] = useState<Record<string, string>>({})

  const applyPagesFromSnapshot = useCallback(
    async (nextEntries: string[], uiFiles?: Record<string, string>) => {
      const paths = discoverSoftwarePagePaths(appId, nextEntries)
      if (uiFiles && typeof uiFiles === 'object') {
        const metas = paths.map((p) => parseSoftwarePageMeta(appId, p, uiFiles[p] || ''))
        setSoftwarePages(appId, sortSoftwarePages(metas))
        return
      }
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
      const snap = await fetchAppFiles(getCallOptions(), appId, {
        index_only: true,
        include_ui: true
      })
      const nextEntries = Array.isArray(snap.entries) ? snap.entries : []
      setEntries(nextEntries)
      setProjectError(snap.project_error || null)
      void applyPagesFromSnapshot(nextEntries, snap.ui_files)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '加载资源目录失败')
    } finally {
      setTreeLoading(false)
    }
  }, [getCallOptions, appId, applyPagesFromSnapshot])

  useEffect(() => {
    setTabs([])
    setActivePath(null)
    setSelectedPath(null)
    setInlineCreate(null)
    setInlineRenamePath(null)
    setExpanded(defaultExpandedDirs(rootPrefix))
  }, [rootPrefix])

  useEffect(() => {
    void loadTree()
  }, [loadTree, refreshKey])

  useEffect(() => {
    const count = tabs.filter((t) => !t.binary && !t.large && t.draft !== t.original).length
    setDirtyCount(count)
    return () => setDirtyCount(0)
  }, [tabs, setDirtyCount])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const overrides: Record<string, string> = {}
      for (const tab of tabs) {
        if (!tab.binary && !tab.large && !tab.loading && isUiSourceFile(appId, tab.path)) {
          overrides[tab.path] = tab.draft
        }
      }
      setDebouncedDrafts(overrides)
    }, 240)
    return () => window.clearTimeout(timer)
  }, [tabs, appId])

  const expandAncestors = useCallback(
    (path: string) => {
      const dirs: string[] = []
      let cur = parentDirOf(path)
      while (cur.startsWith(rootPrefix) && cur !== rootPrefix) {
        dirs.push(cur)
        cur = parentDirOf(cur)
      }
      if (dirs.length > 0) setExpanded((prev) => new Set([...prev, ...dirs]))
    },
    [rootPrefix]
  )

  const openFile = useCallback(
    async (path: string, line?: number) => {
      setActivePath(path)
      setSelectedPath(path)
      expandAncestors(path)
      if (tabs.some((t) => t.path === path)) {
        if (line) {
          setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, targetLine: line } : t)))
        }
        return
      }
      setTabs((prev) => [...prev, { path, original: '', draft: '', loading: true, targetLine: line }])
      try {
        const mime = getImageMime(path)
        const isRasterImage = Boolean(mime && mime !== 'image/svg+xml')
        const res = await readResourceFile(getCallOptions(), appId, path, isRasterImage)
        let base64 = res.source
        const isBinary = isRasterImage || (res.text === undefined && !res.large)
        if (isBinary && !base64 && !res.large) {
          try {
            base64 = (await readResourceFile(getCallOptions(), appId, path, true)).source
          } catch {
            // 超过体积阈值时仅展示文件信息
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
    [tabs, getCallOptions, appId, expandAncestors]
  )

  useEffect(() => {
    if (!pendingResourceTarget) return
    const targetPath = pendingResourceTarget.path.startsWith('/')
      ? pendingResourceTarget.path
      : `${rootPrefix}${pendingResourceTarget.path}`
    void openFile(targetPath, pendingResourceTarget.line)
    clearPendingResourceTarget()
  }, [pendingResourceTarget, rootPrefix, openFile, clearPendingResourceTarget])

  const targetDirForHeader = useMemo(() => {
    if (!selectedPath) return rootPrefix
    if (selectedPath.endsWith('/')) return selectedPath
    const parent = parentDirOf(selectedPath)
    return parent.startsWith(rootPrefix) ? parent : rootPrefix
  }, [selectedPath, rootPrefix])

  const startInlineCreate = (folder: boolean, parent?: string, pageTemplate = false) => {
    const dir = pageTemplate ? `${rootPrefix}ui/pages/` : parent || targetDirForHeader
    if (dir !== rootPrefix) setExpanded((prev) => new Set([...prev, `${rootPrefix}ui/`, dir]))
    setInlineRenamePath(null)
    setInlineCreate({ parent: dir, folder, pageTemplate })
  }

  const commitInlineCreate = async (rawName: string) => {
    if (!inlineCreate) return
    const { parent, folder, pageTemplate } = inlineCreate
    setInlineCreate(null)
    const name = pageTemplate && !/\.(tsx|jsx)$/i.test(rawName) ? `${rawName}.tsx` : rawName
    try {
      const res = await createResourceEntry(getCallOptions(), appId, parent, name, folder)
      if (pageTemplate && res.path) {
        await saveResourceFile(getCallOptions(), appId, res.path, '', buildPageTemplate(name))
      }
      if (parent !== rootPrefix) setExpanded((prev) => new Set([...prev, parent]))
      await loadTree()
      if (res.path && isUiSourceFile(appId, res.path)) bumpUiSourcesRevision()
      if (!folder && res.path) void openFile(res.path)
      else if (res.path) setSelectedPath(res.path)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '创建失败')
    }
  }

  const remapMovedPath = (oldPath: string, nextPath: string) => {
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
  }

  const commitInlineRename = async (oldPath: string, nextName: string) => {
    setInlineRenamePath(null)
    if (nextName === entryBaseName(oldPath)) return
    try {
      const res = await moveResourceEntry(getCallOptions(), appId, oldPath, parentDirOf(oldPath), nextName)
      remapMovedPath(oldPath, res.path)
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
      const res = await moveResourceEntry(getCallOptions(), appId, sourcePath, targetDir, name)
      remapMovedPath(sourcePath, res.path)
      if (targetDir !== rootPrefix) setExpanded((prev) => new Set([...prev, targetDir]))
      await loadTree()
      bumpUiSourcesRevision()
      toast.success('已移动')
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '移动失败')
    }
  }

  const activeTab = useMemo(() => tabs.find((t) => t.path === activePath) || null, [tabs, activePath])

  const handleSave = async () => {
    if (!activeTab || activeTab.binary || activeTab.large || activeTab.draft === activeTab.original) {
      return
    }
    setSaving(true)
    try {
      const res = await saveResourceFile(
        getCallOptions(),
        appId,
        activeTab.path,
        activeTab.original,
        activeTab.draft
      )
      setTabs((prev) =>
        prev.map((t) => (t.path === activeTab.path ? { ...t, original: t.draft } : t))
      )
      if (res.app) updateAppSummary(res.app)
      if (isUiSourceFile(appId, activeTab.path)) {
        clearSoftwareUiCache(appId)
        bumpUiSourcesRevision()
        void loadTree()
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
    await uploadResourceChunked(getCallOptions(), appId, targetPath, base64)
    toast.success(`已上传 ${fileName}`)
    await loadTree()
    bumpUiSourcesRevision()
  }

  const handleUpload = async (targetDir?: string) => {
    const file = await getHost().files.openFile({ binary: true, maxBytes: 8 * 1024 * 1024 })
    if (file.error) return void toast.error(file.error)
    if (file.canceled || !file.base64 || !file.name) return
    try {
      await uploadBase64ToDir(file.name, file.base64, targetDir)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '上传失败')
    }
  }

  const handleDropOnDir = async (
    e: React.DragEvent,
    targetDir: string,
    draggingNodePath: string | null
  ) => {
    e.preventDefault()
    e.stopPropagation()
    const internalPath = e.dataTransfer.getData('application/x-traa-path') || draggingNodePath
    if (internalPath) return moveNodeToDir(internalPath, targetDir)

    for (const file of Array.from(e.dataTransfer.files || [])) {
      if (file.size > 8 * 1024 * 1024) {
        toast.error(`${file.name} 超过 8 MiB 限制`)
        continue
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        await uploadBase64ToDir(file.name, bytesToBase64(bytes), targetDir)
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
          base64 = (await readResourceFile(getCallOptions(), appId, activeTab.path, true)).source
        } catch (err) {
          toast.error(err instanceof ApiError ? err.message : '读取文件失败')
          return
        }
      }
      if (!base64) return
      const res = await getHost().files.saveFile({ defaultName: fileName, content: base64, base64: true })
      if (!res.canceled && !res.error) toast.success('已保存文件')
      else if (res.error) toast.error(res.error)
      return
    }
    const res = await getHost().files.saveFile({ defaultName: fileName, content: activeTab.draft })
    if (!res.canceled && !res.error) toast.success('已导出文件')
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    try {
      await deleteResourceEntry(getCallOptions(), appId, deleteTarget)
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
  }

  const closeTab = (path: string) => {
    const next = tabs.filter((t) => t.path !== path)
    setTabs(next)
    if (activePath === path) setActivePath(next[next.length - 1]?.path || null)
  }

  const changeDraft = (path: string, next: string) => {
    setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, draft: next } : t)))
  }

  return {
    rootPrefix,
    entries,
    treeLoading,
    projectError,
    expanded,
    setExpanded,
    selectedPath,
    setSelectedPath,
    tabs,
    activePath,
    setActivePath,
    saving,
    splitPreview,
    setSplitPreview,
    inlineCreate,
    setInlineCreate,
    inlineRenamePath,
    setInlineRenamePath,
    deleteTarget,
    setDeleteTarget,
    debouncedDrafts,
    loadTree,
    openFile,
    startInlineCreate,
    commitInlineCreate,
    commitInlineRename,
    handleSave,
    handleUpload,
    handleDropOnDir,
    handleDownloadActive,
    confirmDelete,
    closeTab,
    changeDraft
  }
}
