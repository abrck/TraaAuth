<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { on } from 'svelte/events';
  import '@vscode-elements/elements/dist/vscode-checkbox/index.js';
  import '@vscode-elements/elements/dist/vscode-single-select/index.js';
  import '@vscode-elements/elements/dist/vscode-option/index.js';
  import { serverLogs, type ServerEvent } from '../../host/sources';
  import type { ServerTab } from './ServerTab.svelte';

  let { server, active }: { server: ServerTab; active: boolean } = $props();
  let rows = $state.raw<ServerEvent[]>([]);
  let selected = $state<number[]>([]);
  let search = $state('');
  let level = $state('全部');
  let paused = $state(false);
  let visible = $state(!document.hidden);
  let error = $state('');
  let feedback = $state('');
  let gap = $state('');
  let started = $state(0);
  let limit = $state(0);
  let disconnected = 0;
  let pending = $state.raw<ReturnType<typeof serverLogs>>();
  const shown = $derived(rows.filter(row => (level === '全部' || row.level === level)
    && text(row).toLowerCase().includes(search.trim().toLowerCase())));

  function date(time: number) {
    return new Date(time).toLocaleString('zh-CN', { hour12: false }) + '.' + String(time % 1000).padStart(3, '0');
  }
  function text(row: ServerEvent) {
    return '#' + row.serial + ' ' + date(row.time) + ' ' + row.level + ' · ' + row.source + ' · ' + row.message;
  }
  function clearSelection() {
    selected = [];
    feedback = '';
  }
  async function copy() {
    const lines = shown.filter(row => selected.includes(row.serial)).map(text);
    if (!lines.length) return;
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      feedback = '已复制 ' + lines.length + ' 行';
    } catch { feedback = '无法写入剪贴板'; }
  }

  export async function refresh() {
    if (pending || !active || !server.online || paused || !visible) return;
    const last = rows[0];
    const request = serverLogs(server.id, started, last?.serial ?? 0);
    pending = request;
    try {
      const page = await request;
      if (pending !== request) return;
      if (started && page.started !== started) {
        gap = '服务已重启。上次最后事件 ' + (last ? date(last.time) : '未知') + ' 至本次启动 ' + date(page.started) + ' 的记录可能不完整。';
        rows = [];
        clearSelection();
      } else if (disconnected) {
        gap = '连接中断 ' + date(disconnected) + ' 至 ' + date(Date.now()) + '（本机时间），已按序号补读可用记录。';
      }
      const previous = rows[0];
      if (previous && page.first > previous.serial + 1) {
        const missing = '从 ' + date(previous.time) + ' 至 ' + date(page.items[0].time)
          + ' 之间的 #' + (previous.serial + 1) + ' 至 #' + (page.first - 1) + ' 已被覆盖。';
        gap = disconnected ? gap + ' ' + missing : missing;
      }
      if (page.items.length) {
        rows = [...page.items.reverse(), ...rows.filter(row => row.serial >= page.first)];
        selected = selected.filter(serial => serial >= page.first);
      }
      started = page.started;
      limit = page.limit;
      disconnected = 0;
      error = '';
    } catch (reason) {
      if (pending !== request) return;
      error = String(reason);
      disconnected ||= Date.now();
    } finally {
      if (pending === request) pending = undefined;
    }
  }

  onMount(() => on(document, 'visibilitychange', () => { visible = !document.hidden; }));
  $effect(() => {
    if (!server.online) { disconnected ||= Date.now(); return; }
    if (!active || !visible || paused || error) return;
    untrack(refresh);
    const timer = window.setInterval(refresh, 1000);
    return () => {
      pending = undefined;
      window.clearInterval(timer);
    };
  });
</script>

<section aria-label="服务器日志">
  <header>
    <h1>{server.title}</h1>
    <span role="status">{!server.online ? '已断开' : error ? '跟随中断' : paused ? '已暂停' : !started ? '正在读取…' : '正在跟随'}</span>
    {#if error && server.online}
      <vscode-button disabled={!!pending} {@attach (el: HTMLElement) => on(el, 'click', () => error = '')}>重试</vscode-button>
    {:else if server.online}
      <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => paused = !paused)}>{paused ? '恢复跟随' : '暂停'}</vscode-button>
    {/if}
  </header>
  <p>TraaAuth 进程摘要{started ? ' · ' + date(started) + ' 启动 · 最近 ' + limit + ' 条' : ''}</p>
  {#if !server.online}<p role="alert">请重新连接原服务器。下方保留断开前的记录。</p>
  {:else if error}<p role="alert">{error}。下方保留最后一次读取结果。</p>{/if}
  {#if gap}<p role="status">{gap}</p>{/if}
  {#if rows.length && rows[rows.length - 1].serial > 1}
    <p>可查起点 {date(rows[rows.length - 1].time)}，本次启动后更早的记录已被覆盖。</p>
  {/if}
  <vscode-collapsible heading="日志来源与补查">
    <p>仅显示本进程开始记录后的启动、网络、项目与错误摘要。启动早期、容器和宿主日志未接入。更早的输出请由管理员按「帮助 → 使用手册 → 服务器日志」核对启动终端或已有容器日志。未留存的内容无法补回。</p>
  </vscode-collapsible>
  <div class="controls">
    <div>
      <vscode-label for="log-search">检索</vscode-label>
      <vscode-textfield id="log-search" value={search} {@attach (el: HTMLElementTagNameMap['vscode-textfield']) => on(el, 'input', () => { search = el.value; clearSelection(); })}></vscode-textfield>
    </div>
    <div>
      <vscode-label for="log-level">级别</vscode-label>
      <vscode-single-select id="log-level" value={level} aria-label="级别"
        {@attach (el: HTMLElementTagNameMap['vscode-single-select']) => on(el, 'change', () => { level = el.value; clearSelection(); })}>
        {#each ['全部', '信息', '警告', '错误'] as value}
          <vscode-option {value} selected={value === level}>{value}</vscode-option>
        {/each}
      </vscode-single-select>
    </div>
    <vscode-button secondary disabled={!selected.length} {@attach (el: HTMLElement) => on(el, 'click', copy)}>复制选中行（{selected.length}）</vscode-button>
    {#if feedback}<span role="status">{feedback}</span>{/if}
  </div>
  {#if started && !shown.length}<p>{rows.length ? '没有匹配的日志' : '当前进程暂无日志'}</p>{/if}
  {#each shown as row (row.serial)}
    <div class="entry" data-serial={row.serial} data-time={row.time}>
      <vscode-checkbox checked={selected.includes(row.serial)}
        {@attach (el: HTMLElementTagNameMap['vscode-checkbox']) => on(el, 'change', () => {
          selected = el.checked ? [...selected, row.serial] : selected.filter(id => id !== row.serial);
          feedback = '';
        })}>{text(row)}</vscode-checkbox>
    </div>
  {/each}
</section>

<style>
  section { max-width: 980px; margin: 20px auto; padding-inline: 20px; overflow-wrap: anywhere; }
  header, .controls { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  h1 { margin: 0 auto 0 0; font-size: 1.3em; font-weight: 400; }
  .controls { margin-block: 12px; align-items: end; }
  .controls > div { display: grid; gap: 4px; min-width: 0; }
  .controls > div:first-child { flex: 1 1 160px; }
  vscode-textfield { min-width: 0; width: 100%; }
  vscode-single-select { width: 102px; }
  .entry { padding-block: 4px; }
  vscode-checkbox { max-width: 100%; white-space: normal; }
  [role=alert] { color: var(--vscode-errorForeground); }
</style>
