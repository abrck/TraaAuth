import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError,
  buildApiUrl,
  buildQueryString,
  clearDiagnostics,
  deleteResourceEntry,
  deleteSoftware,
  editSoftware,
  fetchAppFiles,
  fetchServerLogs,
  fetchSigningKey,
  invokeSoftwareAction,
  listDiagnostics,
  listSecurityAudit,
  managementPortFromUrl,
  normalizeServerUrl,
  readResourceFile,
  saveResourceFile,
  saveSystemBrand,
  updateAdmin
} from './api'
import { buildCsv, csvEscapeCell, maskSecret } from './format'
import {
  buildSandboxBootShell,
  buildSoftwareNavItems,
  compileUiBundle,
  discoverSoftwarePagePaths,
  discoverUiModulePaths,
  parseSoftwarePageMeta,
  sortSoftwarePages
} from './sandbox'
import { canSeeSoftwarePage, useAppStore } from '@/store/useAppStore'
import type { HttpRequestOptions, HttpResponsePayload } from '@shared/types'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('URL 与格式化工具', () => {
  it('规范化管理地址并提取本机端口', () => {
    expect(normalizeServerUrl('admin.example.com/')).toBe('https://admin.example.com')
    expect(normalizeServerUrl('http://127.0.0.1:8080///')).toBe('http://127.0.0.1:8080')
    expect(managementPortFromUrl('http://127.0.0.1:8080')).toBe(8080)
    expect(managementPortFromUrl('https://admin.example.com')).toBeUndefined()
    expect(buildQueryString({ a: '1', b: true, c: undefined, d: '' })).toBe('?a=1&b=1')
    expect(buildApiUrl('http://127.0.0.1:8080/', '/api/apps', { revision: 3 })).toBe(
      'http://127.0.0.1:8080/api/apps?revision=3'
    )
  })

  it('CSV 导出防公式注入并与服务端对称', () => {
    expect(csvEscapeCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)")
    expect(csvEscapeCell("'already")).toBe("''already")
    expect(csvEscapeCell('hello,world')).toBe('"hello,world"')
    expect(buildCsv(['卡密'], [['=1+1']])).toContain("'=1+1")
    expect(maskSecret('ABCDEFGH1234')).toBe('•••• 1234')
  })
})

