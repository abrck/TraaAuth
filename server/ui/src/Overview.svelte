<script lang="ts">
  import { untrack } from 'svelte';
  import { on } from 'svelte/events';
  import Copy from '@lucide/svelte/icons/copy';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';
  import { actionPages, manageActions, request, type Software } from './Remote.svelte';
  import type { Overview, Status } from './licenses';
  import OverviewCharts from './OverviewCharts.svelte';
  import Action from './Action.svelte';
  import Dialog from './Dialog.svelte';

  let { app, active, dark, edit }: {
    app: Software; active: boolean; dark: boolean;
    edit: () => void;
  } = $props();
  let stats = $state.raw<Overview>();
  let supported = $state<boolean>();
  let details = $state<Promise<{ public_key: string }>>();
  let copied = $state('');
  let copyError = $state('');
  let refreshId = $state<symbol>();
  const loading = $derived(!!refreshId);
  let error = $state('');
  const revision = $derived(app.revision);
  const total = $derived(stats ? Object.values(stats.status).reduce((sum, n) => sum + n, 0) : 0);

  async function refresh() {
    const current = Symbol();
    const target = app;
    refreshId = current;
    try {
      if (supported === undefined) {
        const manage = await manageActions(target);
        if (refreshId !== current) return;
        supported = manage.includes('overview');
      }
      error = '';
      if (!supported) return;
      const offset = -new Date().getTimezoneOffset();
      let result: Overview | undefined;
      for await (const part of actionPages<Overview>(target, 'overview', { offset })) {
        if (refreshId !== current) return;
        if (!result) result = part;
        else {
          for (const key of Object.keys(part.status) as Status[]) result.status[key] += part.status[key];
          result.sessions += part.sessions;
          result.activated_count += part.activated_count;
          for (let i = 0; i < 7; i++) {
            result.created[i] += part.created[i];
            result.activated[i] += part.activated[i];
          }
        }
      }
      stats = result;
    } catch (reason) {
      if (current === refreshId) error = String(reason);
    } finally {
      if (current === refreshId) refreshId = undefined;
    }
  }

  $effect(() => {
    if (!active) return;
    void revision;
    supported = undefined;
    untrack(() => void refresh());
    const timer = window.setInterval(() => { if (!loading && supported !== false) void refresh(); }, 15000);
    return () => { refreshId = undefined; window.clearInterval(timer); };
  });

  async function copy(label: string, value: string) {
    copyError = copied = '';
    try {
      await navigator.clipboard.writeText(value);
      copied = '已复制' + label;
    } catch { copyError = '无法写入剪贴板，请选中文本手动复制'; }
  }
</script>

<section aria-label="软件概览">
  <header>
    <h1>{app.name}</h1>
    <span>{app.enabled ? '已启用' : '已停用'}</span>
    <div class="actions">
      <Action primary click={edit}>软件设置</Action>
      <Action click={() => { copied = copyError = ''; details = request<{ public_key: string }>('signing_key', { app }); }}>接入信息</Action>
      <vscode-toolbar-button label={error?'重试刷新概览':'刷新概览'} title={error?'重试刷新概览':'刷新概览'} disabled={loading || undefined}
        {@attach (el: HTMLElement) => on(el, 'click', () => { if (!loading) void refresh(); })}><RefreshCw size={16} /></vscode-toolbar-button>
    </div>
  </header>
  {#if app.settings.description}<p class="description">{app.settings.description}</p>{/if}
  {#if error}<p role="alert">{error} <Action disabled={loading} click={refresh}>重试</Action></p>{/if}
  {#if supported === false}
    <p>当前 main.lua 未提供概览。</p>
  {:else if stats}
    <dl>
      <div><dt>总卡密</dt><dd>{total}</dd><span>今日新增 {stats.created[6]}</span></div>
      <div><dt>已激活</dt><dd>{stats.activated_count}</dd><span>今日激活 {stats.activated[6]}</span></div>
      <div><dt>激活率</dt><dd>{total ? (100 * stats.activated_count / total).toFixed(1) + '%' : '—'}</dd><span>未使用 {stats.status.unused}</span></div>
      <div><dt>在线会话</dt><dd>{stats.sessions}</dd><span>{app.settings.free_mode ? '免费模式' : app.settings.verify_device === undefined ? '按卡密校验' : app.settings.verify_device ? '按设备上限绑定' : '不校验设备'}</span></div>
    </dl>
    {#if active}<OverviewCharts {stats} {dark} />{/if}
  {:else if loading}<p role="status">正在加载概览…</p>{/if}
  {#if details}
    <Dialog wide title="接入信息" confirm="关闭" busy={false} issue={copyError} submit={() => details = undefined} escape={() => details = undefined}>
      <p>软件 ID</p>
      <code>{app.id}</code>
      <vscode-toolbar-button label="复制软件 ID" title="复制软件 ID" {@attach (el:HTMLElement) => on(el,'click',()=>void copy('软件 ID',app.id))}><Copy size={16}/></vscode-toolbar-button>
      <p>签名公钥</p>
      {#await details}
        <p role="status">正在读取签名公钥…</p>
      {:then key}
        <code>{key.public_key}</code>
        <vscode-toolbar-button label="复制签名公钥" title="复制签名公钥" {@attach (el:HTMLElement) => on(el,'click',()=>void copy('签名公钥',key.public_key))}><Copy size={16}/></vscode-toolbar-button>
      {:catch reason}
        <p role="alert">{String(reason)} <Action click={() => details = request<{ public_key: string }>('signing_key', { app })}>重试</Action></p>
      {/await}
      {#if copied}<p role="status">{copied}</p>{/if}
    </Dialog>
  {/if}
</section>

<style>
  section { container-type: inline-size; max-width: 680px; margin: clamp(20px, 6vh, 72px) auto; padding-inline: 24px; overflow-wrap: anywhere; }
  header, .actions { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  h1 { margin: 0; font-weight: 400; }
  .actions { margin-left: auto; }
  .description { white-space: pre-wrap; }
  span { color: var(--vscode-descriptionForeground); }
  code { display: block; margin-bottom: 8px; user-select: text; overflow-wrap: anywhere; font-family: var(--vscode-editor-font-family); }
  dl { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; padding-block: 20px; margin-block: 20px 12px; border-block: 1px solid var(--vscode-widget-border, var(--vscode-editorGroup-border)); }
  dd { margin: 4px 0; font-size: 1.9em; font-weight: 500; font-variant-numeric: tabular-nums; }
  [role='alert'] { color: var(--vscode-errorForeground); }
  @container (max-width: 500px) {
    dl { grid-template-columns: repeat(2, 1fr); }
    .actions { margin: 0; width: 100%; }
  }
</style>
