<script lang="ts">
  import { onMount } from 'svelte';
  import { on } from 'svelte/events';
  import Minus from '@lucide/svelte/icons/minus';
  import Square from '@lucide/svelte/icons/square';
  import Copy from '@lucide/svelte/icons/copy';
  import X from '@lucide/svelte/icons/x';
  import MenuBar from '../shared/workbench/MenuBar.svelte';
  import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';
  import { appIcon, appWindow } from '../../host/window';
  import type { Menu } from './commands';

  let { title, dirty, menus, command }: {
    menus: Menu[];
    title?: string;
    dirty?: boolean;
    command: (action: string) => void;
  } = $props();

  let maximized = $state(false);
  let focused = $state(document.hasFocus());

  async function syncWindow() {
    maximized = await appWindow.isMaximized();
  }
  onMount(() => { void syncWindow(); });

  $effect(() => {
    const label = (dirty ? '● ' : '') + (title ? title + ' · ' : '') + 'TraaAuth';
    void appWindow.setTitle(label);
  });
</script>

<svelte:window onresize={syncWindow}
  onblur={() => focused = false} onfocus={() => focused = true} />

<header data-tauri-drag-region class:inactive={!focused}>
  <div class="left">
    <img src={appIcon} alt="" width="16" height="16" draggable="false" />
    <MenuBar {menus} {command} />
  </div>
  <span class="window-title">{dirty ? '● ' : ''}{title ? title + ' - ' : ''}TraaAuth</span>
  <div class="controls">
    <vscode-toolbar-button label="最小化" title="最小化"
      {@attach (node: HTMLElement) => on(node, 'click', () => appWindow.minimize())}>
      <span><Minus size={14} /></span>
    </vscode-toolbar-button>
    <vscode-toolbar-button label={maximized ? '还原' : '最大化'} title={maximized ? '还原' : '最大化'}
      {@attach (node: HTMLElement) => on(node, 'click', () => appWindow.toggleMaximize())}>
      <span>{#if maximized}<Copy size={13} />{:else}<Square size={12} />{/if}</span>
    </vscode-toolbar-button>
    <vscode-toolbar-button class="close" label="关闭" title="关闭"
      {@attach (node: HTMLElement) => on(node, 'click', () => appWindow.close())}>
      <span><X size={15} /></span>
    </vscode-toolbar-button>
  </div>
</header>

<style>
  header {
    grid-column: 1 / -1;
    display: grid;
    grid-template-columns: 1fr minmax(0, auto) 1fr;
    align-items: center;
    background: var(--vscode-titleBar-activeBackground);
    color: var(--vscode-titleBar-activeForeground);
    box-shadow: inset 0 -1px var(--vscode-titleBar-border, transparent);
    user-select: none;
  }

  .inactive {
    background: var(--vscode-titleBar-inactiveBackground);
    color: var(--vscode-titleBar-inactiveForeground);
  }

  .left, .controls { display: flex; align-items: center; }
  .left { justify-self: start; }
  img { margin-inline: 10px; }

  .window-title {
    pointer-events: none;
    max-width: max(0px, 100vw - 440px);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: 12px;
  }

  .controls { justify-self: end; --vscode-foreground: currentColor; }
  .controls span { display: grid; place-items: center; width: 36px; height: var(--title-height); }
  .controls .close:hover { --vscode-foreground: white; --vscode-toolbar-hoverBackground: #e81123; }

</style>
