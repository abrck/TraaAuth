<script lang="ts">
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import { onMount, untrack } from 'svelte';
  import { on } from 'svelte/events';
  import { workspace } from '../host/workspace.svelte';
  import { request, resourceRoot, type Software } from './Remote.svelte';
  import { dateOf } from './licenses';
  import Action from './Action.svelte';
  import '@vscode-elements/elements/dist/vscode-collapsible/index.js';
  import '@vscode-elements/elements/dist/vscode-table/index.js';
  import '@vscode-elements/elements/dist/vscode-table-header/index.js';
  import '@vscode-elements/elements/dist/vscode-table-header-cell/index.js';
  import '@vscode-elements/elements/dist/vscode-table-body/index.js';
  import '@vscode-elements/elements/dist/vscode-table-row/index.js';
  import '@vscode-elements/elements/dist/vscode-table-cell/index.js';

  type Diagnostic = {
    serial: number; time: number; first: number; count: number; revision: number; action: string; message: string;
    path?: string; line?: number; stamp?: string;
  };
  let { app, open }: {
    app: Software;
    open: (path: string, line?: number, stamp?: string) => void;
  } = $props();
  const revision = $derived(app.id + ':' + app.revision);
  let visible = $state(!document.hidden);
  let items = $state.raw<Diagnostic[]>();
  let limit = $state(0);
  let error = $state('');
  let pending = $state.raw<AbortController>();

  async function refresh() {
    if (pending || !visible) return;
    pending = new AbortController();
    const { signal } = pending;
    try {
      const result = await request<{ limit: number; items: Diagnostic[] }>('diagnostics_list', { app }, signal);
      if (signal.aborted) return;
      limit = result.limit;
      items = result.items;
      error = '';
    } catch (reason) {
      if (signal.aborted) return;
      items = undefined;
      error = typeof reason === 'string' ? reason : '连接已中断，请重新打开服务器';
    } finally {
      if (!signal.aborted) pending = undefined;
    }
  }

  onMount(() => on(document, 'visibilitychange', () => { visible = !document.hidden; }));
  $effect(() => {
    void revision;
    items = undefined;
    error = '';
    if (!visible) return;
    untrack(refresh);
    const timer = window.setInterval(refresh, 5000);
    return () => {
      pending?.abort();
      pending = undefined;
      window.clearInterval(timer);
    };
  });

  function source(item: Diagnostic) {
    if (!item.path?.endsWith('.lua')) return;
    const path = resourceRoot(app.id) + item.path;
    if (workspace.snapshot.entries.includes(path) && workspace.snapshot.stamps[path]) return path;
  }
</script>

<section aria-label="运行诊断">
  <header>
    <strong>{app.name}</strong>
    <vscode-toolbar-button label={error?'重试刷新运行诊断':'刷新运行诊断'} title={error?'重试刷新运行诊断':'刷新运行诊断'} disabled={!!pending || undefined}
      {@attach (el:HTMLElement) => on(el,'click',refresh)}><RefreshCw size={16}/></vscode-toolbar-button>
  </header>
  {#if limit}<p>本进程保留最近 {limit} 组错误，按最后出现时间排列。重启后清空。可见时每 5 秒刷新。</p>{/if}
  {#if error}
    <p role="alert">{error} <Action disabled={!!pending} click={refresh}>重试</Action></p>
  {:else if !items}
    <p role="status">正在读取…</p>
  {:else if !items.length}
    <p role="status">当前进程还没有记录到 Lua 运行错误</p>
  {:else}
    <!-- VSCode Elements 2.5.1 仅在切换到紧凑模式时为已有行添加列标签。 -->
    {#key items[0].serial}
      <vscode-table bordered-rows responsive breakpoint={760} columns={['22%', '15%', '26%', '24%', '13%']}>
        <vscode-table-header slot="header">
          {#each ['最后出现', '操作', '说明', '位置', '源码'] as title}
            <vscode-table-header-cell>{title}</vscode-table-header-cell>
          {/each}
        </vscode-table-header>
        <vscode-table-body slot="body">
          {#each items as item (item.serial)}
            {@const path = source(item)}
            <vscode-table-row>
              <vscode-table-cell>{dateOf(item.time)} · #{item.serial}</vscode-table-cell>
              <vscode-table-cell><code>{item.action}</code></vscode-table-cell>
              <vscode-table-cell>
                {item.message}
                <vscode-collapsible heading={item.count + ' 次'}>
                  <div>首次 {dateOf(item.first)}</div>
                  <div>最后 {dateOf(item.time)}</div>
                  <div>软件版本 #{item.revision}</div>
                </vscode-collapsible>
              </vscode-table-cell>
              <vscode-table-cell>
                {#if item.path}
                  <code>{item.path}{item.line ? ':' + item.line : ''}</code>
                  {#if !path}<div>文件已移动或删除</div>
                  {:else if !item.stamp}<div>无法核对文件版本</div>
                  {:else if workspace.snapshot.stamps[path] !== item.stamp}<div>出错后文件已更新</div>
                  {:else if !item.line}<div>行号不可用</div>{/if}
                {:else}位置不可用{/if}
              </vscode-table-cell>
              <vscode-table-cell>
                {#if path}<Action click={() => open(path, item.line, item.stamp)}>打开源码</Action>{/if}
              </vscode-table-cell>
            </vscode-table-row>
          {/each}
        </vscode-table-body>
      </vscode-table>
    {/key}
  {/if}
</section>

<style>
  section { margin:20px }
  header { display:flex; flex-wrap:wrap; align-items:center; gap:10px; justify-content:space-between }
  p { color:var(--vscode-descriptionForeground) }
  [role=alert] { color:var(--vscode-errorForeground) }
  vscode-table-cell { user-select:text; white-space:normal; overflow-wrap:anywhere }
</style>
