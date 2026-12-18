import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

export interface Workspace {
  entries: string[];
  contents: Record<string, string | null>;
  previews: Record<string, { size: number; image?: string; large: boolean }>;
  writable: string[];
  watching: boolean;
}

export function loadSources(open?: string[]) {
  return invoke<Workspace>('load_sources', { open });
}

type Asset = { stamp: string; source: string };

export function loadAssets(known: Record<string, string>) {
  return invoke<Record<string, Asset>>('load_assets', { known });
}

export async function importFile(parent: string, file: File, exists: boolean) {
  if (file.size > 8 * 1024 * 1024) throw '文件不能超过 8 MiB';
  const path = parent + file.name;
  let expected: string | undefined;
  if (exists) {
    const saved = await loadAssets({ [path]: '' });
    if (!window.confirm('替换“' + file.name + '”？')) return;
    expected = saved[path].stamp;
  }
  const source = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const result = await invoke<string>('import_resource', { parent, name: file.name, source, expected });
  window.dispatchEvent(new Event('source-saved'));
  return result;
}

export function moveSource(path: string, parent: string, name: string) {
  return invoke<string>('move_source', { path, parent, name });
}

export function deleteSource(path: string) {
  return invoke<void>('delete_source', { path });
}

export function createSource(parent: string, name: string, folder: boolean) {
  return invoke<string>('create_source', { parent, name, folder });
}

export async function saveSource(path: string, expected: string, content: string) {
  await invoke<void>('save_source', { path, expected, content });
  window.dispatchEvent(new Event('source-saved'));
}

export function callLua<T>(method: string, args: unknown) {
  return invoke<{ value: T; error: string | null }>('call_lua', { method, args });
}

// Tauri 的每个关闭监听器都能单独销毁窗口，整个窗口只注册一次。
const closeGuards = new Set<() => boolean>();
export async function guardClose(canClose: () => boolean) {
  closeGuards.add(canClose);
  return () => { closeGuards.delete(canClose); };
}

export function watchClose(whenDetached: () => boolean) {
  return getCurrentWindow().onCloseRequested(event => {
    const allowed = [...closeGuards].every(allow => allow()) && whenDetached();
    if (!allowed) event.preventDefault();
  });
}

export function watchSources(refresh: () => void) {
  return listen('sources-changed', refresh);
}

export type Target = {
  name?: string;
  id: string;
  host: string;
  port: number;
  user: string;
  method: 'password' | 'key';
  fingerprint?: string;
};

export type Login = { method: 'password'; password: string }
  | { method: 'key'; key: string; passphrase: string };

export function hostFingerprint(target: Target) {
  return invoke<string>('host_fingerprint', { target });
}

export function connectedTargets() {
  return invoke<string[]>('connected_targets');
}

export type Software = { id: string; name: string; enabled: boolean; settings: { description: string } };

export function openServer(target: Target, login?: Login) {
  return invoke<Software[]>('open_server', { target, login });
}

export type DatabaseSpace = {
  name: string;
  system: boolean;
  fields: { name: string; type: string }[];
  indexes: {
    name: string; primary: boolean; unique: boolean; type: string;
    parts: { field: number; type: string; path?: string; order?: string }[];
  }[];
};

export function databaseSchema(id: string) {
  return invoke<DatabaseSpace[]>('database_schema', { id });
}

export type ServerEvent = { serial: number; time: number; level: string; source: string; message: string };

export function serverLogs(id: string, started: number, after: number) {
  return invoke<{ started: number; limit: number; first: number; items: ServerEvent[] }>(
    'server_logs', { id, started, after });
}

export function disconnectServer(id: string) {
  return invoke<void>('disconnect_server', { id });
}

export async function serverResource<T>(id: string, request: Record<string, unknown>) {
  const { op, path, source } = request;
  if (op === 'save_source' && typeof path === 'string' && typeof source === 'string'
    && path.startsWith('/ui/src/') && !path.endsWith('.d.ts')
    && ['.svelte', '.ts', '.css'].some(ext => path.endsWith(ext))) {
    // 只编译模板，不在本地工作台运行服务器代码。
    const { compileSource } = await import('./loader/compiler');
    try { compileSource(path, source); }
    catch (error) { throw '模板编译失败：' + (error instanceof Error ? error.message : String(error)); }
  }
  return invoke<T>('server_resource', { id, request });
}

export function createSoftware(id: string, name: string, settings: { description: string; verify_device: boolean; free_mode: boolean }) {
  return invoke<Software>('create_software', { id, name, settings });
}

export function openSoftware(target: Target, software: string) {
  return invoke<void>('open_software', { target, software });
}
