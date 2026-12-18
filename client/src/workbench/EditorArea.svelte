<script lang="ts">
  import type { Snippet } from 'svelte';
  import { on } from 'svelte/events';
  import Home from '@lucide/svelte/icons/house';
  import Server from '@lucide/svelte/icons/server';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import type { SourceFile } from './SourceFile.svelte';
  import type { ServerTab } from './ServerTab.svelte';
  import ServerResources from './ServerResources.svelte';
  import FileIcon from '../shared/workbench/FileIcon.svelte';
  import Tabs from '../shared/workbench/Tabs.svelte';
  import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';

  let { tabs, selected, select, close, preview, open, move, reveal, focusRequest,
    settings, quickStart, titleFor, dark, files, sources, previews, error, panelFor }: {
    panelFor: (path: string) => ServerTab | undefined;
    quickStart?: Snippet<[string]>;
    titleFor?: (path: string) => string | undefined;
    dark: boolean;
    files: Record<string, SourceFile>;
    previews: Record<string, {size: number; image?: string; large?: boolean}>;
    tabs: string[];
    selected: number;
    select: (path: string) => void;
    close: (paths: string[]) => void;
    preview: string;
    open: (path: string) => void;
    move: (path: string, target: number) => void;
    reveal: (path: string) => void;
    focusRequest: number;
    settings?: Snippet;
    sources: Record<string, string | null>;
    error: string;
  } = $props();

  function breadcrumbs(path: string) {
    return path.slice(1).split('/').map((name, index, parts) => ({
      name,
      target: index === parts.length - 1 ? path : '/' + parts.slice(0, index + 1).join('/') + '/',
    }));
  }

  function describe(path: string) {
    const panel = panelFor(path);
    const label = titleFor?.(path);
    return {
      name: label ?? path.slice(path.lastIndexOf('/') + 1),
      title: panel ? panel.title + path.slice(panel.key.length) : label ?? path,
      revealLabel: path.startsWith('/') || panel ? '在资源管理器中显示' : undefined,
    };
  }
</script>

<Tabs {tabs} {selected} {select} {close} {preview} {open} {move} {reveal} {files} {describe}>
  {#snippet icon(path: string)}
    {#if path === '快速开始'}
      <Home size={16} />
    {:else if path.startsWith('app:software-') || path.startsWith('app:database-') || path.startsWith('app:logs-')}
      <Server size={16} />
    {:else}
      <FileIcon {path} />
    {/if}
  {/snippet}
  {#snippet children(path: string, index: number, name: string)}
    {@const panel = panelFor(path)}
    {@const local = panel ? path.slice(panel.key.length) : path}
    {@const previewFile = panel ? panel.previews[local] : previews[path]}
    {@const file = files[path]}
    <vscode-tab-panel class:remote={!!panel}>
      {#if panel}<ServerResources {panel} {file} path={local} />{/if}
      {#if quickStart && (path === '快速开始' || path.startsWith('app:software-') || path.startsWith('app:database-') || path.startsWith('app:logs-'))}
        {@render quickStart(path)}
      {:else if path === '设置' && settings}
        {@render settings()}
      {:else if file}
        <nav aria-label="文件路径">
          {#each breadcrumbs(local) as { name: part, target }, i (target)}
            {#if i}<ChevronRight size={16} />{/if}
            <vscode-toolbar-button title={'在资源管理器中显示 ' + part}
              {@attach (button: HTMLElement) => on(button, 'click', () => reveal((panel?.key ?? '') + target))}>
              {#if target === local}<FileIcon {path} />{/if}
              <span class="filename">{part}</span>
            </vscode-toolbar-button>
          {/each}
        </nav>
        <div class="editor"
          {@attach (node: HTMLElement) => file.mount(node, () => dark, () => selected === index ? focusRequest : 0)}></div>
      {:else if previewFile}
        {@const resource = previewFile}
        <div class="preview-file">
          {#if resource.image}
            <img src={resource.image} alt={name} />
          {:else}
            <p role="status">{resource.large ? '文件过大，无法预览' : '二进制文件'} · {resource.size.toLocaleString()} 字节</p>
          {/if}
        </div>
      {:else if panel && (panel.issue || panel.errors[local] || !panel.online)}
        <!-- 维护提示和重试入口已显示在文件上方。 -->
      {:else if !panel && (error || sources[path] === null)}
        <p role="alert">{error || '无法读取文件'}</p>
      {:else}
        <p role="status">正在读取…</p>
      {/if}
    </vscode-tab-panel>
  {/snippet}
</Tabs>

<style>
  .preview-file {
    display: grid;
    place-items: center;
    height: 100%;
    overflow: auto;
    background: var(--vscode-editor-background);
  }
  .preview-file img { max-width: 100%; max-height: 100%; }

  .filename {
    display: block;
    max-width: calc(100cqi - 72px);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  vscode-tab-panel {
    position: sticky;
    left: 0;
    overflow: auto;
    background: var(--vscode-editor-background);
  }

  nav {
    display: flex;
    align-items: center;
    height: 22px;
    padding-inline: 10px;
    white-space: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
    color: var(--vscode-breadcrumb-foreground);
    background: var(--vscode-breadcrumb-background);
    --vscode-foreground: var(--vscode-breadcrumb-foreground);
    --vscode-toolbar-hoverBackground: transparent;
  }

  nav vscode-toolbar-button:hover { --vscode-foreground: var(--vscode-breadcrumb-focusForeground); }
  nav :global(svg) { flex-shrink: 0; }
  nav vscode-toolbar-button :global(svg) { margin-right: 5px; }

  @container (max-width: 320px) {
    nav vscode-toolbar-button:not(:last-child), nav > :global(svg) { display: none; }
  }
  p { margin: 0; padding: 12px 16px; }

  vscode-tab-panel.remote:not(:global([hidden])) { display: flex; flex-direction: column; }
  .remote .editor, .remote .preview-file { flex: 1; min-height: 0; height: auto; }
  .editor { height: calc(100% - 22px); }
  .editor :global(.cm-editor) { height: 100%; }
  .editor :global(.cm-scroller) {
    line-height: 20px;
    scrollbar-color: var(--vscode-scrollbarSlider-background) transparent;
    scrollbar-width: thin;
  }
  .editor :global(.cm-lineNumbers .cm-gutterElement) { min-width: 5ch; padding-inline: 8px 12px; }
  .editor :global(.cm-activeLineGutter) {
    color: var(--vscode-editorLineNumber-activeForeground);
    background: var(--vscode-editorGutter-background);
  }
  .editor :global(.cm-activeLine) {
    background: var(--vscode-editor-lineHighlightBackground, transparent);
    outline: 1px solid var(--vscode-editor-lineHighlightBorder, transparent);
    outline-offset: -1px;
  }
</style>
