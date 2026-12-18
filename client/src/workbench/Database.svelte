<script lang="ts">
  import { onMount } from 'svelte';
  import { on } from 'svelte/events';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import '@vscode-elements/elements/dist/vscode-collapsible/index.js';
  import { databaseSchema, type DatabaseSpace } from '../../host/sources';
  import type { ServerTab } from './ServerTab.svelte';

  let { server }: { server: ServerTab } = $props();
  let spaces = $state.raw<DatabaseSpace[]>([]);
  let loading = $state(false);
  let error = $state('');
  const purpose: Record<string, string> = {
    applications: '软件的标识、设置和版本', application_data: '按软件 ID 和键隔离的持久记录',
    application_live: '带截止时间的临时记录', service_identity: '服务签名身份',
    _space: '空间定义', _index: '索引定义', _schema: '数据库版本和标识',
    _user: '用户和角色', _priv: '权限授予关系', _cluster: '复制集成员', _collation: '排序规则',
    _func: '函数定义', _func_index: '函数与索引的关联', _trigger: '触发器定义',
    _ck_constraint: '检查约束', _fk_constraint: '外键约束', _session_settings: '会话设置',
    _sequence: '序列定义', _sequence_data: '序列进度', _space_sequence: '空间与序列的关联',
    _truncate: '空间清空记录', _gc_consumers: '日志回收进度', _recovery_point: '恢复点',
    _vinyl_deferred_delete: 'Vinyl 延迟删除',
  };

  export async function refresh() {
    if (loading || !server.online) return;
    loading = true;
    error = '';
    try {
      spaces = await databaseSchema(server.id);
    } catch (reason) {
      spaces = [];
      error = String(reason);
    } finally { loading = false; }
  }
  onMount(() => { void refresh(); });
</script>

<section aria-label="数据库结构">
  <header>
    <h1>{server.title}</h1>
    <span>只读</span>
    <vscode-toolbar-button label="刷新数据库结构" title="刷新数据库结构" disabled={loading || undefined}
      {@attach (el: HTMLElement) => on(el, 'click', () => void refresh())}><RefreshCw size={16} /></vscode-toolbar-button>
  </header>
  {#if loading}<p role="status">正在读取数据库结构…</p>
  {:else if error}
    <p role="alert">读取失败 · {error}</p>
    <vscode-button secondary {@attach (el: HTMLElement) => on(el, 'click', () => void refresh())}>重试</vscode-button>
  {:else if !spaces.length}<p role="status">当前服务器没有可显示的空间。</p>{/if}
  {#if spaces.length}
    <p>积分等 JSON 属性请在对应软件的「自定义数据」中编辑。</p>
    {#each spaces as space, i (space.name)}
      {#if !i || space.system !== spaces[i - 1].system}
        <h2>{space.system ? 'Tarantool 系统空间' : 'TraaAuth 核心空间'}</h2>
      {/if}
      {@const view = space.name.startsWith('_v') && purpose[space.name.replace(/^_v/, '_')]}
      <vscode-collapsible heading={space.name} open={i === 0} data-space={space.name}>
        <p>{view ? view + '的权限视图' : purpose[space.name] ?? '系统元数据'}</p>
        <div class="definitions">
          <div>
            <strong>字段与类型</strong>
            {#if space.fields.length}
              <ol>{#each space.fields as field}<li>{field.name} · {field.type}</li>{/each}</ol>
            {:else}<p>未声明字段格式</p>{/if}
          </div>
          <div>
            <strong>索引与组成顺序</strong>
            {#each space.indexes as index}
              <p data-index={index.name}>
                {index.name} · {index.primary ? '主键' : '二级索引'} · {index.type} · {index.unique ? '唯一' : '非唯一'}<br />
                {#each index.parts as part, n}{#if n} → {/if}{space.fields[part.field - 1]?.name ?? '字段 #' + part.field}{part.path ?? ''} ({part.type}){part.order ? (part.order === 'asc' ? ' 升序' : ' 降序') : ''}{/each}
              </p>
            {:else}<p>无索引</p>{/each}
          </div>
        </div>
      </vscode-collapsible>
    {/each}
  {/if}
</section>

<style>
  section { max-width: 880px; margin: clamp(20px, 6vh, 72px) auto; padding-inline: 24px; overflow-wrap: anywhere; }
  header { display: flex; align-items: center; gap: 12px; }
  h1 { margin: 0 auto 0 0; font-weight: 400; font-size: 1.3em; min-width: 0; }
  h2 { font-size: 1.2em; font-weight: 500; }
  header span { white-space: nowrap; }
  .definitions { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 250px), 1fr)); gap: 8px; }
  ol { padding-inline-start: 28px; }
  [role=alert] { color: var(--vscode-errorForeground); }
</style>
