<script lang="ts">
  import '@vscode-elements/elements/dist/vscode-button/index.js';
  import '@vscode-elements/elements/dist/vscode-single-select/index.js';
  import '@vscode-elements/elements/dist/vscode-option/index.js';
  import { tick } from 'svelte';
  import { listenTree, revealItem, treeIndex } from './shared/workbench/tree';
  import { on } from 'svelte/events';
  import { session, createSource, refreshSources } from '../host/workspace.svelte';
  import FileIcon from './shared/workbench/FileIcon.svelte';
  import { importActions, importResources, downloadFile } from './files';
  import { resourceRoot, softwareId, sourcePath, type Software } from './Remote.svelte';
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

  let { files, writable, active, open, changeResource, apps, appMenu, refresh = refreshSources }: {
    apps?: Software[];
    appMenu?: (event: MouseEvent, app: Software) => void;
    refresh?: () => void;
    changeResource: (path: string, next?: { parent: string; name: string }) => Promise<string | undefined>;
    files: string[];
    writable: string[];
    active: string | undefined;
    open: (path: string, mode: 'preview' | 'keep' | 'edit') => void;
  } = $props();

  const actions = [
    { label: '新建文件', value: 'new-file' }, { label: '新建文件夹', value: 'new-folder' },
    { separator: true }, { label: '刷新', value: 'refresh' }, { label: '全部折叠', value: 'collapse' },
  ];
  function command(id: string, parent?: string) {
    if (id === 'refresh') refresh();
    else if (id === 'collapse') tree.collapseAll();
    else void begin(id === 'new-folder', parent);
  }

  type Item = HTMLElementTagNameMap['vscode-tree-item'];
  let tree = $state<HTMLElementTagNameMap['vscode-tree']>()!;
  let section = $state<HTMLElementTagNameMap['vscode-collapsible']>();
  let menu: HTMLElementTagNameMap['vscode-context-menu'];
  let target: Item | null;
  let pending = $state<{ parent: string; folder: boolean }>();
  let issue = $state('');
  let creating = $state(false);

  function parentOf(item: Item | null) {
    const file = item?.dataset.file ?? active ?? '';
    const parent = item?.dataset.folder ?? file.slice(0, file.lastIndexOf('/') + 1);
    if (apps) {
      if (apps.some(app => parent.startsWith(resourceRoot(app.id)))) return parent;
      const app = apps.find(app => file.startsWith('app:') && app.id === softwareId(file));
      if (app) return resourceRoot(app.id);
      return apps.length === 1 ? resourceRoot(apps[0].id) : '';
    }
    return writable.some(root => parent.startsWith(root)) ? parent : '/resources/';
  }

  export async function begin(folder: boolean, parent = parentOf(tree.querySelector<Item>('[selected]'))) {
    if (creating) return;
    if (!parent) { issue = '请先选择软件或文件夹'; return; }
    if (!writable.some(root => parent.startsWith(root))) return;
    await reveal(parent);
    issue = '';
    pending = { parent, folder };
  }

  let picker = $state<HTMLInputElement>()!;
  let importParent = '';
  let importing = $state('');
  let dropParent = $state('');

  export function pickFiles(parent = parentOf(tree.querySelector<Item>('[selected]')), folder = false) {
    if (creating) return;
    if (!parent) { issue = '请先选择软件或文件夹'; return; }
    if (folder && !('webkitdirectory' in picker)) { issue = '当前浏览器不支持选择文件夹'; return; }
    importParent = parent;
    picker.toggleAttribute('webkitdirectory', folder);
    picker.click();
  }

  export function importMenu(button: HTMLElement) {
    target = tree.querySelector<Item>('[selected]');
    const { left, bottom } = button.getBoundingClientRect();
    menu.data = importActions;
    showMenu(left, bottom);
  }

  function importSelection() {
    const selected = Array.from(picker.files ?? []);
    picker.value = '';
    if (selected.length) void upload(importParent, selected);
  }

  async function upload(parent: string, source: File[] | DataTransfer) {
    if (creating || !parent || !writable.some(root => parent.startsWith(root))) return;
    issue = '';
    creating = true;
    importing = '正在导入…';
    try {
      const result = await importResources(parent, source, path => importing = '正在导入 ' + path);
      issue = result.issue;
      if (result.last) {
        await refreshSources();
        await reveal(result.last);
      }
    } catch (error) {
      issue = String(error);
    } finally {
      importing = '';
      creating = false;
    }
  }

  function drag(event: DragEvent) {
    const data = event.dataTransfer;
    if (!data?.types.includes('Files')) return;
    event.preventDefault();
    const folder = (event.target as Element).closest<Item>('[data-folder]');
    const parent = folder?.dataset.folder ?? (apps?.length === 1 ? resourceRoot(apps[0].id) : '');
    const allowed = !creating && !pending && writable.some(root => parent.startsWith(root));
    data.dropEffect = allowed ? 'copy' : 'none';
    dropParent = allowed && event.type === 'dragover' ? parent : '';
    if (allowed && event.type === 'drop') void upload(parent, data);
  }

  async function create(name: string) {
    if (!pending || creating) return;
    creating = true;
    try {
      const { parent, folder } = pending;
      const path = await createSource(parent, name, folder);
      pending = undefined;
      if (folder) {
        await reveal(path);
      } else {
        open(path, 'edit');
      }
    } catch (reason) {
      issue = typeof reason === 'string' ? reason : '创建失败';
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
    if (id === 'import' || id === 'import-folder') return pickFiles(parentOf(target), id === 'import-folder');
    if (id === 'download' && target?.dataset.file) {
      issue = '';
      try { await downloadFile(target.dataset.file); }
      catch (error) { issue = String(error); }
      return;
    }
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
    event.preventDefault();
    const app = apps?.find(app => app.id === target?.dataset.software);
    if (app && appMenu) return appMenu(event, app);
    const path = target.dataset.folder ?? target.dataset.file ?? '';
    const mutable = writable.some(root => path.startsWith(root) && path !== root)
      && !['/ui/src/App.svelte', '/templates/main.lua'].includes(path)
      && !apps?.some(app => ['backend/', 'frontend/', 'config/', 'backend/main.lua', 'frontend/App.svelte', 'config/policy.lua']
        .some(file => path === resourceRoot(app.id) + file));
    menu.data = mutable ? [...actions, { separator: true },
      { label: '重命名', value: 'rename' }, { label: '移动到…', value: 'move' },
      { label: '删除', value: 'delete' }] : apps || writable.some(root => path.startsWith(root)) ? actions : actions.slice(3);
    if (apps && target.dataset.folder) menu.data = [...menu.data.slice(0, 2),
      ...importActions, ...menu.data.slice(2)];
    if (apps && target.dataset.file) menu.data = [{ label: '下载', value: 'download' }, { separator: true }, ...menu.data];
    showMenu(event.clientX, event.clientY);
  }

  function showMenu(x: number, y: number) {
    menu.show = true;
    menu.updateComplete.then(() => {
      menu.style.left = Math.min(x, innerWidth - menu.offsetWidth) + 'px';
      menu.style.top = Math.min(y, innerHeight - menu.offsetHeight) + 'px';
    });
  }

  const children = $derived(treeIndex(files));

  function remember(item: Item) {
    return () => {
      const path = item.dataset.folder!;
      if (item.open) session.expanded.add(path);
      else session.expanded.delete(path);
    };
  }

  export async function reveal(path: string, focus = true) {
    await tick();
    return revealItem(tree, path, focus, section);
  }

  const activeFile = $derived(active && (apps
    ? apps.some(app => active === sourcePath(app.id) || active.startsWith(resourceRoot(app.id)))
    : files.includes(active)) ? active : undefined);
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
      <vscode-tree-item branch class:drop={dropParent === path} data-folder={path} open={session.expanded.has(path)} {@attach remember}>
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

{#if apps}
  <input hidden type="file" multiple bind:this={picker} onchange={importSelection} />
  {#if importing}<p role="status">{importing}</p>
  {:else if issue && !pending}<p role="alert">{issue}</p>{/if}
  <vscode-tree bind:this={tree} class="software" role="tree" tabindex="-1" aria-label="软件资源" onvsc-tree-select={select} {@attach listen}
    ondragover={drag} ondrop={drag} ondragleave={() => dropParent = ''}>
    {#each apps as app (app.id)}
      {@const root = resourceRoot(app.id)}
      <vscode-tree-item branch class:drop={dropParent === root} data-software={app.id} data-folder={root} open={session.expanded.has(root)} {@attach remember}>
        {app.name}{app.enabled ? '' : '（已停用）'}
        {@render directory(root)}
      </vscode-tree-item>
    {/each}
  </vscode-tree>
{:else}
<header>
  资源管理器
</header>
<vscode-collapsible bind:this={section} heading="服务器" open={session.explorerOpen} always-show-header-actions
  {@attach (node: HTMLElementTagNameMap['vscode-collapsible']) => () => { session.explorerOpen = node.open; }}>
  <vscode-toolbar-button slot="actions" label="新建文件" title="新建文件"
    {@attach (button: HTMLElement) => on(button, 'click', () => command('new-file'))}>
    <FilePlus size={16} />
  </vscode-toolbar-button>
  <vscode-toolbar-button slot="actions" label="新建文件夹" title="新建文件夹"
    {@attach (button: HTMLElement) => on(button, 'click', () => command('new-folder'))}>
    <FolderPlus size={16} />
  </vscode-toolbar-button>
  <vscode-toolbar-button slot="actions" label="刷新" title="刷新"
    {@attach (button: HTMLElement) => on(button, 'click', () => command('refresh'))}>
    <RefreshCw size={16} />
  </vscode-toolbar-button>
  <vscode-toolbar-button slot="actions" label="全部折叠" title="全部折叠"
    {@attach (button: HTMLElement) => on(button, 'click', () => tree.collapseAll())}>
    <CopyMinus size={16} />
  </vscode-toolbar-button>
  <vscode-tree bind:this={tree} aria-label="服务器资源" onvsc-tree-select={select} {@attach listen}>
    {@render directory('/')}
  </vscode-tree>
</vscode-collapsible>
{/if}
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
        <vscode-single-select label="目标目录" bind:this={destination}>
          {#each files.filter(dir => dir.endsWith('/') && !dir.startsWith(change!.path) && writable.some(root => dir.startsWith(root))) as dir}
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
  form [role='alert'] { color: var(--vscode-errorForeground); }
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
    max-height: calc(100vh - 35px - 22px - 22px);
    overflow: auto;
  }

  span[slot] { display: flex; }
  vscode-context-menu { position: fixed; z-index: 10; }
  .software { min-height: calc(100% - 35px); }
  .drop::part(wrapper) { background: var(--vscode-list-dropBackground, var(--vscode-list-hoverBackground)); }
  p { margin: 4px 16px; overflow-wrap: anywhere; }
  p[role='status'] {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--vscode-sideBar-background);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  p[role='alert'] { color: var(--vscode-errorForeground); }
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
