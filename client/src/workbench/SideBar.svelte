<script lang="ts">
  import '@vscode-elements/elements/dist/vscode-button/index.js';
  import '@vscode-elements/elements/dist/vscode-single-select/index.js';
  import '@vscode-elements/elements/dist/vscode-option/index.js';
  import { tick } from 'svelte';
  import { listenTree, revealItem, treeIndex } from '../shared/workbench/tree';
  import { on } from 'svelte/events';
  import { session } from '../../host/session.svelte';
  import { createSource, importFile } from '../../host/sources';
  import Upload from '@lucide/svelte/icons/upload';
  import type { ServerTab } from './ServerTab.svelte';
  import type { MenuItems } from './commands';
  import FileIcon from '../shared/workbench/FileIcon.svelte';
  import FilePlus from '@lucide/svelte/icons/file-plus';
  import FolderPlus from '@lucide/svelte/icons/folder-plus';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import CopyMinus from '@lucide/svelte/icons/copy-minus';
  import '@vscode-elements/elements/dist/vscode-collapsible/index.js';
  import '@vscode-elements/elements/dist/vscode-context-menu/index.js';
  import '@vscode-elements/elements/dist/vscode-textfield/index.js';
  import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';
  import '@vscode-elements/elements/dist/vscode-tree/index.js';
  import '@vscode-elements/elements/dist/vscode-tree-item/index.js';

  let { files, writable, active, open, changeResource, refresh, command, actions, maintenance }: {
    maintenance?: { panel: ServerTab; create: typeof createSource; protected: string[] };
    actions: MenuItems;
    command: (id: string, parent?: string) => void;
    changeResource: (path: string, next?: { parent: string; name: string }) => Promise<string | undefined>;
    files: string[];
    writable: string[];
    active: string | undefined;
    open: (path: string, mode: 'preview' | 'keep' | 'edit') => void;
    refresh: () => Promise<void>;
  } = $props();

  type Item = HTMLElementTagNameMap['vscode-tree-item'];
  let tree: HTMLElementTagNameMap['vscode-tree'];
  let section: HTMLElementTagNameMap['vscode-collapsible'];
  let menu: HTMLElementTagNameMap['vscode-context-menu'];
  let target: Item | null;
  let pending = $state<{ parent: string; folder: boolean }>();
  let issue = $state('');
  let creating = $state(false);

  function parentOf(item: Item | null) {
    const file = item?.dataset.file ?? active ?? '';
    const parent = item?.dataset.folder ?? file.slice(0, file.lastIndexOf('/') + 1);
    return writable.some(root => parent.startsWith(root)) ? parent : maintenance ? writable[0] : '/resources/';
  }

  export async function begin(folder: boolean, parent = parentOf(tree.querySelector<Item>('[selected]'))) {
    if (creating) return;
    if (!writable.some(root => parent.startsWith(root))) return;
    await reveal(parent);
    issue = '';
    pending = { parent, folder };
  }

  let picker = $state<HTMLInputElement>()!;
  let importParent = '';

  function pickFiles(parent = parentOf(tree.querySelector<Item>('[selected]'))) {
    if (!parent || creating) return;
    importParent = parent;
    picker.click();
  }

  async function importSelection() {
    const selected = Array.from(picker.files ?? []);
    picker.value = '';
    if (!selected.length) return;
    issue = '';
    creating = true;
    const failures: string[] = [];
    let last: string | undefined;
    for (const file of selected) {
      try { last = await importFile(importParent, file, files.includes(importParent + file.name)) ?? last; }
      catch (error) { failures.push(file.name + ' · ' + String(error)); }
    }
    creating = false;
    issue = failures.join('，');
    if (last) {
      await refresh();
      await reveal(last);
    }
  }

  async function create(name: string) {
    if (!pending || creating) return;
    creating = true;
    try {
      const { parent, folder } = pending;
      const path = await (maintenance?.create ?? createSource)(parent, name, folder);
      pending = undefined;
      if (folder) {
        await refresh();
        await reveal(path);
      } else {
        open(path, 'edit');
      }
    } catch (reason) {
      issue = reason instanceof Error ? reason.message : String(reason);
    } finally {
      creating = false;
    }
  }

  function editName(field: HTMLElementTagNameMap['vscode-textfield']) {
    field.updateComplete.then(() => {
      field.wrappedElement.focus();
      field.scrollIntoView({ block: 'nearest' });
    });
    const stop = [
      on(field, 'click', event => event.stopPropagation()),
      on(field, 'keydown', event => {
        event.stopPropagation();
        if (event.isComposing || creating) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          void create(field.value);
        } else if (event.key === 'Escape' && pending) {
          void reveal(pending.parent);
          pending = undefined;
        }
      }),
      on(field, 'input', () => issue = ''),
      on(field, 'focusout', () => { if (!creating) pending = undefined; }),
    ];
    return () => stop.forEach(dispose => dispose());
  }

  let change = $state<{ path: string; mode: string; name: string; parent: string }>();
  let dialog = $state<HTMLDialogElement>()!;
  let field = $state<HTMLElementTagNameMap['vscode-textfield']>()!;
  let destination = $state<HTMLElementTagNameMap['vscode-single-select']>()!;

  async function choose(id: string) {
    if (id === 'import') return pickFiles(parentOf(target));
    if (!['rename', 'move', 'delete'].includes(id)) return command(id, parentOf(target));
    const path = target?.dataset.folder ?? target?.dataset.file;
    if (!path || creating) return;
    const plain = path.replace(/\/$/, '');
    const parent = plain.slice(0, plain.lastIndexOf('/') + 1);
    issue = '';
    change = { path, mode: id, name: plain.slice(parent.length), parent };
    await tick();
    dialog.showModal();
    if (id === 'rename') { await field.updateComplete; field.wrappedElement.select(); }
  }

  async function applyChange() {
    if (!change || creating) return;
    const { path, mode, name, parent } = change;
    creating = true;
    try {
      const result = await changeResource(path, mode === 'delete' ? undefined : {
        parent: mode === 'move' ? destination.value : parent,
        name: mode === 'rename' ? field.value : name,
      });
      dialog.close();
      if (result) await reveal(result);
    } catch (error) {
      issue = String(error);
    } finally { creating = false; }
  }

  function context(event: MouseEvent) {
    target = (event.target as HTMLElement).closest<Item>('vscode-tree-item');
    if (!target || (event.target as HTMLElement).closest('vscode-textfield')) return;
    const path = target.dataset.folder ?? target.dataset.file ?? '';
    if (!writable.some(root => path.startsWith(root))) return;
    event.preventDefault();
    const mutable = writable.some(root => path.startsWith(root) && path !== root)
      && !(maintenance?.protected ?? ['/src/App.svelte', '/lua/main.lua']).includes(path);
    menu.data = mutable ? [...actions, { separator: true },
      { label: '重命名', value: 'rename' }, { label: '移动到…', value: 'move' },
      { label: '删除', value: 'delete' }] : actions;
    if (!maintenance && target.dataset.folder) menu.data = [...menu.data.slice(0, 2),
      { label: '导入文件…', value: 'import' }, ...menu.data.slice(2)];
    menu.show = true;
    menu.updateComplete.then(() => {
      menu.style.left = Math.min(event.clientX, innerWidth - menu.offsetWidth) + 'px';
      menu.style.top = Math.min(event.clientY, innerHeight - menu.offsetHeight) + 'px';
    });
  }

  const children = $derived(treeIndex(files));

  export function expand() { section.open = true; }
  function remember(item: Item) {
    return () => {
      const path = item.dataset.folder!;
      const open = maintenance?.panel.expanded ?? session.expanded;
      if (item.open) open.add(path);
      else open.delete(path);
    };
  }

  export async function reveal(path: string, focus = true) {
    await tick();
    return revealItem(tree, path, focus, section);
  }

  const activeFile = $derived(active && files.includes(active) ? active : undefined);
  $effect(() => {
    if (activeFile) void reveal(activeFile, false);
  });

  function listen(node: HTMLElement) {
    return listenTree(node, (path, mode) => open(path, mode), context);
  }

  function select(event: CustomEvent<HTMLElement[]>) {
    const path = event.detail[0]?.dataset.file;
    if (path) open(path, 'preview');
  }
