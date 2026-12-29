import { transform } from 'sucrase'
import sandboxRuntimeJs from '@/generated/sandbox/sandbox-runtime.js?raw'
import sandboxRuntimeCss from '@/generated/sandbox/sandbox-runtime.css?raw'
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
 * - 顶层文件：ui/pages/<name>.{tsx,jsx,html}
 * - 目录入口：ui/pages/<dir>/index.{tsx,jsx,html}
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
        return /\.(tsx|jsx|html)$/i.test(segments[0])
      }
      if (segments.length === 2) {
        return /^index\.(tsx|jsx|html)$/i.test(segments[1])
      }
      return false
    })
    .sort()
}

/**
 * 发现软件 ui/ 目录下可供页面加载的源码与多文件相对导入资源（含 HTML 页面）。
 */
export function discoverUiModulePaths(softwareId: string, entries: string[]): string[] {
  const prefix = `/resources/${softwareId}/${UI_SUBDIR}`
  return entries
    .filter((entry) => {
      if (!entry.startsWith(prefix) || entry.endsWith('/')) return false
      return /\.(tsx|ts|jsx|js|html|json|css)$/i.test(entry)
    })
    .sort()
}

export function isSoftwarePageFile(softwareId: string, path: string): boolean {
  return discoverSoftwarePagePaths(softwareId, [path]).length > 0
}

export function isUiSourceFile(softwareId: string, path: string): boolean {
  const prefix = `/resources/${softwareId}/${UI_SUBDIR}`
  return path.startsWith(prefix) && /\.(tsx|ts|jsx|js|html|css|json)$/i.test(path)
}

export function toRelativeResourcePath(softwareId: string, fullPath: string): string {
  const prefix = `/resources/${softwareId}/`
  return fullPath.startsWith(prefix) ? fullPath.slice(prefix.length) : fullPath.replace(/^\/+/, '')
}

/**
 * 解析页面文件顶部元数据注释（可选，无注释时自动使用文件名）：
 *   // @title 卡密管理
 *   // @icon key-round
 *   // @order 20
 *   // @perm licenses
 *   <!-- @title 运营报表 -->
 */
export function parseSoftwarePageMeta(
  softwareId: string,
  path: string,
  source: string
): SoftwarePageMeta {
  const prefix = `/resources/${softwareId}/${PAGES_SUBDIR}`
  const rel = path.startsWith(prefix) ? path.slice(prefix.length) : path.split('/').pop() || 'page'
  const extMatch = rel.match(/\.(tsx|jsx|html)$/i)
  const kind: 'tsx' | 'html' = extMatch?.[1]?.toLowerCase() === 'html' ? 'html' : 'tsx'
  const slug = rel
    .replace(/\/index\.(tsx|jsx|html)$/i, '')
    .replace(/\.(tsx|jsx|html)$/i, '')

  const meta: Record<string, string> = {}
  const lines = source.split(/\r?\n/).slice(0, 24)
  for (const line of lines) {
    const match = line.match(
      /^\s*(?:\/\/|\/\*|\*|<!--)?\s*@(title|icon|order|perm|description)\s+(.+?)(?:\s*(?:\*\/|-->))?\s*$/i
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
    description: meta.description,
    kind
  }
}

export function sortSoftwarePages(pages: SoftwarePageMeta[]): SoftwarePageMeta[] {
  return [...pages].sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order
    return a.slug.localeCompare(b.slug)
  })
}

interface SoftwareNavItem {
  id: 'resources' | 'data' | 'diagnostics' | `page:${string}`
  label: string
  icon: string
  order: number
  kind: 'page' | 'tool'
  page?: SoftwarePageMeta
}

const HOST_TOOL_SPECS: Array<{
  id: 'resources' | 'data' | 'diagnostics'
  label: string
  icon: string
  order: number
}> = [
  { id: 'resources', label: '资源管理器', icon: 'folder-code', order: 200 },
  { id: 'data', label: '业务数据', icon: 'database', order: 210 },
  { id: 'diagnostics', label: '运行诊断', icon: 'triangle-alert', order: 230 }
]

