import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Code2,
  Eye,
  File,
  FilePlus2,
  Folder,
  FolderPlus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Select,
  Spinner,
  cn
} from '@/components/ui/Primitives'
import { ConfirmDialog, Modal } from '@/components/ui/Overlay'
import { CodeEditor } from '@/components/editor/CodeEditor'
import { CustomPageView } from '@/pages/software/CustomPageView'
import {
  ApiError,
  createResourceEntry,
  deleteResourceEntry,
  fetchRuntimeConfig,
  hostOpenFile,
  readResourceFile,
  saveResourceFile,
  uploadResourceChunked,
  type ManageScope
} from '@/lib/api'
import {
  CUSTOM_PAGES_SUBDIR,
  createCustomPageTemplate,
  discoverCustomPagePaths,
  parseCustomPageMeta
} from '@/lib/customPages'
import { formatBytes } from '@/lib/format'
import { selectEffectiveDark, useAppStore } from '@/store/useAppStore'
import type { SoftwareSummary } from '@shared/types'

interface OpenTab {
  path: string
  original: string
  draft: string
  binary?: boolean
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

export function ResourceWorkspacePage({
  scope,
  app,
  title
}: {
  scope: ManageScope
  app?: SoftwareSummary
  title: string
}) {
  const dark = useAppStore(selectEffectiveDark)
  const {
    getCallOptions,
    updateAppSummary,
    pendingResourceTarget,
    clearPendingResourceTarget,
    setCustomPages,
    bumpCustomPageRevision,
    setDirtyCount
  } = useAppStore()

  const rootPrefix = scope === 'workbench' ? '/workbench/' : `/resources/${scope}/`

  const [entries, setEntries] = useState<string[]>([])
  const [treeLoading, setTreeLoading] = useState(true)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set([`${rootPrefix}backend/`, `${rootPrefix}config/`, `${rootPrefix}ui/`, `${rootPrefix}ui/pages/`])
  )

  const [tabs, setTabs] = useState<OpenTab[]>([])
  const [activePath, setActivePath] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [splitPreview, setSplitPreview] = useState(true)

  // 新建普通文件/文件夹
  const [createModal, setCreateModal] = useState<{ folder: boolean; parent: string } | null>(null)
  const [newName, setNewName] = useState('')
  const [creating, setCreating] = useState(false)

