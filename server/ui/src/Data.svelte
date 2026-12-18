<script lang="ts">
  import { onMount } from 'svelte';
  import { on } from 'svelte/events';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import { request, type Software } from './Remote.svelte';
  import { SourceFile } from './SourceFile.svelte';
  import Action from './Action.svelte';
  import Field from './Field.svelte';
  import Dialog from './Dialog.svelte';
  import '@vscode-elements/elements/dist/vscode-table/index.js';
  import '@vscode-elements/elements/dist/vscode-table-header/index.js';
  import '@vscode-elements/elements/dist/vscode-table-header-cell/index.js';
  import '@vscode-elements/elements/dist/vscode-table-body/index.js';
  import '@vscode-elements/elements/dist/vscode-table-row/index.js';
  import '@vscode-elements/elements/dist/vscode-table-cell/index.js';

  type Page = { rows: { key: string; type: string; preview: string }[]; after?: string };
  type Detail = { key: string; source: string };
  const types: Record<string, string> = { object: '对象', array: '数组', string: '字符串', number: '数字', boolean: '布尔值' };
  let { app, dark, files }: { app: Software; dark: boolean; files: Record<string, SourceFile> } = $props();
  let query = $state('');
  let prefix = $state('');
  let previous = $state<string[]>([]);
  let page = $state.raw<Page>();
  let busy = $state(false);
  let error = $state('');
  let saved = $state(false);
  let confirming = $state(false);
  let deleted = $state(false);
  let created = $state('');
  let failedKey = $state('');
  let closed = false;

  // 键和正文共用数据标签的保存、关闭保护和热更新。键不参与资源路径解析。
  class DataFile extends SourceFile {
    key = $state('');
    creating = $state(false);
    review = $state<{ server?: string; needsRead: boolean }>({ needsRead: false });

    get dirty() { return (this.creating && this.key !== '') || super.dirty; }
  }

  const record = $derived(files['app:data'] as DataFile | undefined);

  function edit(value?: Detail, needsRead = false) {
    const doc = new DataFile('app:data', value?.source ?? '{}', 0);
    doc.key = value?.key ?? '';
    doc.creating = !value;
    doc.review.needsRead = needsRead;
    files['app:data'] = doc;
    saved = false;
  }

  function fillExample() {
    const draft = new DataFile('app:data', '{"label":"测试会员","points":100}', 0);
    draft.key = 'points:member-001';
    draft.creating = true;
    files['app:data'] = draft;
    saved = false;
  }

  function revert(doc: DataFile) {
    const { server, needsRead } = doc.review;
    edit({ key: doc.key, source: server ?? doc.base }, needsRead && server === undefined);
  }

  async function list(filter = prefix, cursors = previous) {
    busy = true;
    error = '';
    deleted = false;
    failedKey = '';
    prefix = filter;
    previous = cursors;
    page = undefined;
    try {
      page = await request<Page>('data_list', { app, input: { prefix, after: previous.at(-1) } });
    } catch (reason) {
      error = '加载失败，请重试。' + String(reason);
    } finally { busy = false; }
  }

  onMount(() => {
    if (!record) void list();
    return () => { closed = true; };
  });

  function read(key: string) {
    return request<Detail>('data_read', { app, input: { key } });
  }

  async function open(key: string) {
    busy = true;
    error = '';
    try {
      const value = await read(key);
      if (!closed && !record?.dirty) edit(value);
    } catch (reason) {
      if (record) record.error = String(reason);
      else { failedKey = key; error = '读取失败。' + String(reason); }
    }
    finally { busy = false; }
  }

  function back() {
    if (record?.dirty && !window.confirm(record.creating ? '放弃新建记录？' : '放弃对“' + record.key + '”的更改？')) return;
    delete files['app:data'];
    void list();
  }

  function message(reason: unknown) {
    return reason === '未知操作' ? '此服务器不支持该操作，请升级服务端并重新构建镜像。' : String(reason);
  }

  async function remove(doc: DataFile) {
    if (doc.saving || doc.creating || doc.dirty || doc.review.needsRead) return;
    doc.saving = true;
    saved = false;
    try {
      await request('data_delete', { app, input: { key: doc.key, expected: doc.base } });
      if (created === doc.key) created = '';
      delete files['app:data'];
      void list();
      deleted = true;
    } catch (reason) {
      doc.error = message(reason);
      doc.review.needsRead = true;
    } finally {
      doc.saving = false;
      confirming = false;
    }
  }

  export async function save() {
    const doc = record;
    if (!doc || doc.saving || busy || confirming) return;
    saved = false;
    const key = doc.key;
    if (!key) { doc.error = '请输入键'; return; }
    let stored: Detail | undefined;
    await doc.save(async source => {
      // 仅检查语法，直接提交编辑器原文，避免 JS 重编码改变数字精度。
      try { JSON.parse(source); } catch (reason) { throw 'JSON 格式无效。' + String(reason); }
      if (doc.creating) {
        try {
          stored = await request<Detail>('data_create', { app, input: { key, source } });
          created = key;
          doc.creating = false;
        } catch (reason) { throw message(reason); }
        return;
      }
      try {
        stored = await request<Detail>('data_save', { app, input: { key, expected: doc.base, source } });
      } catch (reason) {
        doc.review.server = undefined;
        doc.review.needsRead = true;
        try {
          const latest = await read(key);
          doc.review.needsRead = latest.source !== doc.base;
          if (doc.review.needsRead) doc.review.server = latest.source;
        } catch (failure) {
          throw String(reason) + '。无法核对服务器值（' + String(failure) + '）。草稿已保留，再次保存时会重新核对原值。';
        }
        throw reason;
      }
    });
    if (!stored) return;
    doc.review.server = undefined;
    doc.review.needsRead = false;
    if (!doc.dirty && stored.source !== doc.base) edit(stored);
    saved = true;
  }
