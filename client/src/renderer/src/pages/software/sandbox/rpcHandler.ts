import { toast } from 'sonner'
import { getHost } from '@/host'
import {
  deleteSoftware,
  editSoftware,
  fetchSigningKey,
  invokeSoftwareAction,
  readResourceFile,
  toggleSoftwareEnabled,
  type ApiCallOptions
} from '@/lib/api'
import { copyText } from '@/lib/format'
import { hasPermission, type WorkspacePageId } from '@/store/useAppStore'
import type { AdminUser, SoftwarePageMeta, SoftwareSettings, SoftwareSummary } from '@shared/types'

export interface ConfirmRequest {
  title: string
  description: string
  destructive?: boolean
}

export interface SandboxRpcContext {
  app: SoftwareSummary
  pageMeta: SoftwarePageMeta
  currentUser: AdminUser | null
  getCallOptions: () => ApiCallOptions
  askConfirm: (req: ConfirmRequest) => Promise<boolean>
  updateAppSummary: (app: SoftwareSummary) => void
  removeAppSummary: (id: string) => void
  setSoftwarePage: (page: WorkspacePageId, filters?: Record<string, string>) => void
  setPageFilter: (page: string, key: string, value: string) => void
  openResourceAt: (path: string, line?: number) => void
  openSoftwareSettings: (softwareId: string) => void
}

export async function handleSandboxRpc(
  method: string,
  params: Record<string, unknown>,
  ctx: SandboxRpcContext
): Promise<{ result?: unknown; error?: string }> {
  const { app, pageMeta, currentUser, getCallOptions } = ctx

  switch (method) {
    case 'get_software':
      return { result: app }

    case 'invoke': {
      const action = String(params.action || '')
      const input =
        params.input && typeof params.input === 'object'
          ? (params.input as Record<string, unknown>)
          : {}
      return { result: await invokeSoftwareAction(getCallOptions(), app, action, input) }
    }

    case 'read_resource': {
      const relPath = String(params.path || '')
      const fullPath = relPath.startsWith(`/resources/${app.id}/`)
        ? relPath
        : `/resources/${app.id}/${relPath.replace(/^\/+/, '')}`
      return { result: await readResourceFile(getCallOptions(), app.id, fullPath) }
    }

    case 'edit_software': {
      if (!hasPermission(currentUser, 'settings')) {
        return { error: '当前账号没有修改软件设置权限' }
      }
      const nextName = String(params.name || app.name)
      const patch = (params.settings || {}) as SoftwareSettings
      const ok = await ctx.askConfirm({
        title: '确认修改软件设置',
        description: `页面请求将软件「${app.name}」更新为「${nextName}」。`
      })
      if (!ok) return { error: '已取消操作' }
      const updated = await editSoftware(getCallOptions(), app, nextName, patch)
      ctx.updateAppSummary(updated)
      return { result: updated }
    }

    case 'toggle_enabled': {
      if (!hasPermission(currentUser, 'settings')) {
        return { error: '当前账号没有启停软件权限' }
      }
      const nextEnabled = Boolean(params.enabled)
      const ok = await ctx.askConfirm({
        title: nextEnabled ? '确认启用软件' : '确认停用软件',
        description: `页面请求${nextEnabled ? '启用' : '停用'}软件「${app.name}」。`
      })
      if (!ok) return { error: '已取消操作' }
      const updated = await toggleSoftwareEnabled(getCallOptions(), app, nextEnabled)
      ctx.updateAppSummary(updated)
      return { result: updated }
    }

    case 'delete_software': {
      if (!hasPermission(currentUser, 'software_manage')) {
        return { error: '当前账号没有删除软件权限' }
      }
      const ok = await ctx.askConfirm({
        title: '确认删除软件',
        description: `页面请求永久删除软件「${app.name}」及其全部业务数据。`,
        destructive: true
      })
      if (!ok) return { error: '已取消操作' }
      await deleteSoftware(getCallOptions(), app)
      ctx.removeAppSummary(app.id)
      return { result: true }
    }

    case 'signing_key':
      return { result: await fetchSigningKey(getCallOptions()) }

    case 'save_file':
      return {
        result: await getHost().files.saveFile({
          defaultName: String(params.defaultName || 'export.txt'),
          content: String(params.content || ''),
          base64: Boolean(params.base64)
        })
      }

    case 'open_file':
      return {
        result: await getHost().files.openFile({
          binary: Boolean(params.binary),
          maxBytes: typeof params.maxBytes === 'number' ? params.maxBytes : undefined,
          filters: Array.isArray(params.filters)
            ? (params.filters as Array<{ name: string; extensions: string[] }>)
            : undefined
        })
      }

    case 'toast': {
      const message = String(params.message || '')
      const tone = String(params.tone || 'info')
      if (tone === 'success') toast.success(message)
      else if (tone === 'error') toast.error(message)
      else if (tone === 'warning') toast.warning(message)
      else toast(message)
      return { result: true }
    }

    case 'navigate': {
      const rawPage = String(params.page || '')
      const filters =
        params.filters && typeof params.filters === 'object'
          ? (params.filters as Record<string, string>)
          : undefined
      if (rawPage === 'settings' || rawPage === 'page:settings') {
        if (!hasPermission(currentUser, 'settings')) {
          return { error: '当前账号没有修改软件设置权限' }
        }
        ctx.openSoftwareSettings(app.id)
        return { result: true }
      }
      if (rawPage === 'resources' || rawPage === 'diagnostics') {
        if (!hasPermission(currentUser, 'resources')) {
          return { error: '当前账号没有资源管理权限' }
        }
      }
      if (rawPage) {
        const target: WorkspacePageId =
          rawPage === 'resources' || rawPage === 'diagnostics' || rawPage.startsWith('page:')
            ? (rawPage as WorkspacePageId)
            : (`page:${rawPage}` as WorkspacePageId)
        ctx.setSoftwarePage(target, filters)
      }
      return { result: true }
    }

    case 'set_filter':
      ctx.setPageFilter(pageMeta.id, String(params.key || ''), String(params.value || ''))
      return { result: true }

    case 'open_source': {
      if (!hasPermission(currentUser, 'resources')) {
        return { error: '当前账号没有资源管理权限' }
      }
      const rawPath = String(params.path || pageMeta.path)
      const prefix = `/resources/${app.id}/`
      let fullPath = ''
      if (rawPath.startsWith(prefix)) {
        fullPath = rawPath
      } else if (!rawPath.startsWith('/')) {
        fullPath = `${prefix}${rawPath.replace(/^\/+/, '')}`
      }
      if (!fullPath) {
        return { error: '禁止打开其他软件的资源文件' }
      }
      ctx.openResourceAt(fullPath, typeof params.line === 'number' ? params.line : undefined)
      return { result: true }
    }

    case 'copy':
      return { result: await copyText(String(params.text || '')) }

    default:
      return { error: `沙箱不支持的操作：${method}` }
  }
}