describe('v2 REST API 协议映射', () => {
  function mockDesktopHttp(
    handler: (opts: HttpRequestOptions) => HttpResponsePayload
  ): HttpRequestOptions[] {
    const calls: HttpRequestOptions[] = []
    vi.stubGlobal('window', {
      traaHost: {
        httpRequest: vi.fn(async (opts: HttpRequestOptions) => {
          calls.push(opts)
          return handler(opts)
        })
      }
    })
    return calls
  }

  it('软件、文件、诊断与系统接口全部走 RESTful 路径', async () => {
    const calls = mockDesktopHttp(() => ({
      ok: true,
      status: 200,
      body: JSON.stringify({ protocol: 'traaauth/2', data: { ok: true, items: [] } })
    }))

    const opts = { serverUrl: 'http://127.0.0.1:8080', token: 'tok-1' }
    const app = { id: 'app-1', revision: 7 }

    await saveSystemBrand(opts, 'NewBrand')
    await fetchServerLogs(opts, { after: 10 })
    await fetchSigningKey(opts)
    await updateAdmin(opts, 'alice', { enabled: false })
    await editSoftware(opts, app, 'Demo', { register_policy: 'open' })
    await deleteSoftware(opts, app)
    await fetchAppFiles(opts, 'app-1', { index_only: true })
    await readResourceFile(opts, 'app-1', '/resources/app-1/config.lua')
    await saveResourceFile(opts, 'app-1', '/resources/app-1/config.lua', 'old', 'new')
    await deleteResourceEntry(opts, 'app-1', '/resources/app-1/tmp.txt')
    await listDiagnostics(opts, app)
    await clearDiagnostics(opts, 'app-1')
    await invokeSoftwareAction(opts, app, 'dashboard', { range: '7d' })
    await listSecurityAudit(opts, { category: 'auth', after: 5 })

    expect(calls.every((c) => c.headers?.Authorization === 'Bearer tok-1')).toBe(true)

    expect(calls[0]).toMatchObject({ method: 'PUT', url: 'http://127.0.0.1:8080/api/system/settings' })
    expect(calls[1]).toMatchObject({ method: 'GET', url: 'http://127.0.0.1:8080/api/system/logs?after=10' })
    expect(calls[2]).toMatchObject({ method: 'GET', url: 'http://127.0.0.1:8080/api/system/signing-key' })
    expect(calls[3]).toMatchObject({ method: 'PUT', url: 'http://127.0.0.1:8080/api/system/admins/alice' })
    expect(calls[4]).toMatchObject({ method: 'PUT', url: 'http://127.0.0.1:8080/api/apps/app-1' })
    expect(calls[5]).toMatchObject({ method: 'DELETE', url: 'http://127.0.0.1:8080/api/apps/app-1?revision=7' })
    expect(calls[6]).toMatchObject({ method: 'GET', url: 'http://127.0.0.1:8080/api/apps/app-1/files?index_only=1' })
    expect(calls[7]).toMatchObject({
      method: 'GET',
      url: 'http://127.0.0.1:8080/api/apps/app-1/files/content?path=%2Fresources%2Fapp-1%2Fconfig.lua'
    })
    expect(calls[8]).toMatchObject({ method: 'PUT', url: 'http://127.0.0.1:8080/api/apps/app-1/files/content' })
    expect(calls[9]).toMatchObject({
      method: 'DELETE',
      url: 'http://127.0.0.1:8080/api/apps/app-1/files?path=%2Fresources%2Fapp-1%2Ftmp.txt'
    })
    expect(calls[10]).toMatchObject({
      method: 'GET',
      url: 'http://127.0.0.1:8080/api/apps/app-1/diagnostics?revision=7'
    })
    expect(calls[11]).toMatchObject({
      method: 'DELETE',
      url: 'http://127.0.0.1:8080/api/apps/app-1/diagnostics'
    })
    expect(calls[12]).toMatchObject({
      method: 'POST',
      url: 'http://127.0.0.1:8080/api/apps/app-1/invoke/dashboard',
      headers: expect.objectContaining({ 'X-TraaAuth-Revision': '7' })
    })
    expect(calls[13]).toMatchObject({
      method: 'GET',
      url: 'http://127.0.0.1:8080/api/system/audit?category=auth&after=5'
    })
  })

  it('401 响应自动触发 onUnauthorized 回调并抛出 ApiError', async () => {
    mockDesktopHttp(() => ({
      ok: false,
      status: 401,
      body: JSON.stringify({ error: '登录已失效' })
    }))
    const onUnauthorized = vi.fn()
    await expect(
      fetchSigningKey({ serverUrl: 'http://127.0.0.1:8080', token: 'expired', onUnauthorized })
    ).rejects.toThrow(ApiError)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })
})

