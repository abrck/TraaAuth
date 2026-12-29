import { describe, expect, it } from 'vitest'
import { managementPortFromUrl, normalizeServerUrl } from './api'
import { buildCsv, csvEscapeCell, maskSecret } from './format'
import { splitImportContent } from './importBatch'
import {
  buildSandboxDocument,
  compileCustomTsx,
  createCustomPageTemplate,
  discoverCustomPagePaths,
  parseCustomPageMeta
} from './customPages'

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

describe('卡密分批导入切片器', () => {
  it('CSV 超过 24 KiB 时保留表头并自动分批', () => {
    const header = 'key,note'
    const rows = Array.from({ length: 1200 }, (_, i) => `KEY-${String(i).padStart(6, '0')},测试备注-${i}`)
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

describe('沙箱化自定义页面（方案 1）', () => {
  it('仅发现软件 ui/pages/ 下的 tsx/jsx/html 文件', () => {
    const id = '11111111-1111-1111-1111-111111111111'
    const found = discoverCustomPagePaths(id, [
      `/resources/${id}/ui/pages/README.md`,
      `/resources/${id}/ui/pages/`,
      `/resources/${id}/ui/pages/board.tsx`,
      `/resources/${id}/ui/pages/report.html`,
      `/resources/${id}/ui/pages/notes.md`,
      `/resources/${id}/ui/pages/sub/nested.tsx`
    ])
    expect(found).toEqual([
      `/resources/${id}/ui/pages/board.tsx`,
      `/resources/${id}/ui/pages/report.html`
    ])
  })

  it('解析自定义页面元数据并毫秒编译 TSX 到隔离沙箱文档', () => {
    const tpl = createCustomPageTemplate('tsx', '代理看板', 'overview')
    const meta = parseCustomPageMeta('/resources/abc/ui/pages/sales.tsx', tpl)
    expect(meta.title).toBe('代理看板')
    expect(meta.replace).toBe('overview')
    expect(meta.kind).toBe('tsx')

    const compiled = compileCustomTsx(tpl)
    expect(compiled.error).toBeUndefined()
    expect(compiled.code).toContain('h(')

    const doc = buildSandboxDocument(
      meta,
      tpl,
      {
        mode: 'dark',
        bg: '#0c0e12',
        surface: '#141820',
        surfaceHover: '#1b202b',
        border: 'rgba(255,255,255,0.08)',
        fg: '#f1f5f9',
        muted: '#8b95a5',
        brand: '#129fb2'
      },
      'ch-test'
    )
    expect(doc.compileError).toBeUndefined()
    expect(doc.html).toContain('window.traa')
    expect(doc.html).toContain('ch-test')
  })
})
