<script lang="ts">
  import { onMount } from 'svelte';
  import { on } from 'svelte/events';
  import { MediaQuery } from 'svelte/reactivity';
  import { applyTheme, themes } from '../src/shared/theme';
  import { Remote, request, type Software } from '../src/Remote.svelte';
  import Dialog from '../src/Dialog.svelte';
  import ActivityBar from '../src/ActivityBar.svelte';
  import Server from '@lucide/svelte/icons/server';
  import '@vscode-elements/elements/dist/vscode-tabs/index.js';
  import '@vscode-elements/elements/dist/vscode-tab-header/index.js';
  import '@vscode-elements/elements/dist/vscode-tab-panel/index.js';
  import '@vscode-elements/elements/dist/vscode-textarea/index.js';
  import '@vscode-elements/elements/dist/vscode-checkbox/index.js';

  const dark = new MediaQuery('(prefers-color-scheme: dark)');
  $effect(() => applyTheme(themes[dark.current ? 0 : 1]));
  const remote = new Remote(async () => {});
  let dialog: HTMLDialogElement;
  let saving = $state(false);
  let error = $state('');
  let name = $state<HTMLElementTagNameMap['vscode-textfield']>()!;
  let description = $state<HTMLElementTagNameMap['vscode-textarea']>()!;
  let shortcuts = $state(false);
  let verify = $state(true);
  let invalid = $state(false);
  let free = $state(false);
  const compact = new MediaQuery('(max-width: 700px), (pointer: coarse)');

  const mobile = location.hash === '#mobile';
  const sameWindow = $derived(mobile || compact.current);

  onMount(() => {
    void remote.refresh();
    return on(window, 'pageshow', event => { if (event.persisted) void remote.refresh(); });
  });

  function command(action: string) {
    if (action === 'create') {
      error = '';
      invalid = free = false;
      verify = true;
      name.value = description.value = '';
      dialog.showModal();
      name.focus();
    } else if (action === 'refresh') void remote.refresh();
    else if (action === 'selectAll') document.execCommand('selectAll');
    else if (action === 'shortcuts') shortcuts = true;
  }

  function enter(app: Software) {
    const url = location.protocol + '//' + app.id + '.' + location.host + (sameWindow ? '/#from-launcher' : '/');
    if (sameWindow) location.assign(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  }

  async function create() {
    if (saving) return;
    if (!name.value.trim()) { invalid = true; name.focus(); return; }
    saving = true;
    error = '';
    try {
      const app = await request<Software>('create', {
        name: name.value.trim(), settings: { description: description.value, free_mode: free, verify_device: verify },
      });
      remote.update(app);
      dialog.close();
    } catch (reason) { error = String(reason); }
    finally { saving = false; }
  }
</script>

<div class="workbench">
  <ActivityBar {command} enabled={false} visible={false} panel="software" active="list"
    open={() => void remote.refresh()} togglePanel={() => {}} />
  <main>
    <vscode-tabs selected-index={0}>
      <vscode-tab-header slot="header" title={location.host}>
        <span slot="content-before"><Server size={16} /></span>
        <span class="filename">{location.host}</span>
      </vscode-tab-header>
      <vscode-tab-panel>
        <section aria-label="软件列表">
          <h1>{location.host}</h1>
          <p>{remote.error ? '未连接' : '已连接'}</p>
          <div class="row">
            <h2>软件列表</h2>
            <vscode-button {@attach (el: HTMLElement) => on(el, 'click', () => command('create'))}>创建软件</vscode-button>
            <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => command('refresh'))}>刷新</vscode-button>
          </div>
          {#if remote.error}<p role="alert">{remote.error}</p>{/if}
          {#each remote.apps as app (app.id)}
            <div class="row" data-software={app.id}>
              <div><strong>{app.name}</strong>{#if app.settings.description}<span>{app.settings.description}</span>{/if}</div>
              {#if !app.enabled}<span>已停用</span>{/if}
              <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => enter(app))}>转到软件</vscode-button>
            </div>
          {:else}{#if !remote.error}<p>这台服务器还没有软件。</p>{/if}{/each}
          {#if mobile && history.length > 1}
            <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => history.back())}>切换服务器</vscode-button>
          {/if}
        </section>
      </vscode-tab-panel>
    </vscode-tabs>
  </main>
  <footer role="status"><span>已打开 1</span></footer>
</div>
<dialog bind:this={dialog} aria-label="创建软件" oncancel={event => { if (saving) event.preventDefault(); else error = ''; }}>
  <form autocomplete="off" onsubmit={event => { event.preventDefault(); void create(); }}>
    <h2>创建软件</h2>
    <vscode-label for="software-name">软件名称</vscode-label>
    <vscode-textfield id="software-name" maxlength={64} bind:this={name} aria-invalid={invalid}
      {@attach (el: HTMLElement) => on(el, 'input', () => invalid = false)}
      {@attach (el: HTMLElement) => on(el, 'keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void create(); }
      })}></vscode-textfield>
    {#if invalid}<span role="alert">请输入软件名称</span>{/if}
    <vscode-label for="software-description">描述</vscode-label>
    <vscode-textarea id="software-description" maxlength={500} rows={3} bind:this={description}></vscode-textarea>
    <vscode-checkbox checked={!free && verify} disabled={free}
      {@attach (el: HTMLElementTagNameMap['vscode-checkbox']) => on(el, 'change', () => verify = el.checked)}>校验设备</vscode-checkbox>
    <vscode-checkbox checked={free}
      {@attach (el: HTMLElementTagNameMap['vscode-checkbox']) => on(el, 'change', () => free = el.checked)}>免费模式</vscode-checkbox>
    {#if free}<span>免费模式下不校验卡密和设备。</span>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
    <div class="buttons"><vscode-button secondary type="button" disabled={saving} {@attach (el: HTMLElement) => on(el, 'click', () => { error = ''; dialog.close(); })}>取消</vscode-button>
      <vscode-button type="submit" disabled={saving}>创建软件</vscode-button></div>
  </form>
</dialog>
{#if shortcuts}
  <Dialog title="键盘快捷键" confirm="关闭" busy={false} issue="" submit={() => shortcuts = false} escape={() => shortcuts = false}>
    <p>F10 打开菜单，Esc 关闭菜单或取消创建。</p>
  </Dialog>
{/if}
<style>
  :global(html body) { padding: 0; }
  .workbench {
    display: grid;
    --title-height: 35px;
    grid-template: var(--title-height) minmax(0, 1fr) 22px / 48px minmax(0, 1fr);
    height: 100vh;
  }

  /* 与客户端收起侧栏时的分隔线对齐。 */
  main { margin-inline-start: 1px; min-width: 0; overflow: hidden; }
  vscode-tabs {
    container-type: inline-size;
    display: grid;
    height: 100%;
    grid-template: auto minmax(0, 1fr) / minmax(0, 1fr);
    overflow-x: auto;
    scrollbar-width: none;
    background: var(--vscode-editorGroupHeader-tabsBackground);
    --vscode-settings-headerBorder: var(--vscode-editorGroupHeader-tabsBorder);
  }

  vscode-tab-header {
    position: relative;
    height: 35px;
    background: var(--vscode-tab-inactiveBackground);
    border-right: 1px solid var(--vscode-tab-border);
    --vscode-foreground: var(--vscode-tab-inactiveForeground);
    --vscode-panelTitle-activeForeground: var(--vscode-tab-activeForeground);
  }

  vscode-tab-header:global([active]) {
    background: var(--vscode-tab-activeBackground);
    --vscode-foreground: var(--vscode-tab-activeForeground);
  }

  vscode-tab-header:global([active])::before {
    content: '';
    position: absolute;
    inset: 0;
    border-top: 1px solid var(--vscode-tab-activeBorderTop, transparent);
    pointer-events: none;
    z-index: 1;
  }

  .filename {
    display: block;
    max-width: calc(100cqi - 72px);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  [slot='content-before'] {
    display: flex;
    margin-inline: 2px 6px;
  }

  vscode-tab-panel {
    position: sticky;
    left: 0;
    overflow: auto;
    background: var(--vscode-editor-background);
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

  section { max-width: 680px; margin: clamp(20px, 6vh, 72px) auto; padding-inline: 24px; }
  h1 { margin: 0; font-weight: 400; }
  h2 { font-weight: 500; font-size: 1.2em; }
  .row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-block: 14px; }
  h1, .row > div, .row h2 { margin-right: auto; min-width: 0; overflow-wrap: anywhere; }
  p, span { display: block; color: var(--vscode-descriptionForeground); overflow-wrap: anywhere; }
  [role=alert] { color: var(--vscode-errorForeground); }
  dialog { width: min(390px, 80vw); background: var(--vscode-editorWidget-background); color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border); }
  form { display: grid; gap: 8px; }
  .buttons { display: flex; gap: 9px; justify-content: flex-end; margin-top: 14px; }
  vscode-textfield, vscode-textarea { width: 100%; }
</style>
