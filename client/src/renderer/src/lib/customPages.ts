import { transform } from 'sucrase'
import type { CustomPageMeta } from '@shared/types'

export const CUSTOM_PAGES_SUBDIR = 'ui/pages/'

/**
 * 从软件工作区资源路径中发现所有自定义页面文件（ui/pages/*.tsx | *.jsx | *.html）
 */
export function discoverCustomPagePaths(softwareId: string, entries: string[]): string[] {
  const prefix = `/resources/${softwareId}/${CUSTOM_PAGES_SUBDIR}`
  return entries
    .filter((entry) => {
      if (!entry.startsWith(prefix) || entry.endsWith('/')) return false
      const rel = entry.slice(prefix.length)
      if (rel.includes('/')) return false
      return /\.(tsx|jsx|html)$/i.test(rel)
    })
    .sort()
}

/**
 * 解析自定义页面文件顶部的元数据注释：
 * TSX/JSX:
 *   // @title 我的看板
 *   // @icon sparkles
 *   // @description 自定义运营统计
 *   // @replace overview
 * HTML:
 *   <!-- @title 我的看板 -->
 */
export function parseCustomPageMeta(path: string, source: string): CustomPageMeta {
  const filename = path.split('/').pop() || 'custom'
  const extMatch = filename.match(/\.(tsx|jsx|html)$/i)
  const kind: 'tsx' | 'html' = extMatch?.[1]?.toLowerCase() === 'html' ? 'html' : 'tsx'
  const baseId = filename.replace(/\.(tsx|jsx|html)$/i, '')

  const meta: Record<string, string> = {}
  const lines = source.split(/\r?\n/).slice(0, 24)
  for (const line of lines) {
    const match = line.match(
      /^\s*(?:\/\/|\/\*|\*|<!--)?\s*@(title|icon|description|replace)\s+(.+?)(?:\s*(?:\*\/|-->))?\s*$/i
    )
    if (match) {
      meta[match[1].toLowerCase()] = match[2].trim()
    }
  }

  return {
    id: `custom:${baseId}`,
    path,
    title: meta.title || baseId,
    icon: meta.icon || 'sparkles',
    description: meta.description,
    replace: meta.replace,
    kind,
    source
  }
}

export function compileCustomTsx(source: string): { code?: string; error?: string } {
  try {
    const result = transform(source, {
      transforms: ['typescript', 'jsx'],
      jsxPragma: 'h',
      jsxFragmentPragma: 'Fragment',
      production: true
    })
    return { code: result.code }
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : '编译自定义 TSX 页面失败'
    }
  }
}

export interface SandboxThemeTokens {
  mode: 'light' | 'dark'
  bg: string
  surface: string
  surfaceHover: string
  border: string
  fg: string
  muted: string
  brand: string
}

function escapeScriptClose(code: string): string {
  return code.replace(/<\/script>/gi, '<\\/script>')
}

/**
 * 构建严格隔离沙箱中运行的 HTML 文档。
 * 沙箱 iframe 仅启用 sandbox="allow-scripts"（无 allow-same-origin、无 Node/Electron API、无法接触管理令牌）。
 * 所有软件动作必须通过 window.traa.invoke / run / toast / navigate 经 postMessage 由宿主鉴权代发。
 */
