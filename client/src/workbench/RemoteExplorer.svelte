<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { on } from 'svelte/events';
  import Plus from '@lucide/svelte/icons/plus';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import '@vscode-elements/elements/dist/vscode-button/index.js';
  import '@vscode-elements/elements/dist/vscode-form-group/index.js';
  import '@vscode-elements/elements/dist/vscode-label/index.js';
  import '@vscode-elements/elements/dist/vscode-textfield/index.js';
  import '@vscode-elements/elements/dist/vscode-tree/index.js';
  import '@vscode-elements/elements/dist/vscode-tree-item/index.js';
  import '@vscode-elements/elements/dist/vscode-collapsible/index.js';
  import '@vscode-elements/elements/dist/vscode-context-menu/index.js';
  import { callLua, connectedTargets, openServer, type Login, type Target, type Software } from '../../host/sources';
  import { session } from '../../host/session.svelte';
  import SideBar from './SideBar.svelte';
  import type { MenuItems } from './commands';
  import { address, displayName, serverKey, type ServerTab } from './ServerTab.svelte';

  type Field = HTMLElementTagNameMap['vscode-textfield'];
  const storage = 'traaauth.targets';
  let { targets = $bindable(), connected = $bindable(), connecting = $bindable(), failure = $bindable(), entered, saved, forget,
    panels, active, open, changeResource, actions }: {
    panels: Record<string, ServerTab>; active?: string; actions: MenuItems;
    open: (path: string, mode: 'preview' | 'keep' | 'edit') => void;
    changeResource: (path: string, next?: { parent: string; name: string }, server?: ServerTab) => Promise<string | undefined>;
    targets: Target[]; connected: string[]; connecting: string;
    failure?: { id: string; message: string };
    entered: (target: Target, apps: Software[]) => void;
    saved: () => void; forget: (id: string) => void;
  } = $props();

  const view = session as typeof session & { targetsOpen?: boolean };
  let remote: HTMLElementTagNameMap['vscode-collapsible'];
  const nodes: Record<string, HTMLElementTagNameMap['vscode-collapsible']> = {};
  export function showResources(target: Target) {
    const id = target.id;
    const panel = panels[serverKey(target)];
    if (panel) panel.targetOpen = true;
    remote.open = true;
    if (nodes[id]) {
      nodes[id].open = true;
      nodes[id].scrollIntoView({ block: 'nearest' });
    }
  }

  export function add() { return promptLogin('add'); }
  export function selectServer(target: Target) {
    if (busy) return;
    if (!connected.includes(target.id)) return promptLogin('login', target);
    return perform(() => connect(target));
  }

  let busy = $state(false);
  let issue = $state('');
  let menu: HTMLElementTagNameMap['vscode-context-menu'];
  let selected: Target;
  let dialog: HTMLDialogElement;
  let primary = $state<HTMLElementTagNameMap['vscode-button']>()!;
  let mode = $state<'add' | 'login' | 'edit'>();
  let current = $state<Target>();
  let localName = $state<Field>()!;
  let host = $state<Field>()!;
  let port = $state<Field>()!;
  let token = $state<Field>()!;

  export async function refresh() {
    try {
      targets = JSON.parse(localStorage.getItem(storage) ?? '[]');
      connected = await connectedTargets();
    } catch (reason) {
      issue = String(reason);
    }
  }

  onMount(() => {
    // 首页也能打开连接表单，弹窗不能跟随侧栏一起隐藏。
    const modal = dialog;
    document.body.append(modal);
    void refresh();
    const unlisten = on(window, 'focus', () => void refresh());
    return () => { unlisten(); modal.remove(); };
  });

  function persist(items: Target[]) {
    localStorage.setItem(storage, JSON.stringify(items));
    targets = items;
  }

  function remember(target: Target) {
    persist([target, ...targets.filter(item => item.id !== target.id)]);
    failure = undefined;
  }

  async function promptLogin(action: 'add' | 'login' | 'edit', target?: Target) {
    issue = '';
    current = target;
    mode = action;
    await tick();
    dialog.showModal();
    const field = action === 'login' ? token : host;
    await field.updateComplete;
    field.wrappedElement.focus();
  }

  function dismiss() {
    dialog.close();
    mode = undefined;
    issue = '';
  }

  function cancel() {
    if (busy) return;
    dismiss();
  }

  async function perform(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    issue = '';
    try {
      await action();
    } catch (reason) {
      issue = reason instanceof Error ? reason.message : String(reason);
      if (connecting) {
        failure = { id: connecting, message: issue };
        connected = await connectedTargets();
      }
    } finally {
      busy = false;
      connecting = '';
    }
  }

  async function connect(target: Target, login?: Login) {
    connecting = target.id;
    failure = undefined;
    const apps = await openServer(target, login);
    remember(target);
    if (mode) dismiss();
    connected = await connectedTargets();
    entered(target, apps);
  }

  async function submit(saveOnly = false) {
    let target: Target;
    if (mode === 'login' && current) target = current;
    else {
      const result = await callLua<Target>('server_target', {
        id: current?.id ?? crypto.randomUUID(), host: host.value, port: port.value,
      });
      if (result.error) throw new Error(result.error);
      target = result.value;
      target.name = localName.value.trim() || undefined;
      if (saveOnly || mode === 'edit') {
        if (current && address(current) !== address(target)) forget(current.id);
        remember(target);
        dismiss();
        if (saveOnly) saved();
        return;
      }
    }
    if (!token.value) throw new Error('请输入管理令牌');
    await connect(target, { token: token.value });
  }

  function context(event: MouseEvent, target: Target) {
    event.preventDefault();
    if (busy || connected.includes(target.id)) return;
    selected = target;
    menu.data = [{ label: '编辑服务器', value: 'edit' }, { label: '移除服务器', value: 'remove' }];
    menu.show = true;
    menu.updateComplete.then(() => {
      menu.style.left = Math.min(event.clientX, innerWidth - menu.offsetWidth) + 'px';
      menu.style.top = Math.min(event.clientY, innerHeight - menu.offsetHeight) + 'px';
    });
  }

  function choose(action: string) {
    if (action === 'edit') return promptLogin('edit', selected);
    if (failure?.id === selected.id) failure = undefined;
    forget(selected.id);
    persist(targets.filter(item => item.id !== selected.id));
  }
