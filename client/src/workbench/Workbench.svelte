<script lang="ts">
  import { onMount, tick, untrack, type Snippet } from 'svelte';
  import { on } from 'svelte/events';
  import Files from '@lucide/svelte/icons/files';
  import Home from '@lucide/svelte/icons/house';
  import Server from '@lucide/svelte/icons/server';
  import Settings from '@lucide/svelte/icons/settings';
  import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';
  import '@vscode-elements/elements/dist/vscode-split-layout/index.js';
  import { moveSource, deleteSource, callLua, openSoftware, guardClose, loadSources, watchSources, type Workspace } from '../../host/sources';
  import { keyName, type Action, type WorkbenchView } from './commands';
  import TitleBar from './TitleBar.svelte';
  import { runtime, session } from '../../host/session.svelte';
  import { SourceFile } from './SourceFile.svelte';
  import EditorArea from './EditorArea.svelte';
  import SideBar from './SideBar.svelte';
  import { address, displayName, serverKey, ServerTab } from './ServerTab.svelte';
  import RemoteExplorer from './RemoteExplorer.svelte';
  import QuickStart from './QuickStart.svelte';
  import Database from './Database.svelte';
  import ServerLogs from './ServerLogs.svelte';
  import type { Target, Software } from '../../host/sources';

  let { settings, dark }: { settings: Snippet; dark: boolean } = $props();
  const files = $state<Record<string, SourceFile>>({});
  for (const [key, file] of Object.entries(session.files)) {
    if (key.startsWith('/')) files[file.path] = new SourceFile(file.path, file.base, pin, file.readOnly, file);
  }

  let workspace = $state.raw<Workspace>({ entries: [], contents: {}, previews: {}, writable: [], watching: true });
  let error = $state('');
  let manual = $state(false);
  let request = 0;
  let visible = $state(session.visible);
  let remoteVisible = $state(session.remoteVisible);
  let targets: RemoteExplorer;
  let servers = $state<Target[]>([]);
  let connected = $state<string[]>([]);
  let connecting = $state('');
  let failure = $state<{ id: string; message: string }>();
  type Listing = { target: Target; apps: Software[] };
  const previous = session as typeof session & { listings?: Record<string, Listing> };
  const listings = $state<Record<string, Listing>>(previous.listings ?? {});
  const recentKey = 'traaauth.recentSoftware';
  type Recent = { server: string; id: string; name: string };
  let openedApps = $state<Recent[]>(JSON.parse(localStorage.getItem(recentKey) ?? '[]'));

  function forget(id: string) {
    openedApps = openedApps.filter(item => item.server !== id);
    localStorage.setItem(recentKey, JSON.stringify(openedApps));
    const key = 'app:software-' + id;
    if (listings[key]) close([key]);
  }

  async function launch(target: Target, app: Pick<Software, 'id' | 'name'>) {
    await openSoftware(target, app.id);
    openedApps = [{ server: target.id, id: app.id, name: app.name },
      ...openedApps.filter(item => item.server !== target.id || item.id !== app.id)].slice(0, 10);
    localStorage.setItem(recentKey, JSON.stringify(openedApps));
  }

  const tabs = $state([...session.tabs]);
  const panels = $state<Record<string, ServerTab>>({});
  function panelFor(path: string) {
    return panels[path?.split('/', 1)[0]];
  }

  function attach(target: Target, previous?: ServerTab) {
    const key = serverKey(target);
    return panels[key] ??= new ServerTab(target,
      () => connected.includes(target.id) && servers.some(item => serverKey(item) === key),
      files, tabs, pin, previous);
  }

  const saved = session as typeof session & { panels?: Record<string, ServerTab> };
  for (const [key, old] of Object.entries(saved.panels ?? {})) {
    const server = attach(old.target, old);
    for (const [path, file] of Object.entries(session.files)) {
      if (path.startsWith(key + '/')) server.edit(file.path, file.base, file);
    }
  }

  // 只在建立连接时读取一次维护状态，窗口重新获得焦点不重复扫描目录。
  let online = new Set<string>();
  $effect(() => {
    const current = servers.filter(item => connected.includes(item.id));
    const keys = new Set(current.map(serverKey));
    untrack(() => {
      for (const target of current) {
        if (!online.has(serverKey(target))) void attach(target).refresh();
      }
      online = keys;
    });
  });

  async function resources(target: Target) {
    visible = remoteVisible = true;
    await tick();
    targets.showResources(target);
    panels[serverKey(target)]?.tree?.expand();
  }

  function entered(target: Target, apps: Software[]) {
    const key = 'app:software-' + target.id;
    listings[key] = { target, apps };
    open(key);
  }

  const serverViews: Record<string, Database | ServerLogs> = {};
  function serverFor(path: string) {
    const prefix = path?.startsWith('app:logs-') ? 'app:logs-' : 'app:database-';
    return path?.startsWith(prefix) ? panels[path.slice(prefix.length)] : undefined;
  }

  function titleFor(path: string) {
    const target = serverFor(path);
    if (target) return (path.startsWith('app:logs-') ? '服务器日志 · ' : '数据库结构 · ') + target.title;
    const listing = listings[path];
    if (!listing) {
      const server = panelFor(path);
      if (server) return path.split('/').at(-1) + ' · ' + server.title;
      return;
    }
    return displayName(servers.find(item => item.id === listing.target.id) ?? listing.target);
  }

  let width = $state(session.width);
  let sidebar: SideBar;
  let recent = $state([...session.recent]);
  let preview = $state(session.preview);
  let focusRequest = $state(1);
  const active = $derived(recent[0]);
  const selected = $derived(tabs.indexOf(active));
  const panel = $derived(panelFor(active));
  const current = $derived(files[active]);
  let view = $state.raw<WorkbenchView>();
  let luaError = $state('');

  function pin(path: string) {
    if (preview === path) preview = '';
  }

  $effect(() => {
    if (!workspace.entries.length) return;
    let disposed = false;
    const context = {
      count: tabs.length, active: active ?? '', visible,
      dirty: current?.dirty ?? false, language: current?.language ?? '',
    };
    callLua<WorkbenchView>('describe', context).then(reply => {
      if (disposed) return;
      view = reply.value;
      luaError = reply.error ?? '';
    }).catch(reason => {
      if (!disposed) luaError = String(reason);
    });
    return () => { disposed = true; };
  });

  async function refresh() {
    const id = ++request;
    try {
      const next = await loadSources(tabs.filter(path => path.startsWith('/')));
      if (id !== request) return;
      workspace = next;
      error = '';
      for (let index = tabs.length - 1; index >= 0; index--) {
        const path = tabs[index];
        if (!path.startsWith('/')) continue;
        const file = files[path];
        const disk = next.contents[path];
        if (file?.saving) continue;
        if (file?.dirty) {
          if (disk === undefined) file.conflict = '文件已删除';
          else if (disk === null) file.conflict = '无法读取文件';
          else file.conflict = disk === file.base ? '' : '文件已在外部修改';
        } else if (disk === undefined) {
          close([path]);
        } else if (disk === null) {
          delete files[path];
        } else if (file?.base !== disk) {
          files[path] = new SourceFile(path, disk, pin, !next.writable.some(root => path.startsWith(root)));
        }
      }
    } catch (reason) {
      if (id === request) error = typeof reason === 'string' ? reason : '无法读取工作区';
    }
  }

  onMount(() => {
    const stopKeys = on(window, 'keydown', shortcut, { capture: true });
    let timer: number;
    const stop = watchSources(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 80);
    }).catch(() => { manual = true; });
    const unguard = guardClose(() => {
      const opened = Object.values(files);
      if (opened.some(file => file.saving)) return false;
      return !opened.some(file => file.dirty) || window.confirm('放弃所有未保存的更改并退出？');
    }).catch(() => { error = '无法监听窗口关闭'; });
    void refresh();
    return () => {
      session.remoteVisible = remoteVisible;
      // 宿主在工作台卸载期间也要能检查所有草稿。
      Object.assign(session, { tabs, recent, preview, width, visible, panels, listings, files });
      stopKeys();
      void unguard.then(unlisten => unlisten?.());
      window.clearTimeout(timer);
      void stop.then(unlisten => unlisten?.());
    };
  });

  function select(path: string, preserveFocus = false) {
    recent = [path, ...recent.filter(item => item !== path)];
    focusRequest = preserveFocus ? 0 : focusRequest + 1;
  }

  function open(path: string, mode: 'preview' | 'keep' | 'edit' = 'edit') {
    if (!tabs.includes(path)) {
      let index = selected + 1;
      if (mode === 'preview') {
        if (preview && panelFor(preview) === panelFor(path) && !files[preview]?.dirty) {
          if (tabs.indexOf(preview) < index) index--;
          close([preview]);
        }
        preview = path;
      }
      tabs.splice(index, 0, path);
      if (path.startsWith('/')) void refresh();
    } else if (mode !== 'preview') {
      pin(path);
    }
    const server = panelFor(path);
    if (server && (path !== active || !files[path])) void server.read(path.slice(server.key.length));
    select(path, mode !== 'edit');
  }

  function close(paths: string[]) {
    if (paths.some(path => files[path]?.saving)) return;
    const dirty = paths.filter(path => files[path]?.dirty).map(path => panelFor(path) ? panelFor(path).title + ' ' + files[path].path : path.slice(1));
    if (dirty.length && !window.confirm('放弃对“' + dirty.join('”、“') + '”的更改？')) return;
    if (paths.includes(active)) focusRequest++;
    if (paths.includes(preview)) preview = '';
    recent = recent.filter(path => !paths.includes(path));
    for (const path of paths) {
      delete files[path];
      const server = panelFor(path);
      if (server) server.forget(path.slice(server.key.length));
      delete listings[path];
      tabs.splice(tabs.indexOf(path), 1);
    }
  }

  async function changeResource(path: string, next?: { parent: string; name: string }, server?: ServerTab) {
    const local = path;
    if (server) path = server.key + path;
    const affected = tabs.filter(item => item === path || (path.endsWith('/') && item.startsWith(path)));
    if (affected.some(item => files[item]?.dirty || files[item]?.saving)) throw '请先保存或关闭相关文件';
    let result: string | undefined;
    if (server) result = await server.change(local, next);
    else if (next) result = await moveSource(path, next.parent, next.name);
    else await deleteSource(path);
    if (!result) close(affected);
    else {
      for (const old of affected) {
        const updated = (server?.key ?? '') + result + old.slice(path.length);
        tabs[tabs.indexOf(old)] = updated;
        recent = recent.map(item => item === old ? updated : item);
        if (preview === old) preview = updated;
        if (server) {
          const file = files[old];
          await tick();
          if (file) server.edit(updated.slice(server.key.length), file.base, file);
          server.forget(old.slice(server.key.length));
        }
        delete files[old];
      }
    }
    await (server ? server.refresh() : refresh());
    return result;
  }

  function move(path: string, target: number) {
    const from = tabs.indexOf(path);
    tabs.splice(from, 1);
    tabs.splice(target > from ? target - 1 : target, 0, path);
    open(path);
  }

  function reveal(path: string) {
    const server = panelFor(path);
    if (server) {
      void resources(server.target).then(() => server.tree?.reveal(path.slice(server.key.length)));
      return;
    }
    visible = true;
    remoteVisible = false;
    void sidebar.reveal(path);
  }

  async function command(id: string, parent?: string, localTree = false) {
    const path = active;
    const file = current;
    const server = panel;
    const focus = document.activeElement;
    try {
      const { value: action } = await callLua<Action | null>('execute', {
        id, parent, active: path ?? '', count: tabs.length, selected, visible,
        dirty: file?.dirty ?? false, saving: file?.saving ?? false,
      });
      if (!action) return;
      switch (action.kind) {
        case 'create':
          if (server && !localTree) {
            await resources(server.target);
            await server.tree?.begin(action.folder, parent);
          }
          else {
            remoteVisible = false;
            visible = true;
            await sidebar.begin(action.folder, parent);
          }
          break;
        case 'remote': remoteVisible = visible = true; break;
        case 'settings': open('设置'); break;
        case 'save':
          if (file && server) await server.save(file);
          else if (file) { await file.save(); await refresh(); }
          break;
        case 'close':
          if (path && tabs.includes(path)) close([path]);
          break;
        case 'select': if (tabs[action.index]) select(tabs[action.index]); break;
        case 'reveal': reveal(action.path); break;
        case 'sidebar': visible = action.visible; break;
        case 'refresh':
          if (localTree) await refresh();
          else if (serverFor(path)) await serverViews[path]?.refresh();
          else await (server ? server.refresh() : remoteVisible ? targets.refresh() : refresh());
          break;
        case 'go-to-line': file?.goToLine(); break;
        case 'message': window.alert(action.text); break;
        case 'edit':
          if (action.operation === 'paste') {
            const text = await navigator.clipboard.readText();
            if (text && focus === document.activeElement) document.execCommand('insertText', false, text);
          } else if (['copy', 'cut', 'selectAll'].includes(action.operation) && focus === document.activeElement) {
            document.execCommand(action.operation);
          }
          break;
        default: throw new Error('无法执行命令：' + id);
      }
    } catch (reason) {
      luaError = String(reason);
    }
  }

  function shortcut(event: KeyboardEvent) {
    if (!view || event.isComposing || event.defaultPrevented) return;
    if (document.querySelector('dialog[open]')) return;
    const key = keyName(event);
    if (!Object.hasOwn(view.bindings, key)) return;
    event.preventDefault();
    void command(view.bindings[key]);
  }
