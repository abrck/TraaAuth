import type { Component } from 'svelte';

export type Module = {
  source: string;
  css: string;
  imports: string[];
  run: (exports: object, require: (id: string) => object) => void;
};

export const types: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', ico: 'image/x-icon', avif: 'image/avif', woff: 'font/woff', woff2: 'font/woff2',
  otf: 'font/otf', ttf: 'font/ttf',
};

export function moduleKey(name: string, from: string) {
  if (name.startsWith('@vscode-elements/elements/dist/vscode-')) return '@vscode-elements/elements';
  return name.startsWith('.') ? decodeURIComponent(new URL(name, 'https://workspace' + from).pathname) : name;
}

export function sourcePath(key: string, sources: Record<string, string | null>) {
  return [key, key + '.ts', key + '.svelte', key + '/index.ts'].find(file => Object.hasOwn(sources, file));
}

export function assetModule(value: unknown, stamp: string): Module {
  return {
    source: stamp, css: '', imports: [],
    run(exports) { Object.assign(exports, { __esModule: true, default: value }); },
  };
}

// 编译结果可复用。每次挂载单独实例化模块，循环引用先登记 exports。
export function instantiate(entryPath: string, ready: Map<string, Module>,
    resolve: (name: string, from: string) => string | object) {
  const modules = new Map<string, Module>();
  const instances = new Map<string, Record<string, unknown>>();
  function requireFrom(name: string, from: string): object {
    const path = resolve(name, from);
    if (typeof path !== 'string') return path;
    const existing = instances.get(path);
    if (existing) return existing;
    const mod = ready.get(path);
    if (!mod) throw new Error('模块未加载 ' + path);
    const exports: Record<string, unknown> = {};
    instances.set(path, exports);
    modules.set(path, mod);
    mod.run(exports, (id: string) => requireFrom(id, path));
    return exports;
  }

  const entry = requireFrom(entryPath, 'App.svelte') as { default: Component };
  const css = [...modules.values()].map(mod => mod.css).join('\n');
  return { App: entry.default, css, modules };
}