</script>

<header>服务器</header>
<vscode-collapsible heading="服务器" bind:this={remote} open={view.targetsOpen ?? true} always-show-header-actions
  {@attach (node: HTMLElementTagNameMap['vscode-collapsible']) => () => { view.targetsOpen = node.open; }}>
  <vscode-toolbar-button slot="actions" label="添加服务器" title="添加服务器" disabled={busy || undefined}
    {@attach (node: HTMLElement) => on(node, 'click', () => void promptLogin('add'))}><Plus size={16} /></vscode-toolbar-button>
  <vscode-toolbar-button slot="actions" label="刷新" title="刷新" disabled={busy || undefined}
    {@attach (node: HTMLElement) => on(node, 'click', () => void refresh())}><RefreshCw size={16} /></vscode-toolbar-button>
  {#each targets as target (target.id)}
    {@const online = connected.includes(target.id)}
    {@const panel = panels[serverKey(target)]}
    {@const action = connecting === target.id ? '正在连接…' : failure?.id === target.id ? '重试连接' : online ? '查看软件' : '连接'}
    <vscode-collapsible bind:this={nodes[target.id]} data-target={target.id} heading={displayName(target)} title={address(target)}
      open={online && (panel?.targetOpen ?? true)} always-show-header-actions
      onvsc-collapsible-toggle={(event: GlobalEventHandlersEventMap['vsc-collapsible-toggle']) => {
        if (panel) panel.targetOpen = event.detail.open;
      }}
      {@attach (node: HTMLElement) => on(node, 'contextmenu', event => context(event, target))}>
      <vscode-toolbar-button slot="actions" label={action} title={action} disabled={busy || undefined}
        {@attach (node: HTMLElement) => on(node, 'click', event => {
          event.stopPropagation();
          void selectServer(target);
        })}><ArrowRight size={16} /></vscode-toolbar-button>
      {#if target.name}<p>{address(target)}</p>{/if}
      {#if online}
        <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => open('app:database-' + serverKey(target), 'edit'))}>数据库结构</vscode-button>
        <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => open('app:logs-' + serverKey(target), 'edit'))}>服务器日志</vscode-button>
      {/if}
      {#if !online}
        <vscode-button secondary disabled={busy} {@attach (node: HTMLElement) => on(node,'click',()=>void selectServer(target))}>{action}</vscode-button>
      {:else if panel?.workspace}
        {@const ws = panel.workspace}
        <SideBar bind:this={panel.tree} files={ws.entries} writable={ws.writable} {actions}
          active={active?.startsWith(panel.key + '/') ? active.slice(panel.key.length) : undefined}
          maintenance={{ panel, protected: ws.protected, create: (parent, name, folder) => panel.create(parent, name, folder) }}
          open={(path, mode) => open(panel.key + path, mode)} refresh={() => panel.refresh()}
          changeResource={(path, next) => changeResource(path, next, panel)}
          command={(id, parent) => {
            if (id === 'refresh') void panel.refresh();
            else if (id === 'new-file' || id === 'new-folder') void panel.tree?.begin(id === 'new-folder', parent);
          }} />
      {:else if panel?.issue}
        <p role="status">{panel.issue}</p>
        <vscode-button secondary disabled={panel.loading} {@attach (el: HTMLElement) => on(el,'click',()=>void panel.refresh())}>重试</vscode-button>
        <vscode-button secondary {@attach (el: HTMLElement) => on(el,'click',()=>void selectServer(target))}>查看软件与帮助</vscode-button>
      {:else}<p role="status">正在读取资源状态…</p>{/if}
    </vscode-collapsible>
  {/each}
  {#if !targets.length}<p>点击右上角的 + 添加服务器。</p>{/if}
  {#if !mode && busy}<p role="status">正在连接…</p>{/if}
  {#if !mode && issue}<p role="alert">{issue}</p>{/if}
</vscode-collapsible>
<vscode-context-menu bind:this={menu}
  onvsc-context-menu-select={(event: GlobalEventHandlersEventMap['vsc-context-menu-select']) => choose(event.detail.value)}></vscode-context-menu>

<dialog bind:this={dialog} aria-labelledby="target-title" oncancel={event => { event.preventDefault(); cancel(); }}>
  {#if mode}
    <form autocomplete="off" onsubmit={event => { event.preventDefault(); void perform(submit); }}>
      <h3 id="target-title">{mode === 'add' ? '添加服务器' : mode === 'edit' ? '编辑服务器' : '连接服务器'}</h3>
      {#if mode === 'login' && current}
        <p>{current.name ? current.name + ' · ' : ''}{address(current)}</p>
      {:else}
        <vscode-form-group variant="vertical">
          <vscode-label for="target-name">本地名称（可选）</vscode-label>
          <vscode-textfield bind:this={localName} id="target-name" value={current?.name ?? ''} readonly={busy}></vscode-textfield>
        </vscode-form-group>
        <div class="address">
          <vscode-form-group variant="vertical">
            <vscode-label for="target-host">地址</vscode-label>
            <vscode-textfield bind:this={host} id="target-host" value={current?.host ?? ''} readonly={busy}></vscode-textfield>
          </vscode-form-group>
          <vscode-form-group variant="vertical">
            <vscode-label for="target-port">端口</vscode-label>
            <vscode-textfield bind:this={port} id="target-port" value={String(current?.port ?? 443)} readonly={busy}></vscode-textfield>
          </vscode-form-group>
        </div>
      {/if}
      {#if mode !== 'edit'}
        <vscode-form-group variant="vertical">
          <vscode-label for="target-token">管理令牌</vscode-label>
          <vscode-textfield bind:this={token} id="target-token" type="password" autocomplete="off" readonly={busy}></vscode-textfield>
        </vscode-form-group>
        <p>令牌由服务端的 <code>TRAAUTH_TOKEN</code> 设置。远程连接需经 HTTPS 代理（默认端口 443），本机可用回环地址（默认端口 8080）。</p>
      {/if}
      {#if issue}<p role="alert">{issue}</p>{/if}
      <div class="actions">
        <vscode-button type="button" secondary disabled={busy} {@attach (node: HTMLElement) => on(node, 'click', cancel)}>取消</vscode-button>
        {#if mode === 'add'}
          <vscode-button type="button" secondary disabled={busy} {@attach (node: HTMLElement) => on(node, 'click', () => void perform(() => submit(true)))}>仅保存地址</vscode-button>
        {/if}
        <vscode-button bind:this={primary} type="submit" disabled={busy}>{busy ? (connecting ? '正在连接…' : '正在处理…') : mode === 'edit' ? '保存' : issue && failure ? '重试连接' : mode === 'add' ? '添加并连接' : '连接'}</vscode-button>
      </div>
    </form>
  {/if}
</dialog>

<style>
  header {
    display: flex;
    align-items: center;
    height: 35px;
    padding-inline: 20px;
    color: var(--vscode-sideBarTitle-foreground);
    font-size: 11px;
  }
  p { margin: 10px 16px; overflow-wrap: anywhere; }
  vscode-context-menu { position: fixed; z-index: 10; }
  dialog {
    width: min(360px, 80vw);
    color: var(--vscode-quickInput-foreground);
    background: var(--vscode-quickInput-background);
    border: 1px solid var(--vscode-widget-border, transparent);
    box-shadow: 0 2px 8px var(--vscode-widget-shadow);
  }
  h3 { margin-top: 0; overflow-wrap: anywhere; }
  dialog p { margin: 10px 0; }
  code { overflow-wrap: anywhere; user-select: text; }
  .address { display: grid; grid-template-columns: minmax(0, 1fr) 80px; gap: 12px; }
  vscode-textfield { width: 100%; }
  .actions { display: flex; flex-wrap: wrap; margin-top: 12px; gap: 8px; justify-content: end; }
  [role='alert'] { color: var(--vscode-errorForeground); }
</style>