</script>

<section aria-label="自定义数据">
  {#if record}
    {@const doc = record}
    <header>
      <Action disabled={doc.saving || busy} click={back}>返回列表</Action>
      {#if doc.creating}
        <Field id="data-key" label="键（记录名）" bind:value={doc.key} disabled={doc.saving} required />
      {:else}
        <strong>{doc.key}</strong>
      {/if}
      <span>记录内容（JSON） · 最多 64 KiB</span>
      {#if doc.creating}
        <Action primary disabled={doc.saving} click={save}>创建</Action>
      {:else}
        {#if doc.review.needsRead && !doc.dirty}
          <Action disabled={busy} click={() => open(doc.key)}>重新读取</Action>
        {:else}
          <Action disabled={doc.saving || !doc.dirty} click={() => revert(doc)}>
            {doc.review.server !== undefined ? '采用服务器值' : '撤销更改'}
          </Action>
        {/if}
        <Action disabled={doc.saving || doc.dirty || doc.review.needsRead || busy} click={() => confirming = true}>删除记录</Action>
        <Action primary disabled={doc.saving || !doc.dirty || busy} click={save}>保存</Action>
      {/if}
    </header>
    {#if doc.creating && doc.key === 'points:member-001'}<p>积分示例不会自动绑定卡密。点击「创建」才会写入。</p>{/if}
    {#if doc.error}<p role="alert">{doc.error}</p>
    {:else if saved && !doc.dirty}<p role="status">已保存</p>{/if}
    {#if doc.review.server !== undefined}
      <h3>服务器值</h3>
      <pre>{doc.review.server}</pre>
      <h3>本地草稿</h3>
    {/if}
    {#if confirming}
      <Dialog title="删除记录" confirm="确认删除" busy={doc.saving} issue="" submit={() => remove(doc)} close={() => confirming = false}>
        <div class="stack">
          <p>软件：<strong>{app.name}</strong></p>
          <p>键：<code>“{doc.key}”</code></p>
          <p>删除后无法撤销。</p>
        </div>
      </Dialog>
    {/if}
    {#key doc}
      <div class="editor" {@attach (node: HTMLElement) => doc.mount(node, () => dark, () => 0)}></div>
    {/key}
  {:else}
    <header>
      <strong>{app.name}</strong>
      <Action disabled={busy} click={() => edit()}>新建记录</Action>
      <Field id="data-prefix" label="键或前缀" bind:value={query} disabled={busy} />
      <Action primary disabled={busy} click={() => list(query, [])}>筛选</Action>
      <Action disabled={busy || !(query || prefix)} click={() => { query = ''; void list('', []); }}>清除筛选</Action>
      <vscode-toolbar-button label={error&&!failedKey?'重试刷新自定义数据':'刷新自定义数据'} title={error&&!failedKey?'重试刷新自定义数据':'刷新自定义数据'} disabled={busy || undefined}
        {@attach (el:HTMLElement) => on(el, 'click', () => { if (!busy) void list(); })}><RefreshCw size={16}/></vscode-toolbar-button>
    </header>
    {#if prefix || query !== prefix}
      <p role="status">当前筛选　{prefix || '全部记录'}{#if query !== prefix}　输入尚未应用{/if}</p>
    {/if}
    {#if created}<div><Action disabled={busy} click={() => open(created)}>查看刚创建的记录</Action> <code>{created}</code></div>{/if}
    {#if deleted}<p role="status">已删除记录</p>{/if}
    {#if error}<p role="alert">{error} <Action disabled={busy} click={() => failedKey ? open(failedKey) : list()}>重试</Action></p>{/if}
    {#if busy}<p role="status">正在加载…</p>
    {:else if page?.rows.length}
      <div class="rows">
        <vscode-table bordered-rows columns={['32%', '14%', '40%', '14%']}>
          <vscode-table-header slot="header">
            {#each ['键','类型','摘要','操作'] as title}<vscode-table-header-cell>{title}</vscode-table-header-cell>{/each}
          </vscode-table-header>
          <vscode-table-body slot="body">
            {#each page.rows as row (row.key)}
              <vscode-table-row>
                <vscode-table-cell title={row.key}><code>{row.key}</code></vscode-table-cell>
                <vscode-table-cell>{types[row.type] ?? row.type}</vscode-table-cell>
                <vscode-table-cell title={row.preview}><code>{row.preview}</code></vscode-table-cell>
                <vscode-table-cell><Action click={() => open(row.key)}>打开</Action></vscode-table-cell>
              </vscode-table-row>
            {/each}
          </vscode-table-body>
        </vscode-table>
      </div>
    {:else if !error}
      {#if previous.length}<p role="status">本页已无记录，请返回上一页。</p>
      {:else if prefix}<p role="status">没有匹配的记录，请修改或清除筛选。</p>
      {:else}
        <p role="status">暂无自定义数据。可用积分示例填写本地草稿，示例不会自动绑定卡密。</p>
        <div><Action click={fillExample}>填入积分示例</Action></div>
      {/if}
    {/if}
    {#if previous.length || page?.after}
      <footer>
        <Action disabled={busy || !previous.length} click={() => list(prefix, previous.slice(0,-1))}>上一页</Action>
        <span>第 {previous.length + 1} 页</span>
        <Action disabled={busy || !page?.after} click={() => list(prefix, [...previous, page!.after!])}>下一页</Action>
      </footer>
    {/if}
  {/if}
</section>

<style>
  section { display:flex; flex-direction:column; gap:12px; box-sizing:border-box; height:100%; padding:20px }
  header, footer { display:flex; flex-wrap:wrap; gap:8px; align-items:center }
  header { align-items:end }
  strong, code, pre, p { white-space:pre-wrap; overflow-wrap:anywhere; user-select:text }
  strong { flex:1; min-width:120px }
  p, h3, pre { margin:0 }
  [role=alert] { color:var(--vscode-errorForeground) }
  pre { max-height:25vh; overflow:auto }
  .rows { overflow:auto; min-height:120px }
  vscode-table { min-width:560px }
  .editor { flex:1; min-height:180px }
  .editor :global(.cm-editor) { height:100% }
</style>
