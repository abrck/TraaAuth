<script lang="ts">
  import MenuBar from './shared/workbench/MenuBar.svelte';
  import Minus from '@lucide/svelte/icons/minus';
  import Square from '@lucide/svelte/icons/square';
  import Copy from '@lucide/svelte/icons/copy';
  import X from '@lucide/svelte/icons/x';
  import Settings from '@lucide/svelte/icons/settings';
  import Server from '@lucide/svelte/icons/server';
  import Database from '@lucide/svelte/icons/database';
  import FileTerminal from '@lucide/svelte/icons/file-terminal';
  import Files from '@lucide/svelte/icons/files';
  import LayoutGrid from '@lucide/svelte/icons/layout-grid';
  import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import FileText from '@lucide/svelte/icons/file-text';
  import Monitor from '@lucide/svelte/icons/monitor';
  import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';
  import { on } from 'svelte/events';
  import { pagePath, licensesPath } from './Remote.svelte';
  import { workspace } from '../host/workspace.svelte';

  let { scope, visible, panel, active, togglePanel, open, command, enabled, name, dirty }: {
    name?: string; dirty?: boolean;
    scope?: string; visible: boolean; panel: 'explorer' | 'software'; active?: string;
    togglePanel: (panel: 'explorer' | 'software') => void;
    command: (value: string) => void; enabled: boolean;
    open: (path: string) => void;
  } = $props();
  const launcher = $derived(workspace.snapshot.launcher);
  const legacy = $derived(scope && workspace.snapshot.entries.includes('/resources/' + scope + '/App.svelte'));
  const activity = [
    { path: 'app:activity', label: '会话', Icon: Monitor },
    { path: 'app:devices', label: '绑定设备', Icon: Server },
    { path: 'app:audit', label: '操作记录', Icon: FileText },
  ];
  const navigation = $derived(launcher ? [
    { path: 'list', label: '软件列表', Icon: Server },
  ] : scope ? [
    { path: pagePath(scope), label: '概览', Icon: LayoutDashboard },
    { path: licensesPath(scope), label: '卡密管理', Icon: KeyRound },
    ...activity,
    { path: 'app:data', label: '自定义数据', Icon: Database },
    { path: 'app:diagnostics', label: '运行诊断', Icon: FileTerminal },
    ...(legacy ? [{ path: 'app:page', label: '自定义页面', Icon: LayoutGrid }] : []),
  ] : [
    { path: 'app:dashboard', label: '仪表盘', Icon: LayoutDashboard },
    { path: 'app:cards', label: '卡密管理', Icon: KeyRound },
    ...activity,
  ]);

  const menus = $derived([
    { label: '文件', key: 'f', items: launcher ? [{ label: '创建软件', value: 'create' }] : [
      { label: '新建文件', value: 'new-file', keybinding: 'Ctrl+N' },
      { label: '新建文件夹', value: 'new-folder', keybinding: 'Ctrl+Shift+N' },
      { separator: true },
      { label: '保存', value: 'save', keybinding: 'Ctrl+S' },
      { label: '关闭编辑器', value: 'close-tab', keybinding: 'Ctrl+W' },
      { separator: true },
      { label: '软件设置', value: 'settings', keybinding: 'Ctrl+,' },
      { separator: true },
      { label: '编辑 main.lua', value: 'source' },
      ...(enabled ? [{ label: '试运行 main.lua', value: 'run' }] : []),
    ] },
    { label: '编辑', key: 'e', items: launcher ? [{ label: '全选', value: 'selectAll', keybinding: 'Ctrl+A' }] : [
      { label: '剪切', value: 'cut', keybinding: 'Ctrl+X' },
      { label: '复制', value: 'copy', keybinding: 'Ctrl+C' },
      { label: '粘贴', value: 'paste', keybinding: 'Ctrl+V' },
      { separator: true },
      { label: '全选', value: 'selectAll', keybinding: 'Ctrl+A' },
    ] },
    { label: '查看', key: 'v', items: launcher ? [{ label: '刷新', value: 'refresh' }] : [
      { label: '概览', value: 'overview' },
      { label: '资源管理器', value: 'explorer' },
      { label: '切换侧栏', value: 'toggle-sidebar', keybinding: 'Ctrl+B' },
      { label: '刷新', value: 'refresh' },
    ] },
    { label: '帮助', key: 'h', items: [{ label: '键盘快捷键', value: 'shortcuts' }] },
  ]);
  let focused = $state(document.hasFocus());

  // 只有独立桌面窗口会提供标题栏信息。普通浏览器保留自身的窗口操作。
  const frame = (window as Window & { traaFrame?: { server: string } }).traaFrame;
  const server = frame?.server ?? location.host;
  const title = $derived((dirty ? '● ' : '') + (name ? name + ' · ' : '') + server + ' - TraaAuth');
  let maximized = $state(false);
  $effect(() => {
    document.title = title;
  });
  $effect(() => {
    if (!frame) return;
    const sync = () => maximized = document.documentElement.hasAttribute('data-maximized');
    sync();
    return on(window, 'traa-frame-resized', sync);
  });
