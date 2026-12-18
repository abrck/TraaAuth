import type { Module } from '../shared/modules';
import { compileError, transformSource } from '../shared/compiler';

export async function compileSource(path: string, source: string): Promise<Module> {
  try {
    const { code, css, imports } = transformSource(path, source, path.startsWith('/resources/') ? true : undefined);
    // 在当前管理窗口内加载编译结果，不开启全局 eval。
    const blob = new Blob(['export default function(exports, require) {\n', code, '\n}'], { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    try {
      const { default: run } = await import(/* @vite-ignore */ url);
      return { run, css, source, imports };
    } finally { URL.revokeObjectURL(url); }
  } catch (error) {
    throw compileError(path, error);
  }
}
