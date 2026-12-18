<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import Dialog from './Dialog.svelte';
  import ActivityBar from './ActivityBar.svelte';
  import { on } from 'svelte/events';
  import { MediaQuery } from 'svelte/reactivity';
  import '@vscode-elements/elements/dist/vscode-split-layout/index.js';
  import { applyTheme, themes } from './shared/theme';
  import { SourceFile } from './SourceFile.svelte';
  import EditorArea from './EditorArea.svelte';
  import Explorer from './Explorer.svelte';
  import ResourceTree from './ResourceTree.svelte';
  import { session, workspace, saveSource, refreshSources } from '../host/workspace.svelte';
  import Dashboard from './Dashboard.svelte';
  import Data from './Data.svelte';
  import Diagnostics from './Diagnostics.svelte';
  import Sessions from './Sessions.svelte';
  import Licenses from './Licenses.svelte';
  import Overview from './Overview.svelte';
  import SoftwareView from './SoftwareView.svelte';
  import { type ActivityScope, type OpenActivity, sections, Remote, request as remoteRequest, pagePath, licensesPath, sourcePath, softwareId, type Software } from './Remote.svelte';

  let { returnToApp }: { returnToApp?: () => void } = $props();
  const compact = new MediaQuery('(max-width: 700px)');
  const touch = new MediaQuery('(pointer: coarse)');
  const dark = new MediaQuery('(prefers-color-scheme: dark)');
  $effect(() => applyTheme(themes[dark.current ? 0 : 1]));
  const remote = new Remote(syncRemote);
  const scope = $derived(workspace.snapshot.software);
  // 仅同窗跳转的管理站点显示返回入口，地址由当前软件子域推导。
  const launcher = $derived(scope && location.hash === '#from-launcher' && location.hostname.startsWith(scope + '.')
    ? location.protocol + '//' + location.host.slice(scope.length + 1) + '/' : '');
  let explorer: Explorer;
  let configuring = $state(false);
  let tool = $state<'shortcuts' | 'run'>();
  let input = $state<HTMLElementTagNameMap['vscode-textfield']>()!;
  let output = $state<string>();
  let running = $state(false);
  let runError = $state('');
  let data = $state<Data>();
  let resourceTree = $state<ResourceTree>()!;
  const files = $state<Record<string, SourceFile>>({ ...session.files });
  const tabs = $state([...session.tabs]);
  let recent = $state([...session.recent]);
  let preview = $state(session.preview);
  let focusRequest = $state(1);
  let locationRequest = $state.raw<{ path: string; line: number; stamp: string }>();
  let locationNote = $state('');
  let width = $state(session.width);
  let visible = $state(session.visible);
  let panel = $state(session.panel);
  const active = $derived(recent[0]);
  const selected = $derived(tabs.indexOf(active));
  const current = $derived(files[active]);
  const dirty = $derived(Object.values(files).some(file => file.dirty || file.saving));
  let updatePending = $state(false);

  type Preview = { size: number; image?: string; large: boolean };
  const previews = $state<Record<string, Preview>>({});
  const loaded = new Map<string, { stamp: string }>();

  async function readResource(path: string, stamp: string) {
    const request = { stamp };
    loaded.set(path, request);
    const file = files[path];
    if (file?.dirty) file.unavailable('正在读取服务器版本…');
    try {
      const result = await remoteRequest<{ text: string; stamp?: string } | Preview>('read_resource', { path });
      if (loaded.get(path) !== request) return;
      if ('text' in result) receiveText(path, result.text, result.stamp);
      else if (file?.dirty) file.unavailable(result.large ? '文件过大，无法比较' : '文件已变为二进制，无法比较');
      else {
        delete files[path];
        previews[path] = result;
      }
    } catch (reason) {
      if (loaded.get(path) !== request) return;
      loaded.delete(path);
      if (locationRequest?.path === path) locationRequest = undefined;
      if (file?.dirty) file.unavailable('读取失败：' + String(reason));
      else workspace.error = String(reason);
    }
  }

  function receiveText(path: string, text: string, stamp = workspace.snapshot.stamps[path]) {
    const file = files[path];
    delete previews[path];
    if (file?.dirty) file.receiveChange(text);
    else if (file?.base !== text) {
      const readOnly = !workspace.snapshot.writable.some(root => path.startsWith(root));
      files[path] = new SourceFile(path, text, 0, readOnly);
    }
    files[path].stamp = stamp;
  }

  function syncResource(path: string) {
    const { contents, stamps } = workspace.snapshot;
    const stamp = stamps[path];
    const file = files[path];
    if (!stamp) {
      // 重命名先更新标签，新路径在下一份快照里才会出现。
      if (!file && !loaded.has(path)) return;
      loaded.delete(path);
      if (file?.dirty) file.unavailable('文件已删除');
      else close([path]);
    } else if (file?.stamp !== stamp && loaded.get(path)?.stamp !== stamp) {
      if (typeof contents[path] === 'string') {
        loaded.set(path, { stamp });
        receiveText(path, contents[path]);
      } else void readResource(path, stamp);
    }
  }

  async function retry(path: string) {
    const file = files[path];
    await refreshSources();
    if (files[path] !== file || !file?.conflict || file.incoming) return;
    const stamp = workspace.snapshot.stamps[path];
    if (stamp) await readResource(path, stamp);
  }

  // 保存回执可能跨过工作台重挂载。仍由提交时的文件接收回执，之后再核对最新快照。
  $effect(() => {
    if (!workspace.snapshot.version) return;
    for (const path of [...tabs]) {
      if (!path.startsWith('/') || files[path]?.saving) continue;
      untrack(() => syncResource(path));
    }
  });
  $effect(() => {
    if (preview && files[preview]?.dirty) preview = '';
  });

  async function save(file: SourceFile) {
    if (file.path === 'app:data') return data?.save();
    if (file.saving || !file.dirty || file.readOnly) return;
    if (file.conflict) {
      if (file.incoming) file.comparing = true;
      return;
    }
    await file.save(text => saveSource(file.path, file.base, text));
    await refreshSources();
    if (file.error && !file.conflict && file.dirty && files[file.path] === file && workspace.snapshot.stamps[file.path]) {
      await readResource(file.path, workspace.snapshot.stamps[file.path]);
    }
    if (!file.error && file.path.endsWith('/backend/main.lua')) await remote.refresh();
  }

  async function syncRemote(apps: Software[]) {
    const removed = tabs.filter(path => path.startsWith('app:') && !sections[path]
      && !apps.some(app => app.id === softwareId(path)));
    if (removed.length) close(removed);
  }

  async function openRemote(path: string, mode: 'preview' | 'keep' | 'edit' = 'edit') {
    open(path, mode);
  }

  async function removeSoftware(app: Software) {
    const file = files[sourcePath(app.id)];
    if ((scope && dirty) || file?.dirty || file?.saving) throw '请先保存或关闭正在编辑的源码';
    if (!window.confirm('删除软件“' + app.name + '”及其源码和业务数据？此操作无法撤销。')) return;
    await remoteRequest('delete', { app });
    remote.remove(app.id);
    if (scope) { window.close(); return; }
    close(tabs.filter(path => path.startsWith(pagePath(app.id))));
  }

  function select(path: string, preserveFocus = false) {
    locationRequest = undefined;
    locationNote = '';
    recent = [path, ...recent.filter(item => item !== path)];
    focusRequest = preserveFocus ? 0 : focusRequest + 1;
  }

  function open(path: string, mode: 'preview' | 'keep' | 'edit' = 'edit') {
    if (!tabs.includes(path)) {
      let index = selected + 1;
      if (mode === 'preview') {
        if (preview && !files[preview]?.dirty) {
          if (tabs.indexOf(preview) < index) index--;
          close([preview]);
        }
        preview = path;
      }
      tabs.splice(index, 0, path);
    } else if (mode !== 'preview' && path === preview) preview = '';
    if (!scope && compact.current) visible = false;
    select(path, mode !== 'edit');
  }

  const activityScopes = $state<Record<string, ActivityScope>>({});
  const openActivity: OpenActivity = (path, filter) => {
    activityScopes[path] = filter;
    open(path);
  };

  function openDiagnostic(path: string, line?: number, stamp?: string) {
    // 重选读取失败的空标签不会触发标签列表的同步。
    if (tabs.includes(path) && !files[path] && !previews[path]) syncResource(path);
    open(path);
    const file = files[path];
    if (file?.dirty || file?.saving || file?.comparing) {
      locationNote = '运行的是上次保存的代码，行号可能已变';
    } else if (stamp && stamp !== workspace.snapshot.stamps[path]) {
      locationNote = '出错后文件已更新，行号仅供参考';
    } else if (line && stamp) locationRequest = { path, line, stamp };
  }

  // 复用标签的读取与聚焦流程，等文本视图挂载并显示后只定位一次。
  $effect(() => {
    const target = locationRequest;
    if (!target) return;
    if (active !== target.path || previews[active]) {
      locationRequest = undefined;
      return;
    }
    const file = current;
    if (!file) return;
    const frame = requestAnimationFrame(() => {
      locationRequest = undefined;
      if (file.dirty || file.saving || file.comparing) return;
      if (file.stamp !== target.stamp || workspace.snapshot.stamps[active] !== target.stamp) {
        locationNote = '出错后文件已更新，行号仅供参考';
      } else if (!SourceFile.revealLine(file, target.line)) locationNote = '无法定位到记录中的行';
    });
    return () => cancelAnimationFrame(frame);
  });

  function close(paths: string[]) {
    if (paths.some(path => files[path]?.saving)) return;
    const dirty = paths.filter(path => files[path]?.dirty).map(path => remote.label(path));
    if (dirty.length && !window.confirm('放弃对“' + dirty.join('”、“') + '”的更改？')) return;
    if (paths.includes(active)) {
      locationNote = '';
      focusRequest++;
    }
    if (paths.includes(preview)) preview = '';
    recent = recent.filter(path => !paths.includes(path));
    for (const path of paths) {
      delete files[path];
      delete previews[path];
      delete activityScopes[path];
      loaded.delete(path);
      tabs.splice(tabs.indexOf(path), 1);
    }
  }

  async function changeResource(path: string, next?: { parent: string; name: string }) {
    const affected = tabs.filter(item => item === path || (path.endsWith('/') && item.startsWith(path)));
    if (affected.some(item => files[item]?.dirty || files[item]?.saving)) throw '请先保存或关闭相关文件';
    let result: string | undefined;
    if (next) result = (await remoteRequest<{ path: string }>('move_source', { path, ...next })).path;
    else await remoteRequest('delete_source', { path });
    if (!result) close(affected);
    else {
      for (const old of affected) {
        const updated = result + old.slice(path.length);
        tabs[tabs.indexOf(old)] = updated;
        recent = recent.map(item => item === old ? updated : item);
        if (preview === old) preview = updated;
        delete files[old];
        delete previews[old];
        loaded.delete(old);
      }
    }
    await refreshSources();
    return result;
  }

  function move(path: string, target: number) {
    const from = tabs.indexOf(path);
    tabs.splice(from, 1);
    tabs.splice(target > from ? target - 1 : target, 0, path);
    open(path);
  }

  function togglePanel(next: typeof panel) {
    visible = !visible || panel !== next;
    panel = next;
  }

  function reveal(path: string) {
    visible = true;
    panel = scope || path.startsWith('app:') || remote.resourceOwner(path) ? 'software' : 'explorer';
    if (panel === 'explorer') void resourceTree.reveal(path);
    else void explorer.reveal(path);
  }

  function newResource(folder: boolean) {
    visible = true;
    if (panel === 'software') void explorer.begin(folder);
    else void resourceTree.begin(folder);
  }

  function configure(app?: Software) {
    if (!scope) {
      panel = 'software';
      visible = true;
    }
    explorer.configure(app);
  }

  async function run() {
    running = true;
    runError = '';
    output = undefined;
    try { output = (await remoteRequest<{ output: string }>('run', { app: remote.apps[0], input: input.value })).output; }
    catch (reason) { runError = String(reason); }
    finally { running = false; }
  }

  async function command(action: string) {
    const focus = document.activeElement;
    const app = remote.apps[0];
    switch (action) {
      case 'new-file': case 'new-folder': return newResource(action === 'new-folder');
      case 'save': if (current) await save(current); break;
      case 'close-tab': if (active) close([active]); break;
      case 'settings': if (scope && app) configure(app); break;
      case 'source': if (scope) open(sourcePath(scope)); break;
      case 'run':
        if (!app?.enabled) return;
        output = undefined;
        runError = '';
        tool = 'run';
        break;
      case 'shortcuts': tool = 'shortcuts'; break;
      case 'overview': if (scope) open(pagePath(scope)); break;
      case 'explorer': visible = true; break;
      case 'toggle-sidebar': visible = !visible; break;
      case 'refresh': await Promise.all([refreshSources(), remote.refresh()]); break;
      case 'cut': case 'copy': case 'selectAll': document.execCommand(action); break;
      case 'paste':
        try {
          const text = await navigator.clipboard.readText();
          if (text && focus === document.activeElement) document.execCommand('insertText', false, text);
        } catch { workspace.error = '无法读取剪贴板，请使用 Ctrl+V 粘贴'; }
        break;
    }
  }

  function shortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.code;
    if (event.shiftKey && key !== 'Tab' && key !== 'KeyN') return;
    if (key === 'Tab' || key === 'PageUp' || key === 'PageDown') {
      if (!tabs.length) return;
      const step = event.shiftKey || key === 'PageUp' ? -1 : 1;
      select(tabs[(selected + step + tabs.length) % tabs.length]);
    } else {
      const actions: Record<string, string> = {
        KeyS: 'save', KeyW: 'close-tab', KeyB: 'toggle-sidebar', KeyN: event.shiftKey ? 'new-folder' : 'new-file',
        Comma: scope ? 'settings' : '',
      };
      if (!actions[key]) return;
      void command(actions[key]);
    }
    event.preventDefault();
  }

  onMount(() => {
    let version = '';
    async function refresh() {
      if (document.hidden) return;
      await remote.refresh();
      if (remote.error) return;
      try {
        const response = await fetch('/ui-version');
        if (!response.ok) return;
        const next = await response.text();
        if (version && version !== next) {
          if (dirty || document.querySelector('dialog[open]')) updatePending = true;
          else location.reload();
        }
        version ||= next;
      } catch {
        remote.error = '无法检查页面更新';
      }
    }
    const visibility = on(document, 'visibilitychange', () => void refresh());
    const stop = on(window, 'keydown', shortcut, { capture: true });
    const guard = on(window, 'beforeunload', event => {
      if (dirty) event.preventDefault();
    });
    void refresh();
    const timer = window.setInterval(refresh, 4000);
    return () => {
      Object.assign(session, { tabs, recent, preview, files, width, visible, panel });
      stop(); guard(); loaded.clear(); visibility(); window.clearInterval(timer);
    };
  });
