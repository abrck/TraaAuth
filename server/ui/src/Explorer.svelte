<script lang="ts">
  import ResourceTree from './ResourceTree.svelte';
  import { importActions } from './files';
  import { workspace, refreshSources } from '../host/workspace.svelte';
  import { on } from 'svelte/events';
  import Plus from '@lucide/svelte/icons/plus';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import FilePlus from '@lucide/svelte/icons/file-plus';
  import Upload from '@lucide/svelte/icons/upload';
  import FolderPlus from '@lucide/svelte/icons/folder-plus';
  import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';
  import '@vscode-elements/elements/dist/vscode-context-menu/index.js';
  import '@vscode-elements/elements/dist/vscode-checkbox/index.js';
  import '@vscode-elements/elements/dist/vscode-textarea/index.js';
  import Field from './Field.svelte';
  import { unbindPolicies } from './licenses';
  import Choice from './Choice.svelte';
  import Toggle from './Toggle.svelte';
  import Dialog from './Dialog.svelte';
  import { resourceRoot, sourcePath, request, type Remote, type Settings, type Software } from './Remote.svelte';

  let { remote, active, open, remove, showing = $bindable(false), changeResource }: {
    changeResource: (path: string, next?: { parent: string; name: string }) => Promise<string | undefined>;
    remote: Remote;
    showing?: boolean;
    active?: string;
    open: (path: string, mode?: 'preview' | 'keep' | 'edit') => Promise<void>;
    remove: (app: Software) => Promise<void>;
  } = $props();
  let name = $state<HTMLElementTagNameMap['vscode-textfield']>()!;
  let description = $state<HTMLElementTagNameMap['vscode-textarea']>()!;
  let tree: ResourceTree;
  let menu: HTMLElementTagNameMap['vscode-context-menu'];
  let selected: Software;
  let editing = $state.raw<Software>();
  let verify = $state<boolean | undefined>(true);
  let free = $state(false);
  type Options = Required<Omit<Settings, 'description' | 'verify_device' | 'free_mode'>>;
  let inherited: Options;
  let options = $state<Options>()!;
  let busy = $state(false);
  let issue = $state('');

  export function reveal(path: string) {
    return tree.reveal(path);
  }

  export function begin(folder: boolean) {
    if (!remote.apps.length) return workspace.snapshot.software ? undefined : configure();
    return tree.begin(folder);
  }

  function refresh() {
    void remote.refresh();
    void refreshSources();
  }

  export function configure(app?: Software) {
    void perform(() => loadOptions(app)).then(() => {
      if (!showing && issue) workspace.error = issue;
    });
  }

  async function loadOptions(selectedApp?: Software) {
    const { app, defaults } = await request<{ app?: Software; defaults: Options }>('options', { app: selectedApp });
    inherited = defaults;
    editing = app;
    options = { ...inherited, ...app?.settings };
    verify = app ? app.settings.verify_device : true;
    free = app?.settings.free_mode ?? false;
    issue = '';
    showing = true;
  }

  async function perform(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    issue = '';
    try { await action(); }
    catch (reason) { issue = String(reason); }
    finally { busy = false; }
  }

  async function save() {
    if (!name.value.trim()) {
      issue = '请输入软件名称';
      name.focus();
      return;
    }
    const settings: Settings = { ...options, description: description.value, verify_device: verify, free_mode: free };
    // 只改名称或描述时，继续沿用项目配置，避免写死当前默认值。
    for (const key of ['session_timeout', 'verify_interval'] as const) {
      if (editing?.settings[key] === undefined && settings[key] === inherited[key]) delete settings[key];
    }
    const app = await request<Software>(editing ? 'edit' : 'create', { app: editing, name: name.value, settings });
    remote.update(app);
    showing = false;
    if (editing) await remote.refresh();
    else await open(sourcePath(app.id));
  }

  function context(event: MouseEvent, app: Software) {
    event.preventDefault();
    selected = app;
    menu.data = [
      { label: '新建文件', value: 'new-file' },
      { label: '新建文件夹', value: 'new-folder' },
      ...importActions,
      { separator: true }, { label: '软件设置', value: 'edit' },
      { label: app.enabled ? '停用软件' : '启用软件', value: 'enable' },
      { separator: true }, { label: '删除软件', value: 'delete' },
    ];
    menu.show = true;
    menu.updateComplete.then(() => {
      menu.style.left = Math.max(0, Math.min(event.clientX, innerWidth - menu.offsetWidth)) + 'px';
      menu.style.top = Math.max(0, Math.min(event.clientY, innerHeight - menu.offsetHeight)) + 'px';
    });
  }

  async function choose(action: string) {
    const app = selected;
    if (action === 'new-file' || action === 'new-folder') return tree.begin(action === 'new-folder', resourceRoot(app.id));
    if (action === 'import' || action === 'import-folder') return tree.pickFiles(resourceRoot(app.id), action === 'import-folder');
    if (action === 'edit') return loadOptions(app);
    if (action === 'delete') return remove(app);
    if (action !== 'enable') return;
    remote.update(await request<Software>('enable', { app, enabled: !app.enabled }));
    await remote.refresh();
  }
