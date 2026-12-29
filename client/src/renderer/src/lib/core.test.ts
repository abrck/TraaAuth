import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { managementPortFromUrl, normalizeServerUrl } from './api'
import { buildCsv, csvEscapeCell, maskSecret } from './format'
import { useAppStore } from '@/store/useAppStore'
import {
  buildHtmlPageDocument,
  buildSandboxBootShell,
  buildSoftwareNavItems,
  compileTsxModule,
  compileUiBundle,
  discoverSoftwarePagePaths,
  discoverUiModulePaths,
  parseSoftwarePageMeta,
  sortSoftwarePages
} from './softwarePages'

function loadTemplateImportBatch(): { splitImportContent: (raw: string) => string[] } {
  const filePath = path.resolve(__dirname, '../../../../../server/templates/ui/lib/importBatch.ts')
  const source = fs.readFileSync(filePath, 'utf8')
  const compiled = compileTsxModule(source)
  if (compiled.error || !compiled.code) {
    throw new Error(compiled.error || 'compile failed')
  }
  const mod: { exports: Record<string, unknown> } = { exports: {} }
  const fn = new Function('require', 'module', 'exports', compiled.code)
  fn(() => ({}), mod, mod.exports)
  return mod.exports as { splitImportContent: (raw: string) => string[] }
}

describe('URL 与格式化工具', () => {
  it('规范化管理地址并提取本机端口', () => {
    expect(normalizeServerUrl('admin.example.com/')).toBe('https://admin.example.com')
    expect(normalizeServerUrl('http://127.0.0.1:8080///')).toBe('http://127.0.0.1:8080')
    expect(managementPortFromUrl('http://127.0.0.1:8080')).toBe(8080)
    expect(managementPortFromUrl('https://admin.example.com')).toBeUndefined()
  })

  it('CSV 导出防公式注入并与服务端对称', () => {
    expect(csvEscapeCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)")
    expect(csvEscapeCell("'already")).toBe("''already")
    expect(csvEscapeCell('hello,world')).toBe('"hello,world"')
    expect(buildCsv(['卡密'], [['=1+1']])).toContain("'=1+1")
    expect(maskSecret('ABCDEFGH1234')).toBe('•••• 1234')
  })
})