</script>

<div class="workbench">
  <TitleBar {command} menus={view?.menus ?? []} title={titleFor(active) ?? active?.split('/').at(-1)} dirty={current?.dirty} />
  <nav aria-label="活动栏">
    <vscode-toolbar-button label="快速开始" title="快速开始" class={{ current: active === '快速开始' }}
      {@attach (button: HTMLElement) => on(button, 'click', () => open('快速开始'))}>
      <Home size={24} strokeWidth={1.5} />
    </vscode-toolbar-button>
    <vscode-toolbar-button label="资源管理器" title="资源管理器" toggleable checked={visible && !remoteVisible} class={{ current: visible && !remoteVisible }}
      {@attach (button: HTMLElement) => on(button, 'change', () => void command(remoteVisible ? 'explorer' : 'toggle-sidebar'))}>
      <Files size={24} strokeWidth={1.5} />
    </vscode-toolbar-button>
    <vscode-toolbar-button label="远程资源管理器" title="远程资源管理器" toggleable checked={visible && remoteVisible} class={{ current: visible && remoteVisible }}
      {@attach (button: HTMLElement) => on(button, 'change', () => void command(remoteVisible && visible ? 'toggle-sidebar' : 'remote-explorer'))}>
      <Server size={24} strokeWidth={1.5} />
    </vscode-toolbar-button>
    <vscode-toolbar-button label="设置" title="设置"
      {@attach (button: HTMLElement) => on(button, 'click', () => void command('settings'))}>
      <Settings size={24} strokeWidth={1.5} />
    </vscode-toolbar-button>
  </nav>

  <vscode-split-layout fixed-pane="start" min-start={visible ? '140px' : '0px'} min-end="40%"
    handle-size={visible ? 4 : 0} handle-position={visible ? width + 'px' : '0px'}
    onvsc-split-layout-change={(event: GlobalEventHandlersEventMap['vsc-split-layout-change']) => {
      width = event.detail.position;
    }}>
    <aside slot="start" hidden={!visible}>
      <div hidden={remoteVisible}>
        <SideBar {changeResource} bind:this={sidebar} files={workspace.entries} writable={workspace.writable} {active} {open} {refresh}
          command={(id, parent) => command(id, parent, true)} actions={view?.explorer ?? []} />
      </div>
      <div hidden={!remoteVisible} class="remote">
        <RemoteExplorer bind:this={targets} bind:targets={servers} bind:connected bind:connecting bind:failure
          {entered} {forget} {panels} {active} {open} {changeResource} actions={view?.explorer ?? []} saved={() => open('快速开始')} />
      </div>
    </aside>
    <main slot="end">
      {#snippet quickStart(path: string)}
        {@const server = serverFor(path)}
        {#if server}
          {#if path.startsWith('app:logs-')}
            <ServerLogs bind:this={serverViews[path]} {server} active={active === path} />
          {:else if server.online}
            <Database bind:this={serverViews[path]} {server} />
          {:else}
            <p role="status">{server.title} 已断开，请从快速开始重新连接原服务器。</p>
          {/if}
        {:else}
          <QuickStart {servers} {connected} {connecting} {failure} {openedApps} {launch} {resources} {panels}
            database={target => open('app:database-' + serverKey(target))}
            logs={target => open('app:logs-' + serverKey(target))}
            active={active === path} serverId={listings[path]?.target.id}
            apps={listings[path]?.apps ?? []} updateApps={apps => listings[path].apps = apps}
            addServer={() => targets.add()} connect={target => targets.selectServer(target)}
            refresh={() => targets.refresh()} home={() => open('快速开始')} />
        {/if}
      {/snippet}
      {#if tabs.length}
        <EditorArea {tabs} {selected} {select} {close} {preview} {open} {move} {reveal} {focusRequest}
          {panelFor} {settings} {quickStart} {titleFor} {dark} {files} {error} sources={workspace.contents} previews={workspace.previews} />
      {:else}
        {@render quickStart('快速开始')}
      {/if}
    </main>
  </vscode-split-layout>

  <footer role="status">
    {#if runtime.returnToClient}
      <vscode-button secondary disabled={current?.saving} {@attach (el: HTMLElement) => on(el, 'click', () => runtime.returnToClient?.())}>返回客户端</vscode-button>
    {/if}
    <span>{view?.status ?? ''}</span>
    {#if runtime.error || luaError}
      <span class="issue" role="alert" title={runtime.error || luaError}>{runtime.error || luaError}</span>
    {:else if error}<span>{error}</span>
    {:else if manual || !workspace.watching}<span>手动刷新</span>{/if}
    {#if current}
      {#if current.readOnly}<span>只读</span>
      {:else if current.saving}<span>正在保存…</span>
      {:else if current.conflict || current.error}<span class="issue" role="alert">{current.conflict || current.error}</span>
      {:else if current.dirty}<span>未保存</span>{/if}
      {#each view?.indicators ?? [] as field (field)}
        {#if field === 'position'}
          <vscode-toolbar-button title="转到行" {@attach (button: HTMLElement) => on(button, 'click', () => void command('go-to-line'))}>
            行 {current.line}，列 {current.column}
          </vscode-toolbar-button>
        {:else if field === 'encoding'}
          <span class="encoding">{current.base.startsWith('\uFEFF') ? 'UTF-8 BOM' : 'UTF-8'}</span>
        {:else if field === 'lineEnding'}
          <span class="encoding">{current.lineEnding}</span>
        {:else if field === 'language'}
          <span>{current.language}</span>
        {/if}
      {/each}
    {/if}
  </footer>
</div>

<style>
  :global(html body) {
    padding: 0;
  }

  .workbench {
    display: grid;
    --title-height: 35px;
    grid-template: var(--title-height) minmax(0, 1fr) 22px / 48px minmax(0, 1fr);
    height: 100vh;
  }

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

  nav vscode-toolbar-button:last-child { margin-top: auto; }
  .remote { height: 100%; overflow: auto; }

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

  vscode-split-layout {
    border: 0;
    --separator-border: var(--vscode-sideBar-border);
  }

  aside {
    overflow: hidden;
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
    --vscode-foreground: var(--vscode-sideBar-foreground, var(--vscode-editor-foreground));
  }

  :global(.vscode-high-contrast) aside {
    --vscode-sideBarSectionHeader-background: var(--vscode-sideBar-background);
    --vscode-sideBarTitle-foreground: var(--vscode-foreground);
    --vscode-list-activeSelectionForeground: var(--vscode-foreground);
    --vscode-list-activeSelectionIconForeground: var(--vscode-icon-foreground);
  }

  footer {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: 12px;
    padding-inline: 10px;
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    background: var(--vscode-statusBar-background);
    color: var(--vscode-statusBar-foreground);
    border-top: 1px solid var(--vscode-statusBar-border);
  }

  footer vscode-toolbar-button {
    margin-left: auto;
    --vscode-foreground: var(--vscode-statusBar-foreground);
    --vscode-toolbar-hoverBackground: var(--vscode-statusBarItem-hoverBackground);
  }

  .issue {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  @media (max-width: 580px) {
    .encoding { display: none; }
  }
</style>
