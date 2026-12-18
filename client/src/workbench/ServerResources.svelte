<script lang="ts">
  import { on } from 'svelte/events';
  import type { SourceFile } from './SourceFile.svelte';
  import type { ServerTab } from './ServerTab.svelte';

  let { panel, file, path }: { panel: ServerTab; file?: SourceFile; path: string } = $props();
  const issue = $derived(!panel.online ? '连接已断开，请重新连接原服务器' : panel.issue || panel.errors[path]);
</script>

<header>
  {#if issue}
    <span role="alert">{issue}</span>
    {#if panel.online}<vscode-button secondary disabled={panel.loading}
      {@attach (el: HTMLElement) => on(el, 'click', () => void (panel.issue ? panel.refresh() : panel.read(path)))}>重试</vscode-button>{/if}
  {:else if file}
    <span role="status">{file.readOnly ? '只读，文件不在维护范围内' : file.saving ? '正在保存…' : panel.feedback[path] || panel.impact(path)}</span>
  {/if}
  {#if file && !file.readOnly}
    <vscode-button disabled={!!issue || !panel.workspace || !file.dirty || file.saving}
      {@attach (el: HTMLElement) => on(el, 'click', () => void panel.save(file))}>保存</vscode-button>
    {#if file.dirty}<vscode-button secondary disabled={!panel.online || file.saving}
      {@attach (el: HTMLElement) => on(el, 'click', () => void panel.read(path, true))}>核对远端</vscode-button>{/if}
  {/if}
</header>

{#if panel.comparison && panel.comparison.file === file}
  <dialog aria-label="核对远端" {@attach (el: HTMLDialogElement) => { el.showModal(); }} onclose={() => panel.comparison = undefined}>
    <strong>服务器版本 · {panel.title} {panel.comparison.file.path}</strong>
    <pre>{panel.comparison.text}</pre>
    <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => panel.comparison = undefined)}>保留草稿</vscode-button>
    <vscode-button {@attach (el: HTMLElement) => on(el, 'click', () => panel.useRemote())}>采用服务器版本</vscode-button>
  </dialog>
{/if}

<style>
  header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 4px 10px; overflow-wrap: anywhere; }
  span { margin-right: auto; }
  [role=alert] { color: var(--vscode-errorForeground); }
  dialog { background: var(--vscode-editorWidget-background); color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border); }
  pre { overflow: auto; max-height: 65vh; max-width: 75vw; user-select: text; }
</style>
