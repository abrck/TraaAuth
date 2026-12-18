import { assetModule, instantiate, moduleKey, sourcePath, types, type Module } from '../shared/modules';
import { request } from '../../src/Remote.svelte';
import { compileSource } from './compiler';
import { dependency } from './dependencies';

// 只复用随宿主构建的默认源码。软件自己的模块依赖和实例仍由当前快照创建。
const defaults = import.meta.glob<Module>([
  '../../src/*.{svelte,ts}', '../../src/shared/**/*.{svelte,ts}', '!../../src/**/*.d.ts',
], {
  eager: true, query: '?workbench&raw', import: 'default',
});
const compiled = new Map<string, Module>();

export function rememberSource(path: string, mod: Module) {
  if (compiled.has(path)) compiled.set(path, mod);
}

async function readAsset(path: string, stamp: string): Promise<Module> {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  let value: unknown;
  if (ext === 'json') {
    const { text } = await request<{ text?: string }>('read_resource', { path });
    if (text === undefined) throw new Error('无法读取 ' + path);
    try { value = JSON.parse(text); }
    catch { throw new Error('JSON 格式无效 ' + path); }
  } else {
    if (!Object.hasOwn(types, ext)) throw new Error('不支持导入 ' + path);
    const { source } = await request<{ source: string }>('read_resource', { path, binary: true });
    value = 'data:' + types[ext] + ';base64,' + source;
  }
  return assetModule(value, stamp);
}

export async function loadApp(sources: Record<string, string | null>, active?: Map<string, Module>,
    root = '/ui/src/', stamps: Record<string, string> = {}) {
  const project = root.match(/^\/resources\/[^/]+\//)?.[0];
  if (active && [...active].every(([path, mod]) =>
    (Object.hasOwn(sources, path) ? sources[path] : stamps[path]) === mod.source)) return;

  function resolve(name: string, from: string) {
    if (name === '../host/workspace.svelte') return dependency('/ui/host/workspace.svelte')!;
    const key = moduleKey(name, from);
    const asset = project && key.startsWith(project) && Object.hasOwn(stamps, key) && !Object.hasOwn(sources, key);
    if (project && key.startsWith('/') && !key.startsWith(root) && !asset) {
      throw new Error('模块不属于当前工作区 ' + name);
    }
    const builtin = dependency(key);
    if (builtin) return builtin;
    if (asset) return key;
    const path = sourcePath(key, sources);
    if (!path) throw new Error(from + ' 找不到模块 ' + name);
    return path;
  }

  // 仅准备入口实际引用的模块和资源。先登记路径，使循环引用不会等待自身。
  const seen = new Set<string>();
  const ready = new Map<string, Module>();
  async function prepare(name: string, from: string): Promise<void> {
    const path = resolve(name, from);
    if (typeof path !== 'string' || seen.has(path)) return;
    seen.add(path);
    if (!Object.hasOwn(sources, path)) {
      const old = active?.get(path);
      ready.set(path, old?.source === stamps[path] ? old : await readAsset(path, stamps[path]));
      return;
    }
    const source = sources[path];
    if (source === null) throw new Error('无法读取 ' + path);
    let mod = compiled.get(path);
    if (mod?.source !== source) {
      const preset = project && root === project + 'frontend/' ? defaults['../../src/' + path.slice(root.length)] : undefined;
      mod = preset?.source === source ? preset : await compileSource(path, source);
      compiled.set(path, mod);
    }
    ready.set(path, mod);
    await Promise.all(mod.imports.map(id => prepare(id, path)));
  }

  await prepare(root + 'App.svelte', 'App.svelte');
  const app = instantiate(root + 'App.svelte', ready, resolve);
  for (const path of compiled.keys()) if (path.startsWith(root) && !Object.hasOwn(sources, path)) compiled.delete(path);
  return app;
}