export function buildSandboxDocument(
  meta: CustomPageMeta,
  source: string,
  tokens: SandboxThemeTokens,
  bridgeChannelId: string
): { html?: string; compileError?: string } {
  const baseCss = `
    :root {
      --bg: ${tokens.bg};
      --surface: ${tokens.surface};
      --surface-hover: ${tokens.surfaceHover};
      --border: ${tokens.border};
      --fg: ${tokens.fg};
      --muted: ${tokens.muted};
      --brand: ${tokens.brand};
      color-scheme: ${tokens.mode};
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: transparent;
      color: var(--fg);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 14px;
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }
    .traa-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
    }
    .traa-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 7px 14px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--fg);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .traa-btn:hover { background: var(--surface-hover); }
    .traa-btn-primary {
      background: var(--brand);
      border-color: var(--brand);
      color: #ffffff;
    }
    .traa-btn-primary:hover { filter: brightness(1.08); }
    .traa-input {
      background: var(--bg);
      border: 1px solid var(--border);
      color: var(--fg);
      border-radius: 8px;
      padding: 7px 11px;
      font-size: 13px;
      outline: none;
    }
    .traa-input:focus { border-color: var(--brand); }
    .traa-muted { color: var(--muted); }
    .traa-grid { display: grid; gap: 14px; }
    .traa-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    pre {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      overflow: auto;
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 12px;
    }
  `

  const bridgeScript = `
    (function () {
      const CHANNEL = ${JSON.stringify(bridgeChannelId)};
      let seq = 0;
      const pending = new Map();
      const themeListeners = new Set();

      window.addEventListener('message', function (ev) {
        const msg = ev.data;
        if (!msg || msg.channel !== CHANNEL) return;
        if (msg.type === 'rpc-response') {
          const entry = pending.get(msg.id);
          if (!entry) return;
          pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error));
          else entry.resolve(msg.result);
        } else if (msg.type === 'theme-update' && msg.tokens) {
          const r = document.documentElement.style;
          r.setProperty('--bg', msg.tokens.bg);
          r.setProperty('--surface', msg.tokens.surface);
          r.setProperty('--surface-hover', msg.tokens.surfaceHover);
          r.setProperty('--border', msg.tokens.border);
          r.setProperty('--fg', msg.tokens.fg);
          r.setProperty('--muted', msg.tokens.muted);
          r.setProperty('--brand', msg.tokens.brand);
          document.documentElement.style.colorScheme = msg.tokens.mode;
          themeListeners.forEach((fn) => fn(msg.tokens));
        }
      });

      function callHost(method, params) {
        const id = ++seq;
        return new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
          parent.postMessage({ channel: CHANNEL, type: 'rpc-request', id, method, params }, '*');
        });
      }

      window.traa = {
        invoke: (action, input) => callHost('invoke', { action, input: input || {} }),
        run: (input) => callHost('run', { input: input || '' }),
        readResource: (path) => callHost('read_resource', { path }),
        getSoftware: () => callHost('get_software', {}),
        toast: (message, tone) => callHost('toast', { message, tone: tone || 'info' }),
        navigate: (page, filters) => callHost('navigate', { page, filters: filters || {} }),
        copy: (text) => callHost('copy', { text }),
        onThemeChange: (fn) => { themeListeners.add(fn); return () => themeListeners.delete(fn); }
      };

      window.addEventListener('error', function (ev) {
        parent.postMessage({
          channel: CHANNEL,
          type: 'runtime-error',
          message: ev.message || '自定义页面运行异常'
        }, '*');
      });
      window.addEventListener('unhandledrejection', function (ev) {
        parent.postMessage({
          channel: CHANNEL,
          type: 'runtime-error',
          message: (ev.reason && ev.reason.message) || String(ev.reason || '未处理的异步异常')
        }, '*');
      });
    })();
  `

  if (meta.kind === 'html') {
    const injected = `<style>${baseCss}</style><script>${escapeScriptClose(bridgeScript)}</script>`
    if (/<head[^>]*>/i.test(source)) {
      return { html: source.replace(/<head[^>]*>/i, (m) => `${m}\n${injected}`) }
    }
    return {
      html: `<!doctype html><html><head><meta charset="UTF-8">${injected}</head><body style="padding:4px">${source}</body></html>`
    }
  }

  // TSX / JSX 模式：使用 sucrase 编译并提供极轻量的零依赖 JSX/Hooks 运行时
  const compiled = compileCustomTsx(source)
  if (compiled.error || !compiled.code) {
    return { compileError: compiled.error || '编译失败' }
  }

  // 将 `export default` 转换为给 __defaultExport 赋值，免去模块打包开销
  const runnable = compiled.code
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/export\s+default\s+function\s+([A-Za-z0-9_$]+)/g, 'function $1')
    .replace(/export\s+default\s+/g, 'const __CustomPageExport = ')

  const exportBind = /export\s+default\s+function\s+([A-Za-z0-9_$]+)/.exec(compiled.code)
  const resolvedExportName = exportBind ? exportBind[1] : '__CustomPageExport'

  const miniRuntime = `
    const Fragment = Symbol('Fragment');
    let __hooks = [];
    let __hookIdx = 0;
    let __rootComponent = null;
    let __rootEl = null;
    let __pendingEffects = [];
    let __cleanups = [];

    function h(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(Infinity) };
    }

    function useState(initial) {
      const idx = __hookIdx++;
      if (!(idx in __hooks)) {
        __hooks[idx] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = (next) => {
        const val = typeof next === 'function' ? next(__hooks[idx]) : next;
        if (!Object.is(val, __hooks[idx])) {
          __hooks[idx] = val;
          __render();
        }
      };
      return [__hooks[idx], setState];
    }

    function useEffect(effect, deps) {
      const idx = __hookIdx++;
      const prev = __hooks[idx];
      const changed = !prev || !deps || deps.some((d, i) => !Object.is(d, prev[i]));
      if (changed) {
        __hooks[idx] = deps;
        __pendingEffects.push({ idx, effect });
      }
    }

    function useMemo(fn, deps) {
      const idx = __hookIdx++;
      const prev = __hooks[idx];
      if (!prev || !deps || deps.some((d, i) => !Object.is(d, prev.deps[i]))) {
        const value = fn();
        __hooks[idx] = { value, deps };
        return value;
      }
      return prev.value;
    }

    function useRef(initial) {
      const idx = __hookIdx++;
      if (!(idx in __hooks)) __hooks[idx] = { current: initial };
      return __hooks[idx];
    }

    function __mount(vnode) {
      if (vnode === null || vnode === undefined || typeof vnode === 'boolean') {
        return document.createTextNode('');
      }
      if (typeof vnode === 'string' || typeof vnode === 'number') {
        return document.createTextNode(String(vnode));
      }
      if (vnode.type === Fragment) {
        const frag = document.createDocumentFragment();
        for (const c of vnode.children) frag.appendChild(__mount(c));
        return frag;
      }
      if (typeof vnode.type === 'function') {
        return __mount(vnode.type({ ...vnode.props, children: vnode.children }));
      }
      const el = document.createElement(vnode.type);
      for (const [k, v] of Object.entries(vnode.props || {})) {
        if (k === 'children' || v === undefined || v === null) continue;
        if (k === 'className' || k === 'class') {
          el.className = String(v);
        } else if (k === 'style' && typeof v === 'object') {
          Object.assign(el.style, v);
        } else if (k.startsWith('on') && typeof v === 'function') {
          el.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (k === 'value' && ('value' in el)) {
          el.value = String(v);
        } else if (k === 'checked' && ('checked' in el)) {
          el.checked = Boolean(v);
        } else if (typeof v === 'boolean') {
          if (v) el.setAttribute(k, '');
        } else {
          el.setAttribute(k, String(v));
        }
      }
      for (const c of vnode.children) {
        el.appendChild(__mount(c));
      }
      return el;
    }

    function __render() {
      if (!__rootComponent || !__rootEl) return;
      __hookIdx = 0;
      __pendingEffects = [];
      const tree = __rootComponent({});
      __rootEl.innerHTML = '';
      __rootEl.appendChild(__mount(tree));
      const effects = __pendingEffects.slice();
      queueMicrotask(() => {
        for (const item of effects) {
          if (typeof __cleanups[item.idx] === 'function') {
            try { __cleanups[item.idx](); } catch {}
          }
          const cleanup = item.effect();
          __cleanups[item.idx] = typeof cleanup === 'function' ? cleanup : null;
        }
      });
    }
  `

  const html = `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <style>${baseCss}</style>
  </head>
  <body style="padding: 4px;">
    <div id="custom-root"></div>
    <script>${escapeScriptClose(bridgeScript)}</script>
    <script>
      (function () {
        ${escapeScriptClose(miniRuntime)}
        ${escapeScriptClose(runnable)}
        __rootEl = document.getElementById('custom-root');
        __rootComponent = typeof ${resolvedExportName} === 'function' ? ${resolvedExportName} : null;
        if (!__rootComponent) {
          __rootEl.innerHTML = '<div class="traa-card traa-muted">请使用 export default function Page() 导出自定义页面组件</div>';
        } else {
          __render();
        }
      })();
    </script>
  </body>
</html>`

  return { html }
}

