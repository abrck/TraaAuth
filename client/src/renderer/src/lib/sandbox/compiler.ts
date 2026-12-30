import { transform } from 'sucrase'
import sandboxRuntimeJs from '@/generated/sandbox/sandbox-runtime.js?raw'
import sandboxRuntimeCss from '@/generated/sandbox/sandbox-runtime.css?raw'

export function escapeScriptClose(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script')
}

export function getSandboxRuntimeCss(): string {
  return sandboxRuntimeCss
}

export function compileTsxModule(source: string): { code?: string; error?: string } {
  try {
    const result = transform(source, {
      transforms: ['typescript', 'jsx', 'imports'],
      jsxRuntime: 'classic',
      jsxPragma: 'React.createElement',
      jsxFragmentPragma: 'React.Fragment',
      production: true
    })
    return { code: result.code }
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : '编译页面代码失败'
    }
  }
}

/**
 * 构建持久化的 React 19 + shadcn/ui 隔离沙箱引导文档（每个软件启动一次，切换页面或保存热刷新 < 5ms）。
 * 严格保持 sandbox="allow-scripts allow-forms"（无 allow-same-origin、无 Cookie/凭据/Node IPC）。
 */
export function buildSandboxBootShell(channelId: string, dark: boolean): string {
  return `<!doctype html>
<html class="${dark ? 'dark' : ''}">
  <head>
    <meta charset="UTF-8" />
    <style>${escapeScriptClose(sandboxRuntimeCss)}</style>
  </head>
  <body>
    <div id="sandbox-root"></div>
    <script>
      window.__TRAA_CHANNEL__ = ${JSON.stringify(channelId)};
      window.__TRAA_DARK__ = ${JSON.stringify(dark)};
    </script>
    <script>${escapeScriptClose(sandboxRuntimeJs)}</script>
  </body>
</html>`
}

function normalizeRelativePath(fromFile: string, rel: string): string {
  const parts = fromFile.split('/').slice(0, -1)
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 0) parts.pop()
    } else {
      parts.push(seg)
    }
  }
  return parts.join('/')
}

function resolveRelativeImport(
  fromFile: string,
  spec: string,
  available: Set<string>
): string | null {
  if (!spec.startsWith('.')) return null
  const base = normalizeRelativePath(fromFile, spec)
  const candidates = [
    base,
    `${base}.tsx`,
    `${base}.ts`,
    `${base}.jsx`,
    `${base}.js`,
    `${base}.json`,
    `${base}.css`,
    `${base}/index.tsx`,
    `${base}/index.ts`,
    `${base}/index.jsx`,
    `${base}/index.js`
  ]
  for (const candidate of candidates) {
    if (available.has(candidate)) return candidate
  }
  return null
}

function collectReachableModules(
  entryRelPath: string,
  filesMap: Record<string, string>
): Set<string> {
  const available = new Set(Object.keys(filesMap))
  const reachable = new Set<string>()
  const queue = [entryRelPath]
  while (queue.length > 0) {
    const file = queue.shift()!
    if (reachable.has(file) || !available.has(file)) continue
    reachable.add(file)
    if (!/\.(tsx|ts|jsx|js)$/i.test(file)) continue
    const source = filesMap[file]
    const re =
      /(?:import\s+(?:[^'"]*?\s+from\s+)?|export\s+[^'"]*?\s+from\s+|require\s*\(\s*)['"]([^'"]+)['"]/g
    let match: RegExpExecArray | null
    while ((match = re.exec(source))) {
      const target = resolveRelativeImport(file, match[1], available)
      if (target && !reachable.has(target)) queue.push(target)
    }
  }
  return reachable
}

/**
 * 将入口页面及其递归导入的辅助模块（TS/TSX/JS/JSX/CSS/JSON）编译为单次执行的模块注册脚本。
 * 只编译可达模块；入口语法错误立即返回，未导入的兄弟文件错误不影响页面。
 */
export function compileUiBundle(
  entryRelPath: string,
  filesMap: Record<string, string>,
  mountId: number
): { code?: string; compileError?: string } {
  const entrySource = filesMap[entryRelPath]
  if (entrySource === undefined) {
    return { compileError: `找不到页面源码：${entryRelPath}` }
  }

  const reachable = collectReachableModules(entryRelPath, filesMap)
  const registryChunks: string[] = []
  const cssMap: Record<string, string> = {}
  const jsonMap: Record<string, unknown> = {}

  for (const [relPath, raw] of Object.entries(filesMap)) {
    if (!reachable.has(relPath)) continue
    if (relPath.endsWith('.css')) {
      cssMap[relPath] = raw
      continue
    }
    if (relPath.endsWith('.json')) {
      try {
        jsonMap[relPath] = JSON.parse(raw)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'JSON 格式无效'
        if (relPath === entryRelPath) return { compileError: `${relPath}: ${msg}` }
        registryChunks.push(
          `${JSON.stringify(relPath)}: function() { throw new SyntaxError(${JSON.stringify(`${relPath}: ${msg}`)}); }`
        )
      }
      continue
    }
    if (!/\.(tsx|ts|jsx|js)$/i.test(relPath)) continue

    const compiled = compileTsxModule(raw)
    if (compiled.error || !compiled.code) {
      if (relPath === entryRelPath) {
        return { compileError: compiled.error || `编译 ${relPath} 失败` }
      }
      const errMsg = `${relPath}: ${compiled.error || '语法错误'}`
      registryChunks.push(
        `${JSON.stringify(relPath)}: function() { throw new SyntaxError(${JSON.stringify(errMsg)}); }`
      )
      continue
    }

    registryChunks.push(
      `${JSON.stringify(relPath)}: function(require, module, exports) {\n${compiled.code}\n}`
    )
  }

  const code = `(function(){
  window.__TRAA_CSS__ = ${JSON.stringify(cssMap)};
  window.__TRAA_JSON__ = ${JSON.stringify(jsonMap)};
  window.__TRAA_REGISTRY__ = {\n${registryChunks.join(',\n')}\n  };
  if (typeof window.__TRAA_MOUNT_ENTRY__ === 'function') {
    window.__TRAA_MOUNT_ENTRY__(${JSON.stringify(entryRelPath)}, ${mountId});
  }
})();`

  return { code }
}