  // 新建自定义页面向导
  const [customModalOpen, setCustomModalOpen] = useState(false)
  const [customForm, setCustomForm] = useState({
    filename: 'dashboard-custom',
    title: '自定义看板',
    kind: 'tsx' as 'tsx' | 'html',
    replace: ''
  })

  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)

  const refreshCustomPagesIndex = useCallback(
    async (nextEntries: string[]) => {
      if (!app) return
      const paths = discoverCustomPagePaths(app.id, nextEntries)
      const metas = await Promise.all(
        paths.map(async (p) => {
          try {
            const res = await readResourceFile(getCallOptions(), app.id, p)
            return parseCustomPageMeta(p, res.text || '')
          } catch {
            return parseCustomPageMeta(p, '')
          }
        })
      )
      setCustomPages(app.id, metas)
    },
    [app, getCallOptions, setCustomPages]
  )

  const loadTree = useCallback(async () => {
    setTreeLoading(true)
    try {
      const snap = await fetchRuntimeConfig(getCallOptions(), scope, { index_only: true })
      const nextEntries = Array.isArray(snap.entries) ? snap.entries : []
      setEntries(nextEntries)
      setProjectError(snap.project_error || null)
      if (app) {
        void refreshCustomPagesIndex(nextEntries)
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '加载资源目录失败')
    } finally {
      setTreeLoading(false)
    }
  }, [getCallOptions, scope, app, refreshCustomPagesIndex])

  useEffect(() => {
    setTabs([])
    setActivePath(null)
    void loadTree()
  }, [loadTree])

  // 同步脏草稿数量到全局
  useEffect(() => {
    const count = tabs.filter((t) => !t.binary && !t.large && t.draft !== t.original).length
    setDirtyCount(count)
    return () => setDirtyCount(0)
  }, [tabs, setDirtyCount])

  const openFile = useCallback(
    async (path: string, line?: number) => {
      setActivePath(path)
      const existing = tabs.find((t) => t.path === path)
      if (existing) {
        if (line) {
          setTabs((prev) =>
            prev.map((t) => (t.path === path ? { ...t, targetLine: line } : t))
          )
        }
        return
      }
      setTabs((prev) => [
        ...prev,
        { path, original: '', draft: '', loading: true, targetLine: line }
      ])
      try {
        const res = await readResourceFile(getCallOptions(), scope, path)
        setTabs((prev) =>
          prev.map((t) =>
            t.path === path
              ? {
                  ...t,
                  loading: false,
                  original: res.text ?? '',
                  draft: res.text ?? '',
                  binary: res.text === undefined && !res.large,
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
    [tabs, getCallOptions, scope]
  )

  // 响应外部源码跳转请求（如从运行诊断点击报错行、或自定义页面点击「编辑源码」）
  useEffect(() => {
    if (!pendingResourceTarget) return
    const targetPath = pendingResourceTarget.path.startsWith('/')
      ? pendingResourceTarget.path
      : `${rootPrefix}${pendingResourceTarget.path}`
    void openFile(targetPath, pendingResourceTarget.line)
    clearPendingResourceTarget()
  }, [pendingResourceTarget, rootPrefix, openFile, clearPendingResourceTarget])

  const activeTab = useMemo(() => tabs.find((t) => t.path === activePath) || null, [tabs, activePath])

  const isCustomPageFile = Boolean(
    app &&
      activeTab &&
      activeTab.path.startsWith(`/resources/${app.id}/${CUSTOM_PAGES_SUBDIR}`) &&
      /\.(tsx|jsx|html)$/i.test(activeTab.path)
  )

  const handleSave = async () => {
    if (!activeTab || activeTab.binary || activeTab.large) return
    if (activeTab.draft === activeTab.original) {
      toast('当前文件无未保存修改')
      return
    }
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
      if (isCustomPageFile && app) {
        bumpCustomPageRevision()
        void refreshCustomPagesIndex(entries)
        toast.success('自定义页面已保存并热刷新')
      } else {
        toast.success('已保存，变更已生效')
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const handleCreateEntry = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!createModal || !newName.trim()) return
    setCreating(true)
    try {
      const res = await createResourceEntry(
        getCallOptions(),
        scope,
        createModal.parent,
        newName.trim(),
        createModal.folder
      )
      toast.success(createModal.folder ? '目录已创建' : '文件已创建')
      setCreateModal(null)
      setNewName('')
      await loadTree()
      if (!createModal.folder && res.path) {
        void openFile(res.path)
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '创建失败')
    } finally {
      setCreating(false)
    }
  }

  const handleCreateCustomPage = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!app) return
    const safeSlug = customForm.filename
      .trim()
      .replace(/[^A-Za-z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '')
    if (!safeSlug) {
      toast.error('请填写有效的英文文件名')
      return
    }
    setCreating(true)
    try {
      const uiDir = `/resources/${app.id}/ui/`
      const pagesDir = `/resources/${app.id}/${CUSTOM_PAGES_SUBDIR}`
      if (!entries.includes(pagesDir)) {
        await createResourceEntry(getCallOptions(), app.id, uiDir, 'pages', true)
      }
      const fileName = `${safeSlug}.${customForm.kind}`
      const created = await createResourceEntry(getCallOptions(), app.id, pagesDir, fileName, false)
      const template = createCustomPageTemplate(
        customForm.kind,
        customForm.title.trim() || safeSlug,
        customForm.replace || undefined
      )
      await saveResourceFile(getCallOptions(), app.id, created.path, '', template)
      toast.success(`自定义页面「${customForm.title || safeSlug}」已创建`)
      setCustomModalOpen(false)
      setExpanded((prev) => new Set([...prev, uiDir, pagesDir]))
      await loadTree()
      bumpCustomPageRevision()
      void openFile(created.path)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '创建自定义页面失败')
    } finally {
      setCreating(false)
    }
  }

  const handleUpload = async () => {
    const file = await hostOpenFile({ binary: true, maxBytes: 8 * 1024 * 1024 })
    if (file.error) {
      toast.error(file.error)
      return
    }
    if (file.canceled || !file.base64 || !file.name) return
    const targetDir = `${rootPrefix}resources/`
    const targetPath = entries.includes(targetDir)
      ? `${targetDir}${file.name}`
      : `${rootPrefix}${file.name}`
    try {
      await uploadResourceChunked(getCallOptions(), scope, targetPath, file.base64)
      toast.success(`已上传 ${file.name}`)
      await loadTree()
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '上传失败')
    }
  }

  const tree = useMemo(() => {
    const visibleEntries = filter.trim()
      ? entries.filter((e) => e.toLowerCase().includes(filter.trim().toLowerCase()))
      : entries
    return buildTree(visibleEntries, rootPrefix)
  }, [entries, filter, rootPrefix])

  const renderNode = (node: TreeNode, depth = 0) => {
    const isExpanded = expanded.has(node.path) || Boolean(filter.trim())
    const isSelected = activePath === node.path
    const isDirty = tabs.some((t) => t.path === node.path && t.draft !== t.original)

    return (
      <div key={node.path}>
        <div
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          className={cn(
            'group flex items-center justify-between pr-2 py-1 text-xs rounded-md transition-colors',
            isSelected
              ? 'bg-brand-soft text-brand font-medium'
              : 'text-fg-secondary hover:bg-surface-hover hover:text-fg'
          )}
        >
          <button
            type="button"
            onClick={() => {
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
            className="flex flex-1 items-center gap-1.5 min-w-0 text-left cursor-pointer"
          >
            {node.isDir ? (
              <>
                {isExpanded ? (
                  <ChevronDown className="h-3 w-3 shrink-0 text-muted" />
                ) : (
                  <ChevronRight className="h-3 w-3 shrink-0 text-muted" />
                )}
                <Folder className="h-3.5 w-3.5 shrink-0 text-brand/80" />
              </>
            ) : (
              <>
                <span className="w-3 shrink-0" />
                <File className="h-3.5 w-3.5 shrink-0 text-muted" />
              </>
            )}
            <span className="truncate">{node.name}</span>
            {isDirty && <span className="h-1.5 w-1.5 rounded-full bg-brand shrink-0" />}
          </button>

          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
            {node.isDir && (
              <button
                type="button"
                title="在此目录新建文件"
                aria-label="新建文件"
                onClick={() => {
                  setCreateModal({ folder: false, parent: node.path })
                  setNewName('')
                }}
                className="rounded p-0.5 text-muted hover:text-fg cursor-pointer"
              >
                <FilePlus2 className="h-3 w-3" />
              </button>
            )}
            <button
              type="button"
              title="删除"
              aria-label={`删除 ${node.name}`}
              onClick={() => setDeleteTarget(node.path)}
              className="rounded p-0.5 text-muted hover:text-danger cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        </div>
        {node.isDir && isExpanded && node.children.map((c) => renderNode(c, depth + 1))}
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-border bg-surface">
      {/* 顶部 IDE 工具条 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-sidebar/70 px-3.5 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <Code2 className="h-4 w-4 text-brand shrink-0" />
          <span className="text-[13px] font-semibold text-fg truncate">{title}</span>
          {projectError && <Badge tone="danger">加载有误</Badge>}
        </div>

        <div className="flex items-center gap-1.5">
          {app && (
            <Button size="xs" variant="primary" onClick={() => setCustomModalOpen(true)}>
              <Sparkles className="h-3 w-3" />
              新建自定义页面
            </Button>
          )}
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              setCreateModal({ folder: false, parent: rootPrefix })
              setNewName('')
            }}
          >
            <FilePlus2 className="h-3 w-3" />
            新建文件
          </Button>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              setCreateModal({ folder: true, parent: rootPrefix })
              setNewName('')
            }}
          >
            <FolderPlus className="h-3 w-3" />
            新建目录
          </Button>
          <Button size="xs" variant="outline" onClick={() => void handleUpload()}>
            <Upload className="h-3 w-3" />
            上传
          </Button>
          <Button size="xs" variant="ghost" loading={treeLoading} onClick={() => void loadTree()}>
            <RefreshCw className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {projectError && (
        <div className="border-b border-danger/25 bg-danger/10 px-4 py-2 text-xs text-danger">
          项目检查提示：{projectError}
        </div>
      )}

      {/* 主分栏：文件树 + 编辑器 (+ 可选自定义页面实时预览) */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* 左侧文件树 */}
        <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-sidebar/40">
          <div className="p-2 border-b border-border">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-muted" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="过滤文件…"
                className="h-7 w-full rounded-md border border-border bg-bg pl-7 pr-2 text-xs text-fg placeholder:text-muted focus:border-brand focus:outline-none"
              />
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-1.5">
            {treeLoading && entries.length === 0 ? (
              <Spinner />
            ) : tree.length === 0 ? (
              <div className="py-8 text-center text-xs text-muted">暂无文件</div>
            ) : (
              tree.map((node) => renderNode(node))
            )}
          </div>
        </aside>

        {/* 右侧编辑区 */}
        <div className="flex flex-1 flex-col min-w-0 min-h-0">
          {/* 标签栏 */}
          {tabs.length > 0 && (
            <div className="flex items-center justify-between border-b border-border bg-sidebar/50 px-2">
              <div className="flex items-center overflow-x-auto">
                {tabs.map((tab) => {
                  const isActive = tab.path === activePath
                  const dirty = !tab.binary && !tab.large && tab.draft !== tab.original
                  const name = tab.path.split('/').pop() || tab.path
                  return (
                    <div
                      key={tab.path}
                      className={cn(
                        'group flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs transition-colors',
                        isActive
                          ? 'border-brand bg-bg text-fg font-medium'
                          : 'border-transparent text-muted hover:text-fg'
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => setActivePath(tab.path)}
                        className="flex items-center gap-1.5 cursor-pointer"
                      >
                        <span className="truncate max-w-[160px]">{name}</span>
                        {dirty && <span className="h-1.5 w-1.5 rounded-full bg-brand" />}
                      </button>
                      <button
                        type="button"
                        aria-label={`关闭 ${name}`}
                        onClick={() => {
                          const next = tabs.filter((t) => t.path !== tab.path)
                          setTabs(next)
                          if (activePath === tab.path) {
                            setActivePath(next[next.length - 1]?.path || null)
                          }
                        }}
                        className="rounded p-0.5 text-muted opacity-60 hover:opacity-100 hover:bg-surface-hover cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  )
                })}
              </div>

              {activeTab && !activeTab.binary && !activeTab.large && (
                <div className="flex items-center gap-1.5 py-1 pl-2">
                  {isCustomPageFile && (
                    <Button
                      size="xs"
                      variant={splitPreview ? 'secondary' : 'ghost'}
                      onClick={() => setSplitPreview((v) => !v)}
                    >
                      <Eye className="h-3 w-3" />
                      实时预览
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="primary"
                    loading={saving}
                    disabled={activeTab.draft === activeTab.original}
                    onClick={() => void handleSave()}
                  >
                    <Save className="h-3 w-3" />
                    保存 (Ctrl+S)
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* 编辑器正文 */}
          {!activeTab ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <EmptyState
                icon={<Code2 className="h-5 w-5" />}
                title="从左侧选择文件开始编辑"
                description="支持编辑软件的 Lua 业务代码（backend/main.lua）、策略配置（config/）以及沙箱化自定义页面（ui/pages/*.tsx | *.html），保存即在原实例动态生效。"
              />
            </div>
          ) : activeTab.loading ? (
            <Spinner label="读取文件…" />
          ) : activeTab.binary || activeTab.large ? (
            <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-muted">
              <div>
                <p className="text-sm font-medium text-fg">{activeTab.path}</p>
                <p className="mt-1">
                  {activeTab.large
                    ? '文件体积超过在线编辑阈值'
                    : `二进制文件（${formatBytes(activeTab.size)}），不支持纯文本编辑`}
                </p>
              </div>
            </div>
          ) : (
            <div className="flex flex-1 min-h-0 overflow-hidden">
              <div className={cn('h-full min-w-0', isCustomPageFile && splitPreview ? 'w-1/2 border-r border-border' : 'flex-1')}>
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

              {isCustomPageFile && splitPreview && app && (
                <div className="flex w-1/2 flex-col bg-sidebar/30 p-3 min-h-0">
                  <div className="mb-2 flex items-center justify-between text-[11px] text-muted">
                    <span className="inline-flex items-center gap-1 font-medium text-fg-secondary">
                      <Sparkles className="h-3 w-3 text-brand" />
                      沙箱实时预览（编辑即生效）
                    </span>
                  </div>
                  <div className="flex-1 min-h-0">
                    <CustomPageView
                      app={app}
                      pageMeta={parseCustomPageMeta(activeTab.path, activeTab.draft)}
                      overrideSource={activeTab.draft}
                      compact
                    />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 新建普通文件/目录 */}
      <Modal
        open={Boolean(createModal)}
        onClose={() => setCreateModal(null)}
        title={createModal?.folder ? '新建目录' : '新建文件'}
        description={`父目录：${createModal?.parent}`}
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateModal(null)}>
              取消
            </Button>
            <Button variant="primary" loading={creating} onClick={handleCreateEntry}>
              创建
            </Button>
          </>
        }
      >
        <form onSubmit={handleCreateEntry}>
          <Field label="名称" required>
            <Input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={createModal?.folder ? '例如 modules' : '例如 helper.lua'}
            />
          </Field>
        </form>
      </Modal>

      {/* 新建自定义页面向导 */}
      <Modal
        open={customModalOpen}
        onClose={() => setCustomModalOpen(false)}
        title="新建沙箱自定义页面"
        description="将自动在软件 ui/pages/ 目录下创建文件，并立即显示在软件侧栏中。"
        footer={
          <>
            <Button variant="outline" onClick={() => setCustomModalOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={creating} onClick={handleCreateCustomPage}>
              创建并打开编辑器
            </Button>
          </>
        }
      >
        <form onSubmit={handleCreateCustomPage} className="space-y-4">
          <Field label="页面标题" required>
            <Input
              autoFocus
              value={customForm.title}
              onChange={(e) => setCustomForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="例如：代理分销看板"
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="文件标识（英文/数字）" required>
              <Input
                value={customForm.filename}
                onChange={(e) => setCustomForm((f) => ({ ...f, filename: e.target.value }))}
                placeholder="sales-board"
              />
            </Field>
            <Field label="页面格式">
              <Select
                value={customForm.kind}
                onChange={(e) =>
                  setCustomForm((f) => ({ ...f, kind: e.target.value as 'tsx' | 'html' }))
                }
              >
                <option value="tsx">TSX 组件（支持 Hooks）</option>
                <option value="html">HTML + JS</option>
              </Select>
            </Field>
          </div>
          <Field
            label="替换内置页面（可选）"
            help="留空则在侧栏「自定义页面」分组新增独立页面；选择某内置页将优先展示本自定义页"
          >
            <Select
              value={customForm.replace}
              onChange={(e) => setCustomForm((f) => ({ ...f, replace: e.target.value }))}
            >
              <option value="">不替换（新增独立页面）</option>
              <option value="overview">替换「概览」页</option>
              <option value="licenses">替换「卡密管理」页</option>
              <option value="sessions">替换「在线会话」页</option>
              <option value="devices">替换「绑定设备」页</option>
            </Select>
          </Field>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return
          try {
            await deleteResourceEntry(getCallOptions(), scope, deleteTarget)
            setTabs((prev) => prev.filter((t) => t.path !== deleteTarget))
            if (activePath === deleteTarget) setActivePath(null)
            toast.success('已删除资源')
            setDeleteTarget(null)
            await loadTree()
            bumpCustomPageRevision()
          } catch (err) {
            toast.error(err instanceof ApiError ? err.message : '删除失败')
          }
        }}
        title="删除资源"
        description={`确认删除 ${deleteTarget}？受保护的入口文件无法删除。`}
        confirmLabel="删除"
        danger
      />
    </div>
  )
}
