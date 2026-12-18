import { flushSync, mount, unmount } from 'svelte';
import Builtin from '../src/App.svelte';
import { loadApp } from './loader';
import { editor, runtime, session } from './session.svelte';
import { loadSources, watchClose, watchSources } from './sources';

const target = document.getElementById('app')!;
const styles = document.createElement('style');
document.head.append(styles);
let active: Awaited<ReturnType<typeof loadApp>>;
let instance: Record<string, unknown> | undefined;
let revision = 0;
let timer: number;

const edit = document.createElement('vscode-button');
edit.textContent = '编辑资源';
edit.title = '编辑资源 (Ctrl+Shift+E)';
edit.setAttribute('secondary', '');
edit.style.cssText = 'position:fixed;right:12px;bottom:12px';
edit.onclick = toggleEditor;

function render(app: typeof active, temporary = false) {
  edit.remove();
  editor.attached = false;
  runtime.returnToClient = temporary ? toggleEditor : undefined;
  styles.textContent = app?.css ?? '';
  instance = mount(app?.App ?? Builtin, { target });
  flushSync();
  if (!editor.attached) document.body.append(edit);
}

function toggleEditor() {
  if (!instance || document.querySelector('dialog[open]')) return;
  if (runtime.returnToClient) { void reload(); return; }
  if (editor.attached) return;
  ++revision;
  window.clearTimeout(timer);
  void unmount(instance);
  session.remoteVisible = false;
  session.visible = true;
  if (!session.recent[0]?.startsWith('/')) {
    const entry = '/src/App.svelte';
    if (!session.tabs.includes(entry)) session.tabs.push(entry);
    session.recent = [entry, ...session.recent.filter(path => path !== entry)];
  }
  render(undefined, true);
}

function shortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || !event.shiftKey
    || !(event.ctrlKey || event.metaKey) || event.code !== 'KeyE' || (editor.attached && !runtime.returnToClient)) return;
  event.preventDefault();
  toggleEditor();
}

async function reload() {
  const id = ++revision;
  try {
    const { contents } = await loadSources();
    if (id !== revision) return;
    const next = await loadApp(contents, active?.modules);
    if (id !== revision) return;
    runtime.error = '';
    const editing = !!runtime.returnToClient;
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
    runtime.error = error instanceof Error ? error.message : String(error);
    if (!instance) render(undefined);
  }
}

function schedule() {
  window.clearTimeout(timer);
  if (!runtime.returnToClient) timer = window.setTimeout(reload, 80);
}

const unguard = watchClose(() => {
  if (editor.attached) return true;
  const files = Object.values(editor.files);
  if (files.some(file => file.saving)) return false;
  return !files.some(file => file.dirty) || window.confirm('放弃所有未保存的更改并退出？');
}).catch(() => { runtime.error = '无法监听窗口关闭'; });
window.addEventListener('keydown', shortcut);
const stop = watchSources(schedule).catch(() => undefined);
window.addEventListener('source-saved', schedule);
void reload();

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    revision++;
    window.clearTimeout(timer);
    window.removeEventListener('source-saved', schedule);
    window.removeEventListener('keydown', shortcut);
    void unguard.then(unlisten => unlisten?.());
    edit.remove();
    void stop.then(unlisten => unlisten?.());
    if (instance) void unmount(instance);
    styles.remove();
  });
}
