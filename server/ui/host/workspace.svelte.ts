import type { SourceFile } from '../src/SourceFile.svelte';
import { pagePath, request, resourceRoot } from '../src/Remote.svelte';
import type { Module } from './shared/modules';

type Snapshot = {
  software?: string; launcher?: boolean; delta?: boolean; watch?: boolean; version: string; entries: string[]; contents: Record<string, string>;
  stamps: Record<string, string>; writable: string[];
};
export const workspace = $state({
  snapshot: { version: '', entries: [], contents: {}, stamps: {}, writable: [] } as Snapshot,
  error: '', compileError: '',
});

// 旧工作台挂载时复制 session.files，卸载时再写回。编辑期间由它自己的关闭提示保护草稿。
export const editor = { attached: false, files: {} as Record<string, SourceFile> };
export const session = {
  tabs: ['/ui/src/App.svelte'], recent: ['/ui/src/App.svelte'], preview: '',
  get files() { editor.attached = true; return editor.files; },
  set files(files) { editor.files = files; editor.attached = false; },
  width: 240, visible: false,
  panel: 'explorer' as 'explorer' | 'software', explorerOpen: true, expanded: new Set(['/ui/', '/ui/src/', '/templates/', '/resources/']),
};
let sequence = 0;
let pending: { path: string; source: string; accept: () => void } | undefined;
let refreshing: Promise<void> | undefined;

export function refreshSources(watch = false): Promise<void> {
  // 保存后的主动刷新尚未完成时，不再从旧版本发起下一次长轮询。
  if (watch) return refreshing ?? refresh(true);
  const current = refresh(false).finally(() => {
    if (refreshing === current) refreshing = undefined;
  });
  refreshing = current;
  return current;
}

async function refresh(watch: boolean) {
  const id = watch ? sequence : ++sequence;
  const version = workspace.snapshot.version;
  try {
    const next = await request<Snapshot>('workspace', { version, incremental: true, watch });
    if (id !== sequence || (watch && version !== workspace.snapshot.version)) return;
    workspace.error = '';
    if (next.launcher) { workspace.snapshot.launcher = true; return; }
    if (!next.entries) return;
    if (!workspace.snapshot.version && next.software) {
      session.tabs = [pagePath(next.software)];
      session.recent = [...session.tabs];
      session.panel = 'software';
      session.expanded.add(resourceRoot(next.software));
    }
    const saved = pending;
    pending = undefined;
    let prepared = false;
    if (saved && next.contents[saved.path] === saved.source) {
      saved.accept();
      prepared = !!next.delta && Object.keys(next.contents).length === 1;
    }
    if (next.delta && next.software === workspace.snapshot.software) {
      for (const [path, text] of Object.entries(workspace.snapshot.contents)) {
        if (Object.hasOwn(next.stamps, path) && !Object.hasOwn(next.contents, path)) next.contents[path] = text;
      }
    }
    workspace.snapshot = next;
    window.dispatchEvent(new CustomEvent('workspace-changed', { detail: prepared }));
  } catch (error) {
    if (id === sequence && (!watch || version === workspace.snapshot.version)) workspace.error = String(error);
  }
}

export async function createSource(parent: string, name: string, folder: boolean) {
  const result = await request<{ path: string }>('create_source', { parent, name, folder });
  await refreshSources();
  return result.path;
}

async function preflight(path: string, source: string) {
  const scope = workspace.snapshot.software;
  if ((path.startsWith('/ui/src/') || (scope && path.startsWith(resourceRoot(scope)))) && /\.(ts|css|svelte)$/.test(path) && !path.endsWith('.d.ts')) {
    const { compileSource } = await import('./loader/compiler');
    try { return await compileSource(path, source); }
    catch (error) { throw String(error); }
  }
}

export async function checkSource(path: string, source: string) {
  await preflight(path, source);
}

export async function saveSource(path: string, expected: string, source: string) {
  const checked = await preflight(path, source);
  // 监听可能先于写入回执到达。只在服务器快照确认路径和全文后复用预检结果。
  if (checked) {
    const { rememberSource } = await import('./loader');
    pending = { path, source, accept: () => rememberSource(path, checked) };
  }
  try {
    await request('save_source', { path, expected, source });
  } catch (error) {
    if (pending?.path === path) pending = undefined;
    throw error;
  }
}

export async function loadSoftware(previous?: Map<string, Module>) {
  const { software, contents } = workspace.snapshot;
  if (!software) throw new Error('请在软件窗口打开此页面');
  const { loadApp } = await import('./loader');
  return loadApp(contents, previous, resourceRoot(software), workspace.snapshot.stamps);
}
