import type { PermissionCapability, SoftwarePageMeta } from '@shared/types'

const UI_SUBDIR = 'ui/'
const PAGES_SUBDIR = 'ui/pages/'

const VALID_PERMS = new Set<string>([
  'licenses',
  'sessions',
  'settings',
  'resources',
  'software_manage',
  'licenses_or_sessions'
])

/**
 * 发现软件项目中 ui/pages/ 下的所有可运行页面文件：
 * - 顶层文件：ui/pages/<name>.{tsx,jsx}
 * - 目录入口：ui/pages/<dir>/index.{tsx,jsx}
 * 任意以下划线 `_` 开头的路径段视为私有辅助模块，不作为侧栏页面挂载。
 */
export function discoverSoftwarePagePaths(softwareId: string, entries: string[]): string[] {
  const prefix = `/resources/${softwareId}/${PAGES_SUBDIR}`
  return entries
    .filter((entry) => {
      if (!entry.startsWith(prefix) || entry.endsWith('/')) return false
      const rel = entry.slice(prefix.length)
      const segments = rel.split('/')
      if (segments.some((seg) => seg.startsWith('_'))) return false
      if (segments.length === 1) {
        return /\.(tsx|jsx)$/i.test(segments[0])
      }
      if (segments.length === 2) {
        return /^index\.(tsx|jsx)$/i.test(segments[1])
      }
      return false
    })
    .sort()
}

export function discoverUiModulePaths(softwareId: string, entries: string[]): string[] {
  const prefix = `/resources/${softwareId}/${UI_SUBDIR}`
  return entries
    .filter((entry) => {
      if (!entry.startsWith(prefix) || entry.endsWith('/')) return false
      return /\.(tsx|ts|jsx|js|json|css)$/i.test(entry)
    })
    .sort()
}

export function isSoftwarePageFile(softwareId: string, path: string): boolean {
  return discoverSoftwarePagePaths(softwareId, [path]).length > 0
}

export function isUiSourceFile(softwareId: string, path: string): boolean {
  const prefix = `/resources/${softwareId}/${UI_SUBDIR}`
  return path.startsWith(prefix) && /\.(tsx|ts|jsx|js|css|json)$/i.test(path)
}

export function toRelativeResourcePath(softwareId: string, fullPath: string): string {
  const prefix = `/resources/${softwareId}/`
  return fullPath.startsWith(prefix) ? fullPath.slice(prefix.length) : fullPath.replace(/^\/+/, '')
}

export function parseSoftwarePageMeta(
  softwareId: string,
  path: string,
  source: string
): SoftwarePageMeta {
  const prefix = `/resources/${softwareId}/${PAGES_SUBDIR}`
  const rel = path.startsWith(prefix) ? path.slice(prefix.length) : path.split('/').pop() || 'page'
  const slug = rel
    .replace(/\/index\.(tsx|jsx)$/i, '')
    .replace(/\.(tsx|jsx)$/i, '')

  const meta: Record<string, string> = {}
  const lines = source.split(/\r?\n/).slice(0, 24)
  for (const line of lines) {
    const match = line.match(
      /^\s*(?:\/\/|\/\*|\*)?\s*@(title|icon|order|perm|description)\s+(.+?)(?:\s*\*\/)?\s*$/i
    )
    if (match) {
      meta[match[1].toLowerCase()] = match[2].trim()
    }
  }

  const parsedOrder = meta.order !== undefined ? Number(meta.order) : NaN
  const order = Number.isFinite(parsedOrder) ? parsedOrder : 100
  const perm =
    meta.perm && VALID_PERMS.has(meta.perm)
      ? (meta.perm as PermissionCapability | 'licenses_or_sessions')
      : undefined

  return {
    id: `page:${slug}`,
    slug,
    path,
    title: meta.title || slug,
    icon: meta.icon || 'file-code',
    order,
    perm,
    description: meta.description
  }
}

export function sortSoftwarePages(pages: SoftwarePageMeta[]): SoftwarePageMeta[] {
  return [...pages].sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order
    return a.slug.localeCompare(b.slug)
  })
}

export function extractSoftwarePages(
  softwareId: string,
  entries: string[],
  files: Record<string, string>
): SoftwarePageMeta[] {
  const paths = discoverSoftwarePagePaths(softwareId, entries)
  const metas = paths.map((p) =>
    parseSoftwarePageMeta(softwareId, p, files[toRelativeResourcePath(softwareId, p)] || '')
  )
  return sortSoftwarePages(metas)
}

export interface SoftwareNavItem {
  id: 'resources' | 'diagnostics' | `page:${string}`
  label: string
  icon: string
  order: number
  kind: 'page' | 'tool'
  page?: SoftwarePageMeta
}

const HOST_TOOL_SPECS: Array<{
  id: 'resources' | 'diagnostics'
  label: string
  icon: string
  order: number
}> = [
  { id: 'resources', label: '资源管理器', icon: 'folder-code', order: 200 },
  { id: 'diagnostics', label: '运行诊断', icon: 'triangle-alert', order: 230 }
]

export function buildSoftwareNavItems(
  pages: SoftwarePageMeta[],
  includeHostTools: boolean
): SoftwareNavItem[] {
  const items: SoftwareNavItem[] = pages
    .filter((page) => page.slug !== 'settings')
    .map((page) => ({
      id: page.id as `page:${string}`,
      label: page.title,
      icon: page.icon,
      order: page.order,
      kind: 'page',
      page
    }))
  if (includeHostTools) {
    for (const tool of HOST_TOOL_SPECS) {
      items.push({
        id: tool.id,
        label: tool.label,
        icon: tool.icon,
        order: tool.order,
        kind: 'tool'
      })
    }
  }
  return items.sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order
    return a.id.localeCompare(b.id)
  })
}
