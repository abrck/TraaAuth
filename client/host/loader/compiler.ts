import type { Module } from '../shared/modules';
import { compileError, transformSource } from '../shared/compiler';

export function compileSource(path: string, source: string): Module {
  try {
    const { code, css, imports } = transformSource(path, source, true);
    // 仅执行本地工作区中由 App.svelte 引用的源码，require 由宿主提供。
    const run = new Function('exports', 'require', code + '\n//# sourceURL=' + encodeURI(path)) as Module['run'];
    return { run, css, source, imports };
  } catch (error) {
    throw compileError(path, error);
  }
}