describe('项目化可编辑页面与多文件 React 沙箱', () => {
  it('发现 ui/pages/ 下的顶层页面与目录入口，忽略下划线私有模块', () => {
    const id = '11111111-1111-1111-1111-111111111111'
    const found = discoverSoftwarePagePaths(id, [
      `/resources/${id}/ui/pages/README.md`,
      `/resources/${id}/ui/pages/`,
      `/resources/${id}/ui/pages/overview.tsx`,
      `/resources/${id}/ui/pages/report.html`,
      `/resources/${id}/ui/pages/vip/index.tsx`,
      `/resources/${id}/ui/pages/_shared/helper.tsx`,
      `/resources/${id}/ui/pages/_draft.tsx`
    ])
    expect(found).toEqual([
      `/resources/${id}/ui/pages/overview.tsx`,
      `/resources/${id}/ui/pages/vip/index.tsx`
    ])

    const modules = discoverUiModulePaths(id, [
      `/resources/${id}/ui/pages/report.html`,
      `/resources/${id}/ui/pages/overview.tsx`,
      `/resources/${id}/ui/lib/format.ts`,
      `/resources/${id}/ui/styles/main.css`,
      `/resources/${id}/ui/data.json`,
      `/resources/${id}/ui/pages/README.md`,
      `/resources/${id}/backend/main.lua`
    ])
    expect(modules).toEqual([
      `/resources/${id}/ui/data.json`,
      `/resources/${id}/ui/lib/format.ts`,
      `/resources/${id}/ui/pages/overview.tsx`,
      `/resources/${id}/ui/styles/main.css`
    ])
  })

  it('解析页面元数据并按 @order 排序', () => {
    const id = 'app-1'
    const a = parseSoftwarePageMeta(
      id,
      `/resources/${id}/ui/pages/licenses.tsx`,
      '// @title 卡密管理\n// @icon key-round\n// @order 20\n// @perm licenses\nexport default function P(){return null}'
    )
    const b = parseSoftwarePageMeta(
      id,
      `/resources/${id}/ui/pages/overview.tsx`,
      '// @title 概览\n// @icon layout-dashboard\n// @order 10\nexport default function P(){return null}'
    )
    const sorted = sortSoftwarePages([a, b])
    expect(sorted.map((x) => x.id)).toEqual(['page:overview', 'page:licenses'])
    expect(sorted[1].perm).toBe('licenses')
    expect(sorted[0].icon).toBe('layout-dashboard')

    const templateRoot = path.resolve(__dirname, '../../../../../server/templates/ui/pages')
    const templatePages = [
      'overview',
      'licenses',
      'users',
      'devices',
      'vars'
    ].map((slug) =>
      parseSoftwarePageMeta(
        id,
        `/resources/${id}/ui/pages/${slug}.tsx`,
        fs.readFileSync(path.join(templateRoot, `${slug}.tsx`), 'utf8')
      )
    )
    const usersPage = templatePages.find((p) => p.slug === 'users')!
    const owner = { id: 'u1', username: 'admin', role: 'owner' as const, enabled: true }
    expect(canSeeSoftwarePage(owner, usersPage.perm)).toBe(true)
    expect(
      canSeeSoftwarePage(
        { id: 'u2', username: 'guest', role: 'admin', enabled: true },
        usersPage.perm
      )
    ).toBe(false)

    const customPage = parseSoftwarePageMeta(
      id,
      `/resources/${id}/ui/pages/custom.tsx`,
      '// @title 扩展页\nexport default function C(){return null}'
    )
    const nav = buildSoftwareNavItems(sortSoftwarePages([...templatePages, customPage]), true)
    expect(nav.map((x) => x.id)).toEqual([
      'page:overview',
      'page:licenses',
      'page:users',
      'page:devices',
      'page:vars',
      'page:custom',
      'resources',
      'diagnostics'
    ])
  })

  it('真实编译 server/templates/ui/ 全部 5 个业务页面，且兄弟文件错误不牵连其他页面', () => {
    const uiRoot = path.resolve(__dirname, '../../../../../server/templates/ui')
    const filesMap: Record<string, string> = {}
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(abs)
        else if (/\.(tsx|ts|jsx|js|css|json)$/i.test(entry.name)) {
          const rel = `ui/${path.relative(uiRoot, abs).replace(/\\/g, '/')}`
          filesMap[rel] = fs.readFileSync(abs, 'utf8')
        }
      }
    }
    walk(uiRoot)

    filesMap['ui/pages/broken_draft.tsx'] = 'export default function Broken( { return <div'
    filesMap['ui/pages/minimal.tsx'] = 'export default function Minimal() { return <div>ok</div> }'
    filesMap['ui/lib/unused.ts'] = 'export const unused = 1'

    for (const page of [
      'ui/pages/overview.tsx',
      'ui/pages/licenses.tsx',
      'ui/pages/users.tsx',
      'ui/pages/devices.tsx',
      'ui/pages/vars.tsx'
    ]) {
      const res = compileUiBundle(page, filesMap, 1)
      expect(res.compileError, `${page} 编译失败`).toBeUndefined()
      expect(res.code).toContain('__TRAA_MOUNT_ENTRY__')
      expect(res.code).not.toContain('ui/lib/unused.ts')
      expect(res.code).not.toContain('broken_draft.tsx')
    }

    const minimal = compileUiBundle('ui/pages/minimal.tsx', filesMap, 1)
    expect(minimal.compileError).toBeUndefined()
    expect(minimal.code).not.toContain('ui/lib/format.ts')
    expect(minimal.code).not.toContain('ui/lib/unused.ts')

    const broken = compileUiBundle('ui/pages/broken_draft.tsx', filesMap, 2)
    expect(broken.compileError).toBeTruthy()

    const shell = buildSandboxBootShell('ch-1', true)
    expect(shell).toContain('sandbox-root')
    expect(shell).toContain('ch-1')
  })
})