</script>

{#snippet directory(folder: string)}
  {#if pending?.parent === folder}
    <vscode-tree-item class="creation">
      <span slot="icon-leaf">
        {#if pending.folder}<FolderPlus size={16} />{:else}<FilePlus size={16} />{/if}
      </span>
      <div class="name">
        <vscode-textfield label={pending.folder ? '文件夹名称' : '文件名'} invalid={!!issue}
          readonly={creating} {@attach editName}></vscode-textfield>
        {#if issue}<div role="alert">{issue}</div>{/if}
      </div>
    </vscode-tree-item>
  {/if}
  {#each children.get(folder) ?? [] as path (path)}
    {#if path.endsWith('/')}
      <vscode-tree-item branch data-folder={path} open={(maintenance?.panel.expanded ?? session.expanded).has(path)} {@attach remember}>
        {path.slice(folder.length, -1)}
        {@render directory(path)}
      </vscode-tree-item>
    {:else}
      <vscode-tree-item data-file={path} title={path.slice(1)}>
        <span slot="icon-leaf"><FileIcon {path} /></span>
        <span>{path.slice(folder.length)}</span>
      </vscode-tree-item>
    {/if}
  {/each}
{/snippet}

{#if !maintenance}
  <input hidden type="file" multiple bind:this={picker} onchange={() => void importSelection()} />
  <header>资源管理器</header>
{/if}
<vscode-collapsible bind:this={section} heading={maintenance ? '资源' : 'TraaAuth'} open={maintenance?.panel.treeOpen ?? session.explorerOpen} always-show-header-actions
  {@attach (node: HTMLElementTagNameMap['vscode-collapsible']) => () => {
    if (maintenance) maintenance.panel.treeOpen = node.open;
    else session.explorerOpen = node.open;
  }}>
  <vscode-toolbar-button slot="actions" label="新建文件" title="新建文件"
    {@attach (button: HTMLElement) => on(button, 'click', () => command('new-file'))}>
    <FilePlus size={16} />
  </vscode-toolbar-button>
  <vscode-toolbar-button slot="actions" label="新建文件夹" title="新建文件夹"
    {@attach (button: HTMLElement) => on(button, 'click', () => command('new-folder'))}>
    <FolderPlus size={16} />
  </vscode-toolbar-button>
  {#if !maintenance}
    <vscode-toolbar-button slot="actions" label="导入文件" title="导入文件"
      {@attach (button: HTMLElement) => on(button, 'click', () => pickFiles())}>
      <Upload size={16} />
    </vscode-toolbar-button>
  {/if}
  <vscode-toolbar-button slot="actions" label="刷新" title="刷新"
    {@attach (button: HTMLElement) => on(button, 'click', () => command('refresh'))}>
    <RefreshCw size={16} />
  </vscode-toolbar-button>
  <vscode-toolbar-button slot="actions" label="全部折叠" title="全部折叠"
    {@attach (button: HTMLElement) => on(button, 'click', () => tree.collapseAll())}>
    <CopyMinus size={16} />
  </vscode-toolbar-button>
  <vscode-tree bind:this={tree} aria-label={maintenance ? '服务器资源' : '客户端资源'} onvsc-tree-select={select} {@attach listen}>
    {@render directory('/')}
  </vscode-tree>
  {#if issue && !pending && !change}<p role="alert">{issue}</p>{/if}
</vscode-collapsible>
<vscode-context-menu bind:this={menu}
  onvsc-context-menu-select={(event: GlobalEventHandlersEventMap['vsc-context-menu-select']) =>
    void choose(event.detail.value)}></vscode-context-menu>

{#if change}
  {@const title = change.mode === 'rename' ? '重命名' : change.mode === 'move' ? '移动到' : '删除'}
  <dialog bind:this={dialog} aria-label={title} onclose={() => { change = undefined; issue = ''; }} oncancel={event => { if (creating) event.preventDefault(); }}>
    <form onsubmit={event => { event.preventDefault(); void applyChange(); }}>
      <strong>{title} · {change.name}</strong>
      {#if change.mode === 'rename'}
        <vscode-textfield label="新名称" value={change.name} required bind:this={field}></vscode-textfield>
      {:else if change.mode === 'move'}
        {@const roots = maintenance ? writable.filter(root => change!.path.startsWith(root)) : writable}
        <vscode-single-select label="目标目录" bind:this={destination}>
          {#each files.filter(dir => dir.endsWith('/') && !dir.startsWith(change!.path) && roots.some(root => dir.startsWith(root))) as dir}
            <vscode-option value={dir} selected={dir === change.parent}>{dir}</vscode-option>
          {/each}
        </vscode-single-select>
      {:else}
        <span>确定要删除{change.path.endsWith('/') ? '此文件夹及其全部内容' : '此文件'}？此操作无法撤销。</span>
      {/if}
      {#if issue}<span role="alert">{issue}</span>{/if}
      <div class="buttons">
        <vscode-button secondary type="button" disabled={creating} {@attach (el: HTMLElement) => on(el, 'click', () => dialog.close())}>取消</vscode-button>
        <vscode-button type="submit" disabled={creating}>{title}</vscode-button>
      </div>
    </form>
  </dialog>
{/if}

<style>
  dialog { background: var(--vscode-editorWidget-background); color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border); }
  form { display: grid; gap: 12px; width: min(390px, 74vw); overflow-wrap: anywhere; }
  form > * { min-width: 0; }
  p[role='alert'] { margin: 8px 16px; overflow-wrap: anywhere; }
  p[role='alert'], form [role='alert'] { color: var(--vscode-errorForeground); }
  form vscode-textfield, form vscode-single-select { width: 100%; }
  .buttons { display: flex; justify-content: end; gap: 8px; }
  header {
    display: flex;
    align-items: center;
    height: 35px;
    padding-inline: 20px;
    color: var(--vscode-sideBarTitle-foreground);
    font-size: 11px;
  }

  vscode-collapsible::part(body) {
    max-height: calc(100vh - var(--title-height) - 35px - 22px - 22px);
    overflow: auto;
  }

  span[slot] { display: flex; }
  vscode-context-menu { position: fixed; z-index: 10; }
  .creation::part(label), .name, vscode-textfield { width: 100%; }
  .name [role='alert'] {
    padding: 2px 4px;
    white-space: normal;
    overflow-wrap: anywhere;
    background: var(--vscode-inputValidation-errorBackground);
    color: var(--vscode-inputValidation-errorForeground, var(--vscode-foreground));
    border: 1px solid var(--vscode-inputValidation-errorBorder);
  }
</style>