describe('模板卡密分批导入切片器', () => {
  const { splitImportContent } = loadTemplateImportBatch()
  it('CSV 超过 24 KiB 时保留表头并自动分批', () => {
    const header = 'key,note'
    const rows = Array.from(
      { length: 1200 },
      (_, i) => `KEY-${String(i).padStart(6, '0')},测试备注-${i}`
    )
    const batches = splitImportContent([header, ...rows].join('\n'))
    expect(batches.length).toBeGreaterThan(1)
    for (const batch of batches) {
      expect(batch.startsWith('key,note\n')).toBe(true)
      expect(new TextEncoder().encode(batch).length).toBeLessThanOrEqual(24 * 1024)
    }
  })

  it('JSON 对象分批时保留顶层默认参数', () => {
    const payload = {
      hours: 720,
      max_devices: 2,
      items: Array.from({ length: 1100 }, (_, i) => ({ key: `J-${i}` }))
    }
    const batches = splitImportContent(JSON.stringify(payload))
    expect(batches.length).toBeGreaterThan(1)
    const first = JSON.parse(batches[0])
    expect(first.hours).toBe(720)
    expect(first.max_devices).toBe(2)
    expect(first.items.length).toBeLessThanOrEqual(1000)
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
      `/resources/${id}/ui/pages/report.html`,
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
      `/resources/${id}/ui/pages/report.html`,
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

    // 校验模板全部页面与宿主工具统一重排后的顺序：核心业务 -> 自定义页面 -> 资源/数据/记录/诊断 -> 软件设置
    const templateRoot = path.resolve(__dirname, '../../../../../server/templates/ui/pages')
    const templatePages = ['overview', 'licenses', 'sessions', 'devices', 'audit', 'settings'].map(
      (slug) =>
        parseSoftwarePageMeta(
          id,
          `/resources/${id}/ui/pages/${slug}.tsx`,
          fs.readFileSync(path.join(templateRoot, `${slug}.tsx`), 'utf8')
        )
    )
    const customPage = parseSoftwarePageMeta(
      id,
      `/resources/${id}/ui/pages/custom.tsx`,
      '// @title 扩展页\nexport default function C(){return null}'
    )
    const nav = buildSoftwareNavItems(sortSoftwarePages([...templatePages, customPage]), true)
    expect(nav.map((x) => x.id)).toEqual([
      'page:overview',
      'page:licenses',
      'page:sessions',
      'page:devices',
      'page:custom',
      'resources',
      'data',
      'page:audit',
      'diagnostics',
      'page:settings'
    ])
  })

  it('真实编译 server/templates/ui/ 全部 6 个业务页面，且兄弟文件错误不牵连其他页面', () => {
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

    // 注入一个带语法错误的无关草稿文件，不应阻断正常页面编译
    filesMap['ui/pages/broken_draft.tsx'] = 'export default function Broken( { return <div'
    filesMap['ui/lib/unused.ts'] = 'export const unused = 1'

    for (const page of [
      'ui/pages/overview.tsx',
      'ui/pages/licenses.tsx',
      'ui/pages/sessions.tsx',
      'ui/pages/devices.tsx',
      'ui/pages/audit.tsx',
      'ui/pages/settings.tsx'
    ]) {
      const res = compileUiBundle(page, filesMap, 1)
      expect(res.compileError, `${page} 编译失败`).toBeUndefined()
      expect(res.code).toContain('__TRAA_MOUNT_ENTRY__')
      if (page === 'ui/pages/settings.tsx') {
        expect(res.code).not.toContain('ui/lib/format.ts')
      } else {
        expect(res.code).toContain('ui/lib/format.ts')
      }
      expect(res.code).not.toContain('ui/lib/unused.ts')
      expect(res.code).not.toContain('broken_draft.tsx')
    }

    const broken = compileUiBundle('ui/pages/broken_draft.tsx', filesMap, 2)
    expect(broken.compileError).toBeTruthy()

    const shell = buildSandboxBootShell('ch-1', true)
    expect(shell).toContain('sandbox-root')
    expect(shell).toContain('ch-1')

    const htmlDoc = buildHtmlPageDocument('<h1>Hello</h1>', 'ch-html', false, {
      software: { id: 'sw-1', name: 'Demo' },
      permissions: { canManageResources: true },
      filters: { key: 'initial-key' },
      serverUrl: 'http://127.0.0.1:8080',
      managementPort: 8080
    })
    expect(htmlDoc).toContain('window.traa')
    expect(htmlDoc).toContain('sandbox-ready')
    expect(htmlDoc).toContain('context-update')
    expect(htmlDoc).toContain('setFilter')
    expect(htmlDoc).toContain('onSoftwareChange')
    expect(htmlDoc).toContain('deleteSoftware')
    expect(htmlDoc).toContain('initial-key')
  })
})

describe('工作台前进/后退导航历史', () => {
  it('支持后退、前进、分支截断与删除软件时清理历史', () => {
    const store = useAppStore.getState()
    useAppStore.setState({
      apps: [
        { id: 'sw-1', name: 'A', enabled: true, revision: 1, settings: {} },
        { id: 'sw-2', name: 'B', enabled: true, revision: 1, settings: {} }
      ],
      activeSoftwareId: 'sw-1',
      softwarePage: 'page:overview',
      navHistory: [{ activeSoftwareId: 'sw-1', softwarePage: 'page:overview' }],
      navIndex: 0
    })

    store.setSoftwarePage('page:licenses')
    store.setSoftwarePage('resources')
    store.enterSoftware('sw-2', 'page:devices')

    expect(useAppStore.getState().navIndex).toBe(3)
    store.navigateBack()
    expect(useAppStore.getState().activeSoftwareId).toBe('sw-1')
    expect(useAppStore.getState().softwarePage).toBe('resources')

    store.navigateBack()
    expect(useAppStore.getState().softwarePage).toBe('page:licenses')

    store.navigateForward()
    expect(useAppStore.getState().softwarePage).toBe('resources')

    // 新跳转截断前进分支
    store.setSoftwarePage('page:settings')
    expect(useAppStore.getState().navHistory).toHaveLength(4)
    expect(useAppStore.getState().navIndex).toBe(3)

    // 删除 sw-1 后历史中不再残留 sw-1
    store.removeAppSummary('sw-1')
    expect(
      useAppStore.getState().navHistory.every((e) => e.activeSoftwareId !== 'sw-1')
    ).toBe(true)
  })
})
