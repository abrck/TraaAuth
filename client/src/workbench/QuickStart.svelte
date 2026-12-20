<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { on } from 'svelte/events';
  import { createSoftware, disconnectServer, openServer, type Software, type Target } from '../../host/sources';
  import { address, displayName, serverKey, type ServerTab } from './ServerTab.svelte';
  import '@vscode-elements/elements/dist/vscode-checkbox/index.js';
  import '@vscode-elements/elements/dist/vscode-textarea/index.js';
  import '@vscode-elements/elements/dist/vscode-button/index.js';
  import '@vscode-elements/elements/dist/vscode-context-menu/index.js';

  type Recent = { server: string; id: string; name: string };
  let { servers, connected, connecting, failure, openedApps, launch, addServer, connect,
    serverId, active, apps, updateApps, resources, database, logs, refresh, home, panels }: {
    logs: (target: Target) => void;
    database: (target: Target) => void;
    panels: Record<string, ServerTab>;
    servers: Target[]; connected: string[]; connecting: string; failure?: { id: string; message: string };
    openedApps: Recent[]; launch: (target: Target, app: Pick<Software, 'id' | 'name'>) => Promise<void>;
    addServer: () => void; connect: (target: Target) => void;
    serverId?: string; active: boolean; apps: Software[]; updateApps: (apps: Software[]) => void;
    resources: (target: Target) => void; refresh: () => Promise<void>; home: () => void;
  } = $props();
  const server = $derived(servers.find(target => target.id === serverId));
  const panel = $derived(server && panels[serverKey(server)]);
  let help = $state(false);
  const available = $derived(!!server && connected.includes(server.id));
  const recent = $derived(openedApps.flatMap(app => {
    const target = servers.find(item => item.id === app.server);
    return target ? [{ app, target }] : [];
  }));

  let retry = $state<Software>();
  let menu = $state<HTMLElementTagNameMap['vscode-context-menu']>()!;
  let invalid = $state(false);
  let issue = $state('');
  let busy = $state(false);
  let dialog = $state<HTMLDialogElement>()!;
  let name = $state<HTMLElementTagNameMap['vscode-textfield']>()!;
  let description = $state<HTMLElementTagNameMap['vscode-textarea']>()!;
  let verify = $state(true);
  let free = $state(false);

  onMount(() => {
    if (serverId) return on(window, 'focus', () => {
      if (active && available && !busy && !dialog.open) void perform(reload);
    });
  });

  async function perform(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    issue = '';
    try { await action(); }
    catch (error) { issue = String(error); }
    finally { busy = false; }
  }

  async function reload() {
    if (server) updateApps(await openServer(server));
  }

  async function enter(app: Software) {
    if (!server) return;
    await launch(server, app);
    if (retry?.id === app.id) retry = undefined;
  }

  async function create() {
    if (!server || !available) throw '请先连接服务器';
    if (!name.value.trim()) {
      invalid = true;
      name.focus();
      return;
    }
    const app = await createSoftware(server.id, name.value.trim(), {
      description: description.value, verify_device: verify, free_mode: free,
    });
    updateApps([...apps, app]);
    dialog.close();
    try { await enter(app); }
    catch (error) { retry = app; issue = String(error); }
  }

  async function showForm() {
    issue = '';
    invalid = false;
    name.value = description.value = '';
    verify = true;
    free = false;
    dialog.showModal();
    await tick();
    name.focus();
  }

  async function showMenu(button: HTMLElement) {
    const rect = button.getBoundingClientRect();
    menu.data = [{ label: '刷新', value: 'refresh' },
      ...(panel?.workspace ? [{ label: '服务器资源', value: 'resources' }] : []),
      { separator: true }, { label: '断开连接', value: 'disconnect' }];
    menu.show = true;
    await menu.updateComplete;
    menu.style.left = Math.max(0, rect.right - menu.offsetWidth) + 'px';
    menu.style.top = rect.bottom + 'px';
  }

  async function select(action: string) {
    if (!server) return;
    if (action === 'refresh') { await reload(); await panel?.refresh(); }
    if (action === 'resources') resources(server);
    if (action === 'disconnect') {
      await disconnectServer(server.id);
      await refresh();
      home();
    }
  }
