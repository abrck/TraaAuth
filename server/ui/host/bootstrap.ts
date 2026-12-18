import { flushSync, mount, unmount } from 'svelte';
import { resourceRoot } from '../src/Remote.svelte';
import { editor, refreshSources, session, workspace } from './workspace.svelte';

const target = document.getElementById('app')!;
const styles = document.createElement('style');
document.head.append(styles);
let Builtin: typeof import('../src/App.svelte').default;
let loadApp: typeof import('./loader').loadApp;
let active: Awaited<ReturnType<typeof loadApp>>;
let instance: Record<string, unknown> | undefined;
let revision = 0;
let timer: number;
let stopWatching: (() => void) | undefined;
let editing = false;
const edit = document.createElement('vscode-button');
edit.textContent = '编辑资源';
edit.title = '编辑资源 (Ctrl+Shift+E)';
edit.setAttribute('secondary', '');
edit.style.cssText = 'position:fixed;right:12px;bottom:12px';
edit.onclick = toggleEditor;

function render(app: typeof active, temporary = false) {
  edit.remove();
  editor.attached = false;
  styles.textContent = app?.css ?? '';
  instance = temporary
    ? mount(Builtin, { target, props: { returnToApp: toggleEditor } })
    : mount(app?.App ?? Builtin, { target });
  flushSync();
  editing = temporary;
  if (workspace.snapshot.software && !editor.attached) document.body.append(edit);
}

function toggleEditor() {
  const scope = workspace.snapshot.software;
  if (!scope || document.querySelector('dialog[open]')) return;
  if (editing) { void reload(); return; }
  if (editor.attached || !instance) return;
  ++revision;
  window.clearTimeout(timer);
  void unmount(instance);
  session.panel = 'software';
  session.visible = !window.matchMedia('(max-width: 700px)').matches;
  if (!session.recent[0]?.startsWith('/')) {
    const entry = resourceRoot(scope) + 'frontend/App.svelte';
    if (!session.tabs.includes(entry)) session.tabs.push(entry);
    session.recent = [entry, ...session.recent.filter(path => path !== entry)];
  }
  render(undefined, true);
}

async function reload() {
  const id = ++revision;
  try {
    const { software, contents } = workspace.snapshot;
    const root = software ? resourceRoot(software) + 'frontend/' : '/ui/src/';
    const next = await loadApp(contents, active?.modules, root, workspace.snapshot.stamps);
    if (id !== revision) return;
    workspace.compileError = '';
    if (!next && !editing) return;
    if (instance) void unmount(instance);
    instance = undefined;
    try {
      render(next ?? active);
      active = next ?? active;
    } catch (error) {
      if (instance) void unmount(instance);
      target.replaceChildren();
      render(editing ? undefined : active, editing);
      throw error;
    }
  } catch (error) {
    if (id !== revision) return;
    workspace.compileError = error instanceof Error ? error.message : String(error);
    if (!instance) render(undefined);
  }
}

function schedule(event: Event) {
  window.clearTimeout(timer);
  if (editing) return;
  // 只有本窗口保存的单文件增量缩短等待，外部更新仍按原间隔合并。
  const prepared = event instanceof CustomEvent && event.detail === true;
  timer = window.setTimeout(reload, prepared ? 16 : 80);
}

// 软件可以替换整个 App.svelte，监听和草稿保护随窗口存活。
function watchWorkspace() {
  let stopped = false;
  let waiting = false;
  let poll: number;
  async function check() {
    if (stopped || document.hidden || waiting) return;
    waiting = true;
    const watch = workspace.snapshot.watch === true;
    await refreshSources(watch);
    waiting = false;
    if (!stopped && !document.hidden) {
      poll = window.setTimeout(check, watch && !workspace.error ? 0 : 4000);
    }
  }
  function visibility() {
    window.clearTimeout(poll);
    if (document.hidden) return;
    void refreshSources();
    if (!waiting) poll = window.setTimeout(check, 100);
  }
  function protectDrafts(event: BeforeUnloadEvent) {
    if (!editor.attached && Object.values(editor.files).some(file => file.dirty || file.saving)) event.preventDefault();
  }
  function shortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || !event.shiftKey
      || !(event.ctrlKey || event.metaKey) || event.code !== 'KeyE' || (editor.attached && !editing)) return;
    event.preventDefault();
    toggleEditor();
  }
  window.addEventListener('keydown', shortcut);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('beforeunload', protectDrafts);
  void check();
  return () => {
    stopped = true;
    window.clearTimeout(poll);
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('beforeunload', protectDrafts);
    window.removeEventListener('keydown', shortcut);
    edit.remove();
  };
}

async function start() {
  await refreshSources();
  if (workspace.snapshot.launcher) {
    const { default: Launcher } = await import('./Launcher.svelte');
    instance = mount(Launcher, { target });
    return;
  }
  if (workspace.snapshot.version) {
    // 软件列表无需加载 CodeMirror、语言包和 Svelte 编译器。
    const [fallback, loader] = await Promise.all([import('../src/App.svelte'), import('./loader')]);
    Builtin = fallback.default;
    loadApp = loader.loadApp;
    window.addEventListener('workspace-changed', schedule);
    stopWatching = watchWorkspace();
    await reload();
  } else {
    target.textContent = workspace.error || '未能打开工作区';
    const retry = document.createElement('button');
    retry.textContent = '重新连接';
    retry.onclick = () => location.reload();
    target.append(retry);
  }
}
void start();

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    revision++;
    window.clearTimeout(timer);
    stopWatching?.();
    window.removeEventListener('workspace-changed', schedule);
    if (instance) void unmount(instance);
    styles.remove();
  });
}