describe('工作台前进/后退导航历史与侧栏手风琴', () => {
  it('支持手风琴单软件展开、系统视图历史、后退前进与删除软件清理', () => {
    const store = useAppStore.getState()
    useAppStore.setState({
      currentUser: { id: 'u1', username: 'admin', role: 'owner', enabled: true },
      apps: [
        { id: 'sw-1', name: 'A', enabled: true, revision: 1, settings: {} },
        { id: 'sw-2', name: 'B', enabled: true, revision: 1, settings: {} }
      ],
      activeSoftwareId: 'sw-1',
      expandedSoftwareIds: ['sw-1'],
      softwarePage: 'page:overview',
      navHistory: [{ activeSoftwareId: 'sw-1', softwarePage: 'page:overview' }],
      navIndex: 0
    })

    store.setSoftwarePage('page:licenses')
    store.setSoftwarePage('resources')
    store.enterSoftware('sw-2', 'page:devices')
    expect(useAppStore.getState().expandedSoftwareIds).toEqual(['sw-2'])

    store.setSoftwarePage('system:logs')
    expect(useAppStore.getState().softwarePage).toBe('system:logs')
    expect(useAppStore.getState().navIndex).toBe(4)

    store.navigateBack()
    expect(useAppStore.getState().activeSoftwareId).toBe('sw-2')
    expect(useAppStore.getState().softwarePage).toBe('page:devices')

    store.navigateBack()
    expect(useAppStore.getState().activeSoftwareId).toBe('sw-1')
    expect(useAppStore.getState().softwarePage).toBe('resources')
    expect(useAppStore.getState().expandedSoftwareIds).toEqual(['sw-1'])

    store.navigateBack()
    expect(useAppStore.getState().softwarePage).toBe('page:licenses')

    store.navigateForward()
    expect(useAppStore.getState().softwarePage).toBe('resources')

    store.setSoftwarePage('page:settings')
    expect(useAppStore.getState().navHistory).toHaveLength(4)
    expect(useAppStore.getState().navIndex).toBe(3)

    store.toggleSoftwareExpanded('sw-2')
    expect(useAppStore.getState().expandedSoftwareIds).toEqual(['sw-2'])
    store.toggleSoftwareExpanded('sw-2')
    expect(useAppStore.getState().expandedSoftwareIds).toEqual([])

    store.openSoftwareSettings('sw-1')
    expect(useAppStore.getState().softwareSettingsTargetId).toBe('sw-1')

    store.removeAppSummary('sw-1')
    expect(useAppStore.getState().softwareSettingsTargetId).toBeNull()
    expect(useAppStore.getState().navHistory.every((e) => e.activeSoftwareId !== 'sw-1')).toBe(true)
  })
})
