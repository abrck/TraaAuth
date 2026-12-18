<script lang="ts">
  import type { Snippet } from 'svelte';
  import { on } from 'svelte/events';
  import X from '@lucide/svelte/icons/x';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import type { SourceFile } from './SourceFile.svelte';
  import { resourceRoot, type Remote } from './Remote.svelte';
  import FileText from '@lucide/svelte/icons/file-text';
  import Server from '@lucide/svelte/icons/server';
  import Database from '@lucide/svelte/icons/database';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
  import LayoutGrid from '@lucide/svelte/icons/layout-grid';
  import FileTerminal from '@lucide/svelte/icons/file-terminal';
  import Monitor from '@lucide/svelte/icons/monitor';
  import Action from './Action.svelte';
  import FileIcon from './shared/workbench/FileIcon.svelte';
  import Tabs from './shared/workbench/Tabs.svelte';
  import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';

  let { tabs, selected, select, close, preview, open, move, reveal, retry, focusRequest,
    dark, files, previews, remote, software }: {
    remote: Remote;
    software: Snippet<[string]>;
    dark: boolean;
    files: Record<string, SourceFile>;
    previews: Record<string, {size: number; image?: string; large: boolean}>;
    tabs: string[];
    selected: number;
    select: (path: string) => void;
    close: (paths: string[]) => void;
    preview: string;
    open: (path: string) => void;
    move: (path: string, target: number) => void;
    reveal: (path: string) => void;
    retry: (path: string) => void;
    focusRequest: number;
  } = $props();

  function breadcrumbs(path: string) {
    if (path.startsWith('app:')) {
      const app = remote.find(path);
      const file = { name: 'main.lua', target: path };
      return app ? [{ name: app.name, target: resourceRoot(app.id) }, file] : [file];
    }
    const app = remote.resourceOwner(path);
    const root = app ? resourceRoot(app.id) : '/';
    const parts = path.slice(root.length).split('/').map((name, index, parts) => ({
      name,
      target: index === parts.length - 1 ? path : root + parts.slice(0, index + 1).join('/') + '/',
    }));
    return app ? [{ name: app.name, target: root }, ...parts] : parts;
  }

  function revealLabel(path: string) {
    return remote.scope || !remote.resourceOwner(path) ? '在资源管理器中显示' : '在软件中显示';
  }

  function describe(path: string) {
    const name = remote.label(path);
    return {
      name, title: path.startsWith('app:') ? name : path,
      revealLabel: path.startsWith('/') || (files[path] && path !== 'app:data') ? revealLabel(path) : undefined,
    };
  }
</script>

<Tabs {tabs} {selected} {select} {close} {preview} {open} {move} {reveal} {files} {describe}>
  {#snippet icon(path: string)}
    {#if path === 'app:data'}<Database size={16} />
    {:else if path === 'app:diagnostics'}<FileTerminal size={16} />
    {:else if path === 'app:activity'}<Monitor size={16} />
    {:else if path === 'app:devices'}<Server size={16} />
    {:else if path === 'app:audit'}<FileText size={16} />
    {:else if path === 'app:page'}<LayoutGrid size={16} />
    {:else if path === 'app:cards' || path.startsWith('app:') && path.endsWith('/licenses')}<KeyRound size={16} />
    {:else if !files[path] && path.startsWith('app:')}<LayoutDashboard size={16} />
    {:else}<FileIcon {path} />{/if}
  {/snippet}
  {#snippet children(path: string, index: number, name: string)}
    {@const file = files[path]}
    <vscode-tab-panel>
      {#if path === 'app:data' || (!file && path.startsWith('app:'))}
        {@render software(path)}
      {:else if previews[path]}
        {@const resource = previews[path]}
        <div class="preview-file">
          {#if resource.image}
            <img src={resource.image} alt={name} />
          {:else}
            <p role="status">{resource.large ? '文件过大，无法预览' : '二进制文件'} · {resource.size.toLocaleString()} 字节</p>
          {/if}
        </div>
      {:else if file}
        <nav aria-label="文件路径">
          {#each breadcrumbs(path) as { name: part, target }, i (target)}
            {#if i}<ChevronRight size={16} />{/if}
            <vscode-toolbar-button title={revealLabel(path) + ' ' + part}
              {@attach (button: HTMLElement) => on(button, 'click', () => reveal(target))}>
              {#if target === path}<FileIcon {path} />{/if}
              <span class="filename">{part}</span>
            </vscode-toolbar-button>
          {/each}
        </nav>
        {@const server = file.comparing && file.incoming}
        <div class="editors" class:comparing={!!server}>
          {#if server}
            <section aria-label="服务器版本">
              <header>
                <span>服务器版本</span>
                <Action title="替换本地草稿，可撤销" click={() => file.resolveChange(server, true)}>采用服务器版本</Action>
              </header>
              <div class="editor" {@attach (node: HTMLElement) => server.mount(node, () => dark, () => 0)}></div>
            </section>
          {/if}
          <section aria-label={server ? '本地草稿' : name}>
            {#if server}
              <header>
                <span>本地草稿</span>
                <Action primary title="保留草稿，稍后手动保存" click={() => file.resolveChange(server, false)}>完成合并</Action>
                <vscode-toolbar-button label="关闭比较" title="关闭比较"
                  {@attach (el: HTMLElement) => on(el, 'click', () => file.closeComparison())}><X size={16} /></vscode-toolbar-button>
              </header>
            {:else if file.conflict}
              <header>
                <span>{file.conflict}</span>
                {#if file.incoming}
                  <Action click={() => { file.comparing = true; select(path); }}>比较更改</Action>
                {:else}
                  <Action click={() => retry(path)}>重新读取</Action>
                {/if}
              </header>
            {/if}
            <div class="editor"
              {@attach (node: HTMLElement) => file.mount(node, () => dark, () => selected === index ? focusRequest : 0)}></div>
          </section>
        </div>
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

  .editors { display: grid; height: calc(100% - 22px); grid-template: minmax(0, 1fr) / minmax(0, 1fr); }
  .comparing { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .comparing section + section { border-inline-start: 1px solid var(--vscode-editorGroup-border); }
  @container (max-width: 670px) {
    .comparing { grid-template: repeat(2, minmax(0, 1fr)) / minmax(0, 1fr); }
    .comparing section + section { border-inline-start: 0; border-top: 1px solid var(--vscode-editorGroup-border); }
  }
  section { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  header { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 4px 8px; }
  header span { margin-inline-end: auto; overflow-wrap: anywhere; }
  .editor { flex: 1; min-height: 0; }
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