</script>

<header>
  <span>{workspace.snapshot.software ? '资源管理器' : '软件'}</span>
  {#if !workspace.snapshot.software}
  <vscode-toolbar-button label="新建软件" title="新建软件"
    {@attach (node: HTMLElement) => on(node, 'click', () => configure())}><Plus size={16} /></vscode-toolbar-button>
  {/if}
  {#if remote.apps.length}
    <vscode-toolbar-button label="新建文件" title="新建文件"
      {@attach (node: HTMLElement) => on(node, 'click', () => void begin(false))}><FilePlus size={16} /></vscode-toolbar-button>
    <vscode-toolbar-button label="新建文件夹" title="新建文件夹"
      {@attach (node: HTMLElement) => on(node, 'click', () => void begin(true))}><FolderPlus size={16} /></vscode-toolbar-button>
    <vscode-toolbar-button label="导入文件或文件夹" title="导入文件或文件夹"
      {@attach (node: HTMLElement) => on(node, 'click', () => tree.importMenu(node))}><Upload size={16} /></vscode-toolbar-button>
  {/if}
  <vscode-toolbar-button label="刷新" title="刷新"
    {@attach (node: HTMLElement) => on(node, 'click', refresh)}><RefreshCw size={16} /></vscode-toolbar-button>
</header>
<ResourceTree {changeResource} bind:this={tree} apps={remote.apps} files={workspace.snapshot.entries} writable={workspace.snapshot.writable}
  {active} {refresh} appMenu={context} open={(path, mode) => void perform(() => open(path, mode))} />
<vscode-context-menu bind:this={menu} onvsc-context-menu-select={(e: GlobalEventHandlersEventMap['vsc-context-menu-select']) => void perform(() => choose(e.detail.value))}></vscode-context-menu>
{#if showing}
  <Dialog wide title={editing ? '软件设置' : '新建软件'} confirm={editing ? '保存' : '创建'} {busy} {issue}
    submit={() => void perform(save)} close={() => { showing = false; issue = ''; }}>
    <vscode-form-group variant="vertical">
      <vscode-label for="new-software">软件名称</vscode-label>
      <vscode-textfield id="new-software" maxlength={64} bind:this={name} value={editing?.name ?? ''}
        {@attach (el: HTMLElement) => on(el, 'input', () => { if (issue === '请输入软件名称') issue = ''; })}></vscode-textfield>
    </vscode-form-group>
    <vscode-form-group variant="vertical">
      <vscode-label for="software-description">描述</vscode-label>
      <vscode-textarea id="software-description" rows={3} maxlength={500} bind:this={description} value={editing?.settings.description ?? ''}></vscode-textarea>
    </vscode-form-group>
    <div class="options">
      <vscode-checkbox id="verify-device" checked={!free && verify === true} indeterminate={!free && verify === undefined} disabled={free}
        {@attach (el: HTMLElementTagNameMap['vscode-checkbox']) => on(el, 'change', () => verify = el.checked)}>校验设备</vscode-checkbox>
      <span>
        {#if free}免费模式下不校验卡密和设备。
        {:else if verify === undefined}沿用每张卡密的设备上限。
        {:else if verify}按卡密设置限制绑定数量。
        {:else}不绑定设备，卡密的设备上限不生效。{/if}
      </span>
      <vscode-checkbox id="free-mode" checked={free}
        {@attach (el: HTMLElementTagNameMap['vscode-checkbox']) => on(el, 'change', () => free = el.checked)}>免费模式</vscode-checkbox>
      <span>开启后无需有效卡密即可登录。</span>
    </div>
    <div class="fields">
      <Field label="会话有效期（秒）" min={5} max={86400} required bind:value={options.session_timeout} />
      <Field label="验证间隔（秒）" min={1} max={options.session_timeout - 1} required bind:value={options.verify_interval} />
    </div>
    <div class="stack">
      <Toggle label="自动更新" bind:checked={options.auto_update} />
      {#if options.auto_update}
        <Field label="发布版本" required bind:value={options.version} />
        <Field label="更新地址" required placeholder="https://" bind:value={options.update_url} />
      {/if}
      <Choice label="解绑策略" options={unbindPolicies} bind:value={options.unbind_policy} />
      {#if ['add','subtract'].includes(options.unbind_policy)}<Field label="调整时长（小时）" min={1} required bind:value={options.unbind_hours} />{/if}
    </div>
  </Dialog>
{:else if issue || remote.error}<p role="alert">{issue || remote.error}</p>{/if}

<style>
  header {
    display: flex;
    align-items: center;
    height: 35px;
    padding-inline: 20px 8px;
    color: var(--vscode-sideBarTitle-foreground);
    font-size: 11px;
  }
  header span { margin-right: auto; }
  p { margin: 12px 16px; overflow-wrap: anywhere; }
  [role='alert'] { color: var(--vscode-errorForeground); }
  .options { display: grid; gap: 4px; }
  .options span { color: var(--vscode-descriptionForeground); margin: 0 0 8px 23px; }
  vscode-context-menu { position: fixed; z-index: 10; }
</style>