</script>

{#if !serverId}
  <section aria-label="快速开始">
    <div class="row">
      <h1>快速开始</h1>
      <vscode-button {@attach (el: HTMLElement) => on(el, 'click', addServer)}>添加服务器</vscode-button>
    </div>
    {#if servers.length}
      <h2>最近服务器</h2>
      {#each servers as server (server.id)}
        {@const online = connected.includes(server.id)}
        {@const failed = failure?.id === server.id}
        <div class="row" data-server={server.id}>
          <div><strong>{displayName(server)}</strong>{#if server.name}<span>{address(server)}</span>{/if}</div>
          {#if connecting === server.id}
            <span role="status">正在连接…</span>
          {:else}
            {#if online}<span>已连接</span>{/if}
            <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => connect(server))}>
              {failed ? '重试' : online ? '查看软件' : '连接'}
            </vscode-button>
          {/if}
        </div>
        {#if failed}<p role="alert">{failure?.message}</p>{/if}
      {/each}
    {:else}
      <h2>还未添加服务器</h2>
      <p>添加并连接服务器后，即可创建或打开软件。</p>
    {/if}
    {#if recent.length}
      <h2>最近软件</h2>
      {#each recent as { app, target } (target.id + '/' + app.id)}
        <div class="row" data-recent={app.id}>
          <div><strong>{app.name}</strong><span title={address(target)}>{displayName(target)}</span></div>
          {#if connected.includes(target.id)}
            <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => void perform(() => launch(target, app)))}>转到软件</vscode-button>
          {:else}
            <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => connect(target))}>连接服务器</vscode-button>
          {/if}
        </div>
      {/each}
      {#if issue}<p role="alert">{issue}</p>{/if}
    {/if}
  </section>
{:else}
  <section aria-label="软件列表">
    {#if server}
      {@const target = server}
      <h1>{displayName(target)}</h1>
      <p>{target.name ? address(target) + ' · ' : ''}{available ? '已连接' : '未连接'}</p>
      {#if available}
        <div class="row">
          <h2>软件列表</h2>
          <vscode-button disabled={busy} {@attach (el: HTMLElement) => on(el, 'click', () => void showForm())}>创建软件</vscode-button>
          <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => database(target))}>数据库结构</vscode-button>
          <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => logs(target))}>服务器日志</vscode-button>
          <vscode-button secondary disabled={busy} {@attach (el: HTMLElement) => on(el, 'click', () => void showMenu(el))}>服务器菜单</vscode-button>
        </div>
        {#if panel?.issue}
          <div class="row">
            <span role="status">{panel.issue}</span>
            <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => help = !help)}>{help ? '收起帮助' : '维护帮助'}</vscode-button>
            <vscode-button secondary disabled={panel.loading} {@attach (el: HTMLElement) => on(el, 'click', () => void panel?.refresh())}>重试</vscode-button>
          </div>
          {#if help}
            <p>资源维护默认关闭。管理员备份后可在服务端设置 <code>TRAAUTH_MAINTENANCE=1</code>，按原部署方式重新创建服务容器。此操作扩大项目文件写入范围，并中断在线会话。无需维护即可管理软件。</p>
            <p>核对管理令牌与服务端 <code>TRAAUTH_TOKEN</code> 一致，远程连接需经 HTTPS 代理。核心源码需要重启或重建，模板只用于新建软件。详见「帮助 → 使用手册」。</p>
          {/if}
        {:else if panel?.workspace}
          <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => resources(target))}>服务器资源</vscode-button>
        {:else}<p role="status">正在读取资源状态…</p>{/if}
        {#if !apps.length}<p>这台服务器还没有软件。</p>{/if}
        {#if retry}
          {@const created = retry}
          <div class="row" role="status">
            <strong>「{created.name}」已创建，未能打开。</strong>
            <vscode-button disabled={busy} {@attach (el: HTMLElement) => on(el, 'click', () => void perform(() => enter(created)))}>重新打开</vscode-button>
          </div>
        {/if}
        {#each apps as app (app.id)}
          <div class="row" data-software={app.id}>
            <strong>{app.name}</strong>
            {#if !app.enabled}<span>已停用</span>{/if}
            <vscode-button secondary disabled={busy} {@attach (el: HTMLElement) => on(el, 'click', () => void perform(() => enter(app)))} title="在独立窗口中打开">转到软件</vscode-button>
          </div>
        {/each}
      {:else}
        <vscode-button {@attach (el: HTMLElement) => on(el, 'click', () => connect(target))}>重新连接</vscode-button>
      {/if}
    {:else}
      <p>未找到此服务器。</p>
    {/if}
    <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', home)}>返回快速开始</vscode-button>
    {#if issue && !dialog?.open}<p role="alert">{issue}</p>{/if}
  </section>
  <vscode-context-menu bind:this={menu} onvsc-context-menu-select={(event: GlobalEventHandlersEventMap['vsc-context-menu-select']) => void perform(() => select(event.detail.value))}></vscode-context-menu>
  <dialog bind:this={dialog} aria-label="创建软件" oncancel={event => { if (busy) event.preventDefault(); else issue = ''; }}>
    <form autocomplete="off" onsubmit={event => { event.preventDefault(); void perform(create); }}>
      <h2>创建软件</h2>
      <vscode-label for="software-name">软件名称</vscode-label>
      <vscode-textfield id="software-name" maxlength={64} bind:this={name} aria-invalid={invalid}
        {@attach (el: HTMLElement) => on(el, 'input', () => invalid = false)}
        {@attach (el: HTMLElement) => on(el, 'keydown', event => {
          if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void perform(create); }
        })}></vscode-textfield>
      {#if invalid}<span role="alert">请输入软件名称</span>{/if}
      <vscode-label for="software-description">描述</vscode-label>
      <vscode-textarea id="software-description" maxlength={500} rows={3} bind:this={description}></vscode-textarea>
      <vscode-checkbox checked={!free && verify} disabled={free}
        {@attach (el: HTMLElementTagNameMap['vscode-checkbox']) => on(el, 'change', () => verify = el.checked)}>校验设备</vscode-checkbox>
      <vscode-checkbox checked={free}
        {@attach (el: HTMLElementTagNameMap['vscode-checkbox']) => on(el, 'change', () => free = el.checked)}>免费模式</vscode-checkbox>
      {#if free}<span>免费模式下不校验卡密和设备。</span>{/if}
      {#if issue}<p role="alert">{issue}</p>{/if}
      <div class="buttons"><vscode-button secondary type="button" disabled={busy} {@attach (el: HTMLElement) => on(el, 'click', () => { issue = ''; dialog.close(); })}>取消</vscode-button>
        <vscode-button type="submit" disabled={busy}>创建并打开</vscode-button></div>
    </form>
  </dialog>
{/if}

<style>
  section { max-width: 680px; margin: clamp(20px, 6vh, 72px) auto; padding-inline: 24px; }
  h1 { margin: 0; font-weight: 400; }
  h2 { font-weight: 500; font-size: 1.2em; }
  .row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-block: 14px; }
  h1, .row > div, .row > strong, .row h2 { margin-right: auto; min-width: 0; overflow-wrap: anywhere; }
  p, span { display: block; color: var(--vscode-descriptionForeground); overflow-wrap: anywhere; }
  [role=alert] { color: var(--vscode-errorForeground); }
  vscode-context-menu { position: fixed; z-index: 10; }
  dialog { width: min(390px, 80vw); background: var(--vscode-editorWidget-background); color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border); }
  form { display: grid; gap: 8px; }
  .buttons { display: flex; gap: 9px; justify-content: flex-end; margin-top: 14px; }
  vscode-textfield, vscode-textarea { width: 100%; }
</style>