</script>

<div class="workbench">
  <ActivityBar {command} {dirty} name={scope ? remote.apps[0]?.name : undefined} enabled={!!remote.apps[0]?.enabled} {scope} {visible} {panel} {active} {togglePanel} {open} />
  <vscode-split-layout fixed-pane="start" min-start={visible ? '140px' : '0px'} min-end="40%" handle-size={visible ? 4 : 0} handle-position={(visible ? width : 0) + 'px'}
    onvsc-split-layout-change={(event: GlobalEventHandlersEventMap['vsc-split-layout-change']) => { if (visible) width = event.detail.position; }}>
    <aside slot="start" hidden={!visible && !configuring}>
      {#if !scope}
      <div hidden={panel !== 'explorer'}>
        <ResourceTree {changeResource} bind:this={resourceTree} files={workspace.snapshot.entries} writable={workspace.snapshot.writable} {active} {open} />
      </div>
      {/if}
      <div hidden={panel !== 'software'}>
        <Explorer bind:showing={configuring} {changeResource} bind:this={explorer} {remote} {active} open={openRemote} remove={removeSoftware} />
      </div>
    </aside>
    <main slot="end">
      {#if tabs.length}
        <EditorArea {tabs} {selected} {select} {close} {preview} {open} {move} {reveal} {focusRequest}
          dark={dark.current} {files} {previews} {remote} {retry}>
          {#snippet software(path: string)}
            {@const app = remote.find(path)}
            {#if path === 'app:page' && scope && remote.apps[0]}
              <SoftwareView app={remote.apps[0]} {open} />
            {:else if path === 'app:dashboard' && !scope}
              <Dashboard apps={remote.apps} active={path === active} dark={dark.current} overview={id => open(pagePath(id))} />
            {:else if path === 'app:data' && scope && remote.apps[0]}
              <Data app={remote.apps[0]} dark={dark.current} {files} bind:this={data} />
            {:else if path === 'app:diagnostics' && scope && remote.apps[0]?.id === scope}
              {#if path === active}<Diagnostics app={remote.apps[0]} open={openDiagnostic} />{/if}
            {:else if path === 'app:activity' || path === 'app:devices' || path === 'app:audit'}
              {#key activityScopes[path]}
                <Sessions apps={remote.apps} active={path === active} {path} initial={activityScopes[path]} {openActivity} />
              {/key}
            {:else if path === 'app:cards' && !scope}
              <Licenses {openActivity} apps={remote.apps} active={path === active} />
            {:else if app}
              {#if path === licensesPath(app.id)}
                <Licenses {app} {openActivity} apps={remote.apps} active={path === active} />
              {:else}
                <Overview {app} dark={dark.current} active={path === active} edit={() => configure(app)} />
              {/if}
            {/if}
          {/snippet}
        </EditorArea>
      {:else}
        <div class="welcome">
          <p>从左侧打开资源</p>
          <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => newResource(false))}>新建文件</vscode-button>
          {#if scope}
            <vscode-button {@attach (el: HTMLElement) => on(el, 'click', () => open(pagePath(scope!)))}>打开概览</vscode-button>
          {:else}
            <vscode-button {@attach (el: HTMLElement) => on(el, 'click', () => configure())}>新建软件</vscode-button>
          {/if}
        </div>
      {/if}
    </main>
  </vscode-split-layout>
  {#if tool === 'run'}
    <Dialog title="试运行 main.lua" confirm="试运行" busy={running} issue={runError} blocked={!remote.apps[0]?.enabled}
      submit={() => void run()} close={() => tool = undefined}>
      <p>仅调用已保存的 main.lua 中的 run，不执行 SDK 登录。</p>
      <vscode-form-group variant="vertical">
        <vscode-label for="run-input">运行输入</vscode-label>
        <vscode-textfield id="run-input" bind:this={input}></vscode-textfield>
      </vscode-form-group>
      {#if output !== undefined}<p>运行结果</p><output>{output}</output>{/if}
    </Dialog>
  {:else if tool === 'shortcuts'}
    <Dialog title="键盘快捷键" confirm="关闭" busy={false} issue="" submit={() => tool = undefined} escape={() => tool = undefined}>
      <p>Ctrl+N 新建文件，Ctrl+Shift+N 新建文件夹</p>
      <p>Ctrl+S 保存，Ctrl+W 关闭编辑器</p>
      <p>Ctrl+Tab 下一个编辑器，Ctrl+Shift+Tab 上一个编辑器</p>
      <p>Ctrl+B 切换侧栏，Ctrl+, 软件设置</p>
      <p>F10 打开菜单，Esc 关闭菜单</p>
    </Dialog>
  {/if}
  <footer role="status">
    {#if returnToApp}
      <vscode-button secondary disabled={current?.saving} {@attach (el: HTMLElement) => on(el, 'click', () => returnToApp?.())}>返回软件</vscode-button>
    {:else if launcher && !dirty}
      <a href={launcher} onclick={event => {
        if (history.length > 1) {
          event.preventDefault();
          history.back();
        }
      }}>返回软件列表</a>
    {/if}
    {#if (compact.current || touch.current) && current?.dirty && !current.conflict}
      <vscode-button disabled={current.saving} {@attach (el: HTMLElement) => on(el, 'click', () => void save(current))}>保存</vscode-button>
    {/if}
    <span>已打开 {tabs.length}</span>
    {#if workspace.error || workspace.compileError || remote.error}<span role="alert" title={workspace.error || workspace.compileError || remote.error}>{workspace.error || workspace.compileError || remote.error}</span>{/if}
    {#if current?.readOnly}<span>只读</span>
    {:else if current?.saving}<span>正在保存…</span>
    {:else if current?.conflict || current?.error}<span role="alert">{current.conflict || current.error}</span>
    {:else if current?.dirty}<span>未保存</span>{/if}
    {#if locationNote}<span title={locationNote}>{locationNote}</span>{/if}
    {#if updatePending}<span>保存或关闭草稿后更新页面</span>{/if}
    {#if current}
      <vscode-toolbar-button title="转到行" {@attach (button: HTMLElement) => on(button, 'click', () => current?.goToLine())}>
        行 {current.line}，列 {current.column}
      </vscode-toolbar-button>
      <span class="encoding">{current.base.startsWith('\uFEFF') ? 'UTF-8 BOM' : 'UTF-8'}</span>
      <span class="encoding">{current.lineEnding}</span>
      <span>{current.language}</span>
    {/if}
  </footer>
</div>

<style>
  :global(html body) { padding: 0; }
  .workbench {
    display: grid;
    height: 100vh;
    height: 100dvh;
    min-width: 0;
    --title-height: 35px;
    grid-template: var(--title-height) minmax(0, 1fr) 22px / 48px minmax(0, 1fr);
  }

  output { white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--vscode-editor-font-family); }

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

  aside > div { height: 100%; overflow: auto; }
  .welcome { display: grid; gap: 10px; place-content: center; justify-items: center; height: 100%; }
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

  main { min-width: 0; overflow: hidden; }
  footer a { color: inherit; }
  footer [role='alert'] { overflow: hidden; text-overflow: ellipsis; }
  @media (max-width: 580px) { .encoding { display: none; } }
  @media (pointer: coarse) { .workbench { grid-template-rows: var(--title-height) minmax(0, 1fr) 36px; } }
</style>
