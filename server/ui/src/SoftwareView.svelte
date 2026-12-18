<script lang="ts">
  import { onMount } from 'svelte';
  import { on } from 'svelte/events';
  import '@vscode-elements/elements/dist/vscode-button/index.js';
  import { workspace, createSource, saveSource, refreshSources, loadSoftware } from '../host/workspace.svelte';
  import { resourceRoot, type Software } from './Remote.svelte';

  let { app, open }: { app: Software; open: (path: string) => void } = $props();
  const root = $derived(resourceRoot(app.id));
  const entry = $derived(root + 'App.svelte');
  const exists = $derived(workspace.snapshot.entries.includes(entry));
  let view = $state.raw<Awaited<ReturnType<typeof loadSoftware>>>();
  let issue = $state('');
  let busy = $state(false);
  let sequence = 0;

  async function reload() {
    const id = ++sequence;
    if (!exists) { view = undefined; issue = ''; return; }
    try {
      const next = await loadSoftware(view?.modules);
      if (id !== sequence) return;
      issue = '';
      if (next) view = next;
    } catch (error) {
      if (id === sequence) issue = String(error);
    }
  }

  async function create() {
    busy = true;
    try {
      const path = await createSource(root, 'App.svelte', false);
      const template = '<script lang="ts">\n  let { app } = $props();\n</' + 'script>\n\n<h2>{app.name}</h2>\n<p>{app.settings.description}</p>\n';
      await saveSource(path, '', template);
      await refreshSources();
      open(path);
    } catch (error) { issue = String(error); }
    finally { busy = false; }
  }

  $effect(() => {
    if (!view) return;
    const style = document.createElement('style');
    style.textContent = view.css;
    document.head.append(style);
    return () => style.remove();
  });

  onMount(() => {
    const stop = on(window, 'workspace-changed', () => void reload());
    void reload();
    return () => { sequence++; stop(); };
  });
</script>

<section aria-label="软件页面">
  <header>
    <strong>{app.name}</strong>
    {#if exists}
      <vscode-button secondary {@attach (node: HTMLElement) => on(node, 'click', () => open(entry))}>编辑页面</vscode-button>
    {:else}
      <vscode-button disabled={busy} {@attach (node: HTMLElement) => on(node, 'click', () => void create())}>创建页面</vscode-button>
    {/if}
  </header>
  {#if !exists}<p>创建 App.svelte 后，保存即可在这里查看效果。</p>{/if}
  {#if issue && !busy}<p role="alert">{issue}</p>{/if}
  {#if view}
    {@const Page = view.App}
    {#key Page}
      <svelte:boundary>
        <Page {app} />
        {#snippet failed(error)}<p role="alert">{String(error)}</p>{/snippet}
      </svelte:boundary>
    {/key}
  {/if}
</section>
<style>
  section { box-sizing: border-box; height: 100%; padding: 20px; overflow: auto; }
  header { display: flex; align-items: center; justify-content: space-between; }
  [role='alert'] { color: var(--vscode-errorForeground); overflow-wrap: anywhere; }
</style>