</script>

<svelte:window onblur={() => focused = false} onfocus={() => focused = true} />

  <header data-window-bar={frame ? true : undefined} class:inactive={!focused}>
    <div class="left">
      <img src="/icon-192.png" alt="" width="16" height="16" draggable="false" />
      <MenuBar {menus} {command} />
    </div>
    <span class="window-title">{title}</span>
    {#if frame}
      <div class="controls">
        <vscode-toolbar-button data-window-action="minimize" label="最小化" title="最小化">
          <span><Minus size={14} /></span>
        </vscode-toolbar-button>
        <vscode-toolbar-button data-window-action="maximize" label={maximized ? '还原' : '最大化'} title={maximized ? '还原' : '最大化'}>
          <span>{#if maximized}<Copy size={13} />{:else}<Square size={12} />{/if}</span>
        </vscode-toolbar-button>
        <vscode-toolbar-button data-window-action="close" class="close" label="关闭" title="关闭">
          <span><X size={15} /></span>
        </vscode-toolbar-button>
      </div>
    {/if}
  </header>
  <nav aria-label="活动栏">
    {#if !scope && !launcher}
      <vscode-toolbar-button label="资源管理器" title="资源管理器" toggleable
        checked={visible && panel === 'explorer'} class={{ current: visible && panel === 'explorer' }}
        {@attach (button: HTMLElement) => on(button, 'change', () => togglePanel('explorer'))}>
        <Files size={24} strokeWidth={1.5} />
      </vscode-toolbar-button>
      <vscode-toolbar-button label="软件" title="软件" toggleable
        checked={visible && panel === 'software'} class={{ current: visible && panel === 'software' }}
        {@attach (button: HTMLElement) => on(button, 'change', () => togglePanel('software'))}>
        <LayoutGrid size={24} strokeWidth={1.5} />
      </vscode-toolbar-button>
    {/if}
    {#each navigation as { path, label, Icon }, index}
      <vscode-toolbar-button {label} title={label} class={{ current: active === path }}
        {@attach (button: HTMLElement) => on(button, 'click', () => open(path))}>
        <Icon size={24} strokeWidth={1.5} />
      </vscode-toolbar-button>
      {#if scope && index === 0}
        <vscode-toolbar-button label="资源管理器" title="资源管理器" toggleable checked={visible} class={{ current: visible }}
          {@attach (button: HTMLElement) => on(button, 'change', () => togglePanel('software'))}>
          <Files size={24} strokeWidth={1.5} />
        </vscode-toolbar-button>
      {/if}
    {/each}
    {#if scope}
      <vscode-toolbar-button class="settings" label="软件设置" title="软件设置"
        {@attach (button: HTMLElement) => on(button, 'click', () => command('settings'))}>
        <Settings size={24} strokeWidth={1.5} />
      </vscode-toolbar-button>
    {/if}
  </nav>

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

  nav {
    display: flex;
    flex-direction: column;
    align-items: center;
    background: var(--vscode-activityBar-background);
    border-right: 1px solid var(--vscode-activityBar-border);
    --vscode-foreground: var(--vscode-activityBar-inactiveForeground);
    --vscode-toolbar-hoverBackground: transparent;
    --vscode-toolbar-activeBackground: transparent;
    --vscode-inputOption-activeBackground: transparent;
    --vscode-inputOption-activeBorder: transparent;
    --vscode-inputOption-activeForeground: var(--vscode-activityBar-foreground);
  }

  nav vscode-toolbar-button {
    position: relative;
    height: 48px;
  }

  nav .settings { margin-top: auto; }

  nav :global(svg) {
    margin-inline: 7px;
  }

  nav vscode-toolbar-button:hover {
    --vscode-foreground: var(--vscode-activityBar-foreground);
  }

  nav .current::before {
    content: '';
    position: absolute;
    inset: 0 auto 0 0;
    border-left: 2px solid var(--vscode-activityBar-activeBorder, var(--vscode-activityBar-foreground));
    pointer-events: none;
  }
</style>
