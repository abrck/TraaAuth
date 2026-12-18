import type { SourceFile } from '../src/workbench/SourceFile.svelte';

// 只在当前窗口中交接状态，不将未保存的源码写入持久存储。
export const editor = { attached: false, files: {} as Record<string, SourceFile> };
export const session = {
  tabs: ['快速开始'], recent: ['快速开始'], preview: '',
  width: 240, visible: false, explorerOpen: true,
  remoteVisible: true,
  get files() { editor.attached = true; return editor.files; },
  set files(files) { editor.files = files; editor.attached = false; },
  expanded: new Set(['/src/', '/lua/']),
};

export const runtime = $state({ error: '', returnToClient: undefined as (() => void) | undefined });