/**
 * 统一排列软件下的全部页面与宿主开发工具（无割裂分组）：
 * - 10~40：核心业务（概览、卡密管理、在线会话、绑定设备）
 * - 默认 100：用户新建的自定义业务页面
 * - 200~230：项目资源与运维排查（资源管理器、业务数据、操作记录、运行诊断）
 * - 900：软件设置（低频配置沉底）
 */
export function buildSoftwareNavItems(
  pages: SoftwarePageMeta[],
  includeHostTools: boolean
): SoftwareNavItem[] {
  const items: SoftwareNavItem[] = pages.map((page) => ({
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

function escapeScriptClose(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script')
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
 * 严格保持 sandbox="allow-scripts"（无 allow-same-origin、无 Cookie/凭据/Node IPC）。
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

export interface SandboxPageContext {
  software?: unknown
  permissions?: Record<string, boolean>
  filters?: Record<string, string>
  serverUrl?: string
  managementPort?: number
}

/**
 * 构建纯 HTML 页面的隔离沙箱文档（注入统一主题样式变量与 window.traa 安全桥接）。
 */
export function buildHtmlPageDocument(
  source: string,
  channelId: string,
  dark: boolean,
  initialContext?: SandboxPageContext
): string {
  const bridgeScript = `
    (function () {
      const CHANNEL = ${JSON.stringify(channelId)};
      const INITIAL = ${JSON.stringify(initialContext || {})};
      let seq = 0;
      const pending = new Map();
      const themeListeners = new Set();
      const softwareListeners = new Set();
      const contextListeners = new Set();
      let software = INITIAL.software || null;
      let permissions = INITIAL.permissions || {
        canDeleteSoftware: false,
        canEditSettings: false,
        canManageLicenses: false,
        canManageSessions: false,
        canManageResources: false
      };
      let filters = INITIAL.filters || {};
      let serverUrl = typeof INITIAL.serverUrl === 'string' ? INITIAL.serverUrl : '';
      let managementPort = INITIAL.managementPort;

      function notifyContext() {
        contextListeners.forEach(function (fn) { fn(); });
      }
      function notifySoftware() {
        softwareListeners.forEach(function (fn) { fn(software); });
      }
      function applyDark(isDark) {
        document.documentElement.classList.toggle('dark', Boolean(isDark));
        document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
      }
      applyDark(${JSON.stringify(dark)});

      window.addEventListener('message', function (ev) {
        const msg = ev.data;
        if (!msg || msg.channel !== CHANNEL) return;
        if (msg.type === 'rpc-response') {
          const entry = pending.get(msg.id);
          if (!entry) return;
          pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error));
          else entry.resolve(msg.result);
        } else if (msg.type === 'theme-update') {
          applyDark(Boolean(msg.dark));
          themeListeners.forEach(function (fn) { fn(Boolean(msg.dark)); });
        } else if (msg.type === 'context-update') {
          if (msg.software) {
            software = msg.software;
            notifySoftware();
          }
          if (msg.permissions) permissions = msg.permissions;
          if (msg.filters) filters = msg.filters;
          if (typeof msg.serverUrl === 'string') serverUrl = msg.serverUrl;
          if (msg.managementPort !== undefined) managementPort = msg.managementPort;
          notifyContext();
        }
      });

      function callHost(method, params) {
        const id = ++seq;
        return new Promise(function (resolve, reject) {
          pending.set(id, { resolve: resolve, reject: reject });
          parent.postMessage({ channel: CHANNEL, type: 'rpc-request', id: id, method: method, params: params || {} }, '*');
        });
      }

      window.traa = {
        get software() { return software; },
        get permissions() { return permissions; },
        get filters() { return filters; },
        get serverUrl() { return serverUrl; },
        get managementPort() { return managementPort; },
        invoke: function (action, input) { return callHost('invoke', { action: action, input: input || {} }); },
        run: function (input) { return callHost('run', { input: input || '' }); },
        readResource: function (path) { return callHost('read_resource', { path: path }); },
        getSoftware: function () { return callHost('get_software', {}); },
        editSoftware: function (name, settings) {
          return callHost('edit_software', { name: name, settings: settings }).then(function (updated) {
            software = updated;
            notifySoftware();
            notifyContext();
            return updated;
          });
        },
        toggleEnabled: function (enabled) {
          return callHost('toggle_enabled', { enabled: enabled }).then(function (updated) {
            software = updated;
            notifySoftware();
            notifyContext();
            return updated;
          });
        },
        deleteSoftware: function () { return callHost('delete_software', {}); },
        signingKey: function () { return callHost('signing_key', {}); },
        saveFile: function (defaultName, content, base64) {
          return callHost('save_file', { defaultName: defaultName, content: content, base64: Boolean(base64) });
        },
        openFile: function (opts) { return callHost('open_file', opts || {}); },
        toast: function (message, tone) { return callHost('toast', { message: message, tone: tone || 'info' }); },
        navigate: function (page, filters) { return callHost('navigate', { page: page, filters: filters || {} }); },
        setFilter: function (key, value) {
          filters = Object.assign({}, filters, { [key]: value });
          notifyContext();
          callHost('set_filter', { key: key, value: value }).catch(function () {});
        },
        openSource: function (path, line) { return callHost('open_source', { path: path, line: line }); },
        copy: function (text) { return callHost('copy', { text: text }); },
        onThemeChange: function (fn) { themeListeners.add(fn); return function () { themeListeners.delete(fn); }; },
        onSoftwareChange: function (fn) { softwareListeners.add(fn); return function () { softwareListeners.delete(fn); }; }
      };

      window.addEventListener('keydown', function (e) {
        const target = e.target;
        const editable = Boolean(
          target &&
            (target.tagName === 'INPUT' ||
              target.tagName === 'TEXTAREA' ||
              target.tagName === 'SELECT' ||
              target.isContentEditable)
        );
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
          e.preventDefault();
          parent.postMessage({ channel: CHANNEL, type: 'shortcut', shortcut: 'command-palette' }, '*');
        } else if ((e.metaKey || e.ctrlKey) && e.key === ',') {
          e.preventDefault();
          parent.postMessage({ channel: CHANNEL, type: 'shortcut', shortcut: 'settings' }, '*');
        } else if (!editable && e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowLeft') {
          e.preventDefault();
          parent.postMessage({ channel: CHANNEL, type: 'shortcut', shortcut: 'back' }, '*');
        } else if (!editable && e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowRight') {
          e.preventDefault();
          parent.postMessage({ channel: CHANNEL, type: 'shortcut', shortcut: 'forward' }, '*');
        }
      });

      window.addEventListener('error', function (ev) {
        parent.postMessage({ channel: CHANNEL, type: 'runtime-error', message: ev.message || '页面运行异常' }, '*');
      });
      window.addEventListener('unhandledrejection', function (ev) {
        parent.postMessage({
          channel: CHANNEL,
          type: 'runtime-error',
          message: (ev.reason && ev.reason.message) || String(ev.reason || '未处理的异步异常')
        }, '*');
      });
      parent.postMessage({ channel: CHANNEL, type: 'sandbox-ready' }, '*');
    })();
  `

  const injected = `<style>${escapeScriptClose(sandboxRuntimeCss)}</style><script>${escapeScriptClose(bridgeScript)}</script>`
  if (/<head[^>]*>/i.test(source)) {
    return source.replace(/<head[^>]*>/i, (m) => `${m}\n${injected}`)
  }
  return `<!doctype html><html class="${dark ? 'dark' : ''}"><head><meta charset="UTF-8">${injected}</head><body class="p-6">${source}</body></html>`
}
