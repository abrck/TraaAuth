import React, { useMemo, useState } from 'react'
import {
  ArrowRight,
  Ban,
  Check,
  Copy,
  Plus,
  RefreshCw,
  Search,
  Trash2
} from 'lucide-react'
import { toast } from 'sonner'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Textarea,
  Toggle,
  cn
} from '@/components/ui/Primitives'
import { ConfirmDialog, Modal } from '@/components/ui/Overlay'
import {
  ApiError,
  createSoftware,
  deleteSoftware,
  toggleSoftwareEnabled
} from '@/lib/api'
import { copyText } from '@/lib/format'
import { useAppStore } from '@/store/useAppStore'
import type { SoftwareSummary } from '@shared/types'

export function SoftwareListPage() {
  const {
    apps,
    appsLoading,
    refreshApps,
    enterSoftware,
    updateAppSummary,
    removeAppSummary,
    getCallOptions
  } = useAppStore()

  const [query, setQuery] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createDesc, setCreateDesc] = useState('')
  const [createVerifyDevice, setCreateVerifyDevice] = useState(true)
  const [createFreeMode, setCreateFreeMode] = useState(false)
  const [creating, setCreating] = useState(false)

  const [pendingToggle, setPendingToggle] = useState<{ app: SoftwareSummary; enabled: boolean } | null>(null)
  const [pendingDelete, setPendingDelete] = useState<SoftwareSummary | null>(null)
  const [busyAction, setBusyAction] = useState(false)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return apps
    return apps.filter((item) => {
      const statusText = item.enabled ? '已启用' : '已停用'
      return (
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        statusText.includes(q) ||
        (item.settings?.description || '').toLowerCase().includes(q)
      )
    })
  }, [apps, query])

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!createName.trim()) {
      toast.error('请填写软件名称')
      return
    }
    setCreating(true)
    try {
      const created = await createSoftware(getCallOptions(), createName.trim(), {
        description: createDesc.trim() || undefined,
        verify_device: createVerifyDevice,
        free_mode: createFreeMode
      })
      toast.success(`已创建软件「${created.name}」`)
      setCreateOpen(false)
      setCreateName('')
      setCreateDesc('')
      setCreateVerifyDevice(true)
      setCreateFreeMode(false)
      await refreshApps()
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '创建软件失败')
    } finally {
      setCreating(false)
    }
  }

  const executeToggle = async (app: SoftwareSummary, enabled: boolean) => {
    setBusyAction(true)
    try {
      const updated = await toggleSoftwareEnabled(getCallOptions(), app, enabled)
      updateAppSummary(updated)
      toast.success(enabled ? '软件已启用' : '软件已停用')
      setPendingToggle(null)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '操作失败')
    } finally {
      setBusyAction(false)
    }
  }

  const executeDelete = async () => {
    if (!pendingDelete) return
    setBusyAction(true)
    try {
      await deleteSoftware(getCallOptions(), pendingDelete)
      removeAppSummary(pendingDelete.id)
      toast.success(`已删除软件「${pendingDelete.name}」`)
      setPendingDelete(null)
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : '删除失败')
    } finally {
      setBusyAction(false)
    }
  }

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="管理软件"
        description="选择一款软件进入独立工作区，或创建新软件获取独立工作台与 Lua 业务模板"
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              loading={appsLoading}
              onClick={() => void refreshApps().catch((e) => toast.error(e.message))}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新
            </Button>
            <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              新建软件
            </Button>
          </>
        }
      />

      {/* 搜索栏 */}
      <div className="mb-5 flex items-center justify-between gap-3">
        <div className="relative max-w-sm flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索软件名称、ID 或状态…"
            className="pl-8.5"
          />
        </div>
        <div className="text-xs text-muted">共 {filtered.length} 款软件</div>
      </div>

      {/* 软件网格 */}
      {filtered.length === 0 ? (
        <EmptyState
          title={apps.length === 0 ? '还没有软件' : '没有匹配的软件'}
          description={
            apps.length === 0
              ? '创建你的第一款软件，系统会自动生成独立的卡密、设备、会话与 Lua 业务项目。'
              : '尝试更换关键词，或清空搜索框查看全部软件。'
          }
          action={
            apps.length === 0 ? (
              <Button variant="primary" onClick={() => setCreateOpen(true)}>
                <Plus className="h-3.5 w-3.5" />
                新建软件
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((app) => (
            <Card
              key={app.id}
              className="group flex flex-col justify-between p-5 transition-all hover:border-border-strong hover:shadow-sm"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-[15px] font-semibold text-fg">{app.name}</h3>
                    <div className="mt-1 flex items-center gap-1.5">
                      <code className="truncate font-mono text-[11px] text-muted">{app.id}</code>
                      <button
                        type="button"
                        title="复制软件 ID"
                        aria-label="复制软件 ID"
                        onClick={async () => {
                          if (await copyText(app.id)) toast.success('已复制软件 ID')
                        }}
                        className="rounded p-0.5 text-muted opacity-0 group-hover:opacity-100 hover:bg-surface-hover hover:text-fg transition-all cursor-pointer"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  <Badge tone={app.enabled ? 'success' : 'default'} dot>
                    {app.enabled ? '已启用' : '已停用'}
                  </Badge>
                </div>

                {app.settings?.description ? (
                  <p className="mt-3 line-clamp-2 text-xs leading-relaxed text-fg-secondary">
                    {app.settings.description}
                  </p>
                ) : (
                  <p className="mt-3 text-xs text-muted/70">暂无软件描述</p>
                )}

                <div className="mt-3 flex flex-wrap gap-1.5">
                  <Badge tone={app.settings?.free_mode ? 'info' : 'default'}>
                    {app.settings?.free_mode ? '免费模式' : '卡密授权'}
                  </Badge>
                  <Badge tone="default">
                    {app.settings?.verify_device === false ? '不校验设备' : '校验设备'}
                  </Badge>
                </div>
              </div>

              <div className="mt-5 flex items-center justify-between border-t border-border pt-3.5">
                <div className="flex items-center gap-1">
                  {app.enabled ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => setPendingToggle({ app, enabled: false })}
                    >
                      <Ban className="h-3 w-3" />
                      停用
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => void executeToggle(app, true)}
                    >
                      <Check className="h-3 w-3" />
                      启用
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="xs"
                    className="text-muted hover:text-danger"
                    onClick={() => setPendingDelete(app)}
                  >
                    <Trash2 className="h-3 w-3" />
                    删除
                  </Button>
                </div>

                <Button
                  variant="primary"
                  size="xs"
                  onClick={() => enterSoftware(app.id)}
                  className={cn('px-3')}
                >
                  <span>进入软件</span>
                  <ArrowRight className="h-3 w-3" />
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* 新建软件弹窗 */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建软件"
        description="新软件将从当前模板复制独立的业务 Lua、默认配置与资源目录。"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button variant="primary" loading={creating} onClick={handleCreate}>
              创建软件
            </Button>
          </>
        }
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <Field label="软件名称" required help="1–64 个字符，不能包含斜杠、反斜杠或控制字符">
            <Input
              autoFocus
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              placeholder="例如：我的桌面工具"
            />
          </Field>
          <Field label="描述">
            <Textarea
              rows={3}
              value={createDesc}
              onChange={(e) => setCreateDesc(e.target.value)}
              placeholder="可选，最多 500 个字符"
            />
          </Field>
          <div className="space-y-3 rounded-xl border border-border bg-sidebar/50 p-3.5">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-xs font-medium text-fg">校验设备</div>
                <div className="text-[11px] text-muted">开启后登录需绑定设备并受设备上限控制</div>
              </div>
              <Toggle checked={createVerifyDevice} onChange={setCreateVerifyDevice} />
            </div>
            <div className="flex items-center justify-between gap-4 border-t border-border pt-3">
              <div>
                <div className="text-xs font-medium text-fg">免费模式</div>
                <div className="text-[11px] text-muted">跳过卡密校验与激活流程，仍保持联网会话</div>
              </div>
              <Toggle checked={createFreeMode} onChange={setCreateFreeMode} />
            </div>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(pendingToggle)}
        onClose={() => setPendingToggle(null)}
        onConfirm={() =>
          pendingToggle ? executeToggle(pendingToggle.app, pendingToggle.enabled) : undefined
        }
        title="停用软件"
        description={`停用「${pendingToggle?.app.name}」后将立即断开其所有在线会话，确认继续？`}
        confirmLabel="停用"
        danger
        loading={busyAction}
      />

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        onConfirm={executeDelete}
        title="删除软件"
        description={`删除「${pendingDelete?.name}」及其所有卡密与业务数据？此操作无法撤销。`}
        confirmLabel="永久删除"
        danger
        loading={busyAction}
      />
    </div>
  )
}