export function createCustomPageTemplate(kind: 'tsx' | 'html', title: string, replace?: string): string {
  const replaceLine = replace ? `\n// @replace ${replace}` : ''
  if (kind === 'html') {
    const htmlReplace = replace ? `\n<!-- @replace ${replace} -->` : ''
    return `<!-- @title ${title} -->
<!-- @icon sparkles -->
<!-- @description 自定义 HTML 页面，通过 window.traa 与当前软件安全通信 -->${htmlReplace}
<div class="traa-grid">
  <div class="traa-card">
    <h2 style="margin: 0 0 6px; font-size: 16px;">${title}</h2>
    <p class="traa-muted" style="margin: 0 0 14px;">
      此页面运行在受限沙箱中，可直接调用当前软件的 Lua 管理动作，保存即生效。
    </p>
    <div class="traa-row">
      <button id="btn-run" class="traa-btn traa-btn-primary">调用软件 run 入口</button>
      <button id="btn-dash" class="traa-btn">拉取概览数据</button>
    </div>
    <pre id="output" style="margin-top: 14px;">等待操作…</pre>
  </div>
</div>
<script>
  const out = document.getElementById('output');
  document.getElementById('btn-run').addEventListener('click', async () => {
    const res = await window.traa.run('来自自定义页面');
    out.textContent = JSON.stringify(res, null, 2);
    window.traa.toast('执行成功', 'success');
  });
  document.getElementById('btn-dash').addEventListener('click', async () => {
    const res = await window.traa.invoke('dashboard', { days: 7 });
    out.textContent = JSON.stringify(res, null, 2);
  });
</script>
`
  }

  return `// @title ${title}
// @icon sparkles
// @description 自定义 TSX 页面，支持状态钩子与 window.traa 安全桥接${replaceLine}

export default function CustomPage() {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<any>(null);
  const [input, setInput] = useState('Hello TraaAuth');

  async function runPreview() {
    setLoading(true);
    try {
      const res = await window.traa.run(input);
      setData(res);
      window.traa.toast('运行完成', 'success');
    } catch (err: any) {
      window.traa.toast(err.message || '执行失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  async function loadDashboard() {
    setLoading(true);
    try {
      const res = await window.traa.invoke('dashboard', { days: 7, offset: 480 });
      setData(res);
    } catch (err: any) {
      window.traa.toast(err.message || '读取失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="traa-grid">
      <div className="traa-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>${title}</h2>
            <div className="traa-muted" style={{ fontSize: 12, marginTop: 2 }}>
              运行在沙箱中 · 保存代码后自动热刷新 · 仅限当前软件作用域
            </div>
          </div>
          <button className="traa-btn" onClick={loadDashboard} disabled={loading}>
            拉取近 7 天统计
          </button>
        </div>

        <div className="traa-row">
          <input
            className="traa-input"
            value={input}
            onInput={(e: any) => setInput(e.target.value)}
            placeholder="输入测试参数"
            style={{ minWidth: 260 }}
          />
          <button className="traa-btn traa-btn-primary" onClick={runPreview} disabled={loading}>
            {loading ? '执行中…' : '运行 backend/main.lua'}
          </button>
        </div>

        {data && <pre style={{ marginTop: 14 }}>{JSON.stringify(data, null, 2)}</pre>}
      </div>
    </div>
  );
}
`
}
