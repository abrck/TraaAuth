import { assetModule, instantiate, moduleKey, sourcePath, types, type Module } from '../shared/modules';
import { compileSource } from './compiler';
import { loadAssets } from '../sources';
import { dependencies } from './dependencies';

const compiled = new Map<string, Module>();

function decodeAsset(path: string, source: string, stamp: string): Module {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  let value: unknown;
  if (ext === 'json') {
    try {
      const bytes = Uint8Array.from(atob(source), c => c.charCodeAt(0));
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch { throw new Error('JSON 格式无效 ' + path); }
  } else {
    if (!Object.hasOwn(types, ext)) throw new Error('不支持导入 ' + path);
    value = 'data:' + types[ext] + ';base64,' + source;
  }
  return assetModule(value, stamp);
}

export async function loadApp(sources: Record<string, string | null>, active?: Map<string, Module>) {
  const ready = new Map<string, Module>();
  const assets: Record<string, string> = {};

  function resolve(name: string, from: string) {
    const key = moduleKey(name, from);
    const dependency = dependencies.get(key);
    if (dependency) return dependency;
    const path = sourcePath(key, sources);
    if (path) return path;
    const ext = key.slice(key.lastIndexOf('.') + 1).toLowerCase();
    if (key.startsWith('/') && (ext === 'json' || Object.hasOwn(types, ext))) return key;
    throw new Error(from + ' 找不到模块 ' + name);
  }

  function prepare(name: string, from: string) {
    const path = resolve(name, from);
    if (typeof path !== 'string' || ready.has(path)) return;
    if (!Object.hasOwn(sources, path)) {
      assets[path] = active?.get(path)?.source ?? '';
      return;
    }
    const source = sources[path];
    if (source === null) throw new Error('无法读取 ' + path);
    let mod = compiled.get(path);
    if (mod?.source !== source) {
      mod = compileSource(path, source);
      compiled.set(path, mod);
    }
    ready.set(path, mod);
    for (const id of mod.imports) prepare(id, path);
  }
  prepare('/src/App.svelte', 'App.svelte');
  const names = Object.keys(assets);
  if (names.length) {
    const changed = await loadAssets(assets);
    for (const path of names) {
      const file = changed[path];
      ready.set(path, file ? decodeAsset(path, file.source, file.stamp) : active!.get(path)!);
    }
  }
  if (active && [...active].every(([path, mod]) => ready.get(path) === mod)) return;
  const app = instantiate('/src/App.svelte', ready, resolve);
  for (const path of compiled.keys()) if (!app.modules.has(path)) compiled.delete(path);
  return app;
}
