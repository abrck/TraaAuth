<script lang="ts">
  import { on } from 'svelte/events';
  import { MediaQuery } from 'svelte/reactivity';
  import '@vscode-elements/elements/dist/vscode-button/index.js';
  import '@vscode-elements/elements/dist/vscode-textfield/index.js';
  import '@vscode-elements/elements/dist/vscode-label/index.js';
  import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';
  import X from '@lucide/svelte/icons/x';
  import { applyTheme, themes } from '../src/shared/theme';
  import { address, recentServers, storeServers } from './servers';

  const dark = new MediaQuery('(prefers-color-scheme: dark)');
  $effect(() => applyTheme(themes[dark.current ? 0 : 1]));
  let field: HTMLElementTagNameMap['vscode-textfield'];
  let servers = $state(recentServers());
  let error = $state('');

  function update(next: string[]) {
    servers = next;
    storeServers(servers);
    error = '';
  }

  function connect(value: string) {
    const origin = address(value);
    if (!origin) {
      error = '请输入不含账户、路径或参数的 HTTPS 管理地址';
      field.focus();
      return;
    }
    update([origin, ...servers.filter(item => item !== origin)].slice(0, 12));
    location.assign(origin + '/#mobile');
  }
</script>

<main>
  <h1>快速开始</h1>
  <form onsubmit={event => { event.preventDefault(); connect(field.value); }}>
    <vscode-label for="server">管理地址</vscode-label>
    <vscode-textfield id="server" aria-label="管理地址" placeholder="https://console.example.com"
      bind:this={field} invalid={!!error} {@attach (el: HTMLElement) => on(el, 'input', () => error = '')}></vscode-textfield>
    {#if error}<p role="alert">{error}</p>{/if}
    <vscode-button type="submit">连接</vscode-button>
  </form>
  {#if servers.length}
    <h2>最近的服务器</h2>
    <ul aria-label="最近的服务器">
      {#each servers as origin (origin)}
        <li>
          <a href={origin + '/#mobile'} onclick={event => { event.preventDefault(); connect(origin); }}>{origin}</a>
          <vscode-toolbar-button title="移除" label={'移除 ' + origin}
            {@attach (el: HTMLElement) => on(el, 'click', () => update(servers.filter(item => item !== origin)))}>
            <X size={18} />
          </vscode-toolbar-button>
        </li>
      {/each}
    </ul>
  {:else}
    <p>还未添加服务器。连接后可以创建或打开软件。</p>
  {/if}
</main>

<style>
  :global(html body) { padding: 0; }
  main { max-width: 32rem; margin: 0 auto; padding: max(32px, env(safe-area-inset-top)) 20px max(20px, env(safe-area-inset-bottom)); }
  h1 { margin-block: 16px 28px; }
  h2 { margin-block: 28px 8px; }
  form { display: grid; gap: 10px; }
  vscode-textfield, vscode-button { width: 100%; }
  vscode-button { min-height: 40px; }
  p { color: var(--vscode-descriptionForeground); }
  [role='alert'] { color: var(--vscode-errorForeground); margin: 0; }
  ul { list-style: none; padding: 0; margin: 0; }
  li { display: flex; align-items: center; gap: 12px; border-top: 1px solid var(--vscode-widget-border, var(--vscode-editorGroup-border)); }
  a { flex: 1; padding-block: 14px; overflow-wrap: anywhere; color: var(--vscode-textLink-foreground); }
  vscode-toolbar-button { flex: none; width: 44px; height: 44px; }
</style>
