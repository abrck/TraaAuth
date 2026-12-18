<script lang="ts">
  import type { Snippet } from 'svelte';
  import { on } from 'svelte/events';
  import X from '@lucide/svelte/icons/x';
  import Circle from '@lucide/svelte/icons/circle';
  import '@vscode-elements/elements/dist/vscode-tab-header/index.js';
  import '@vscode-elements/elements/dist/vscode-tab-panel/index.js';
  import '@vscode-elements/elements/dist/vscode-tabs/index.js';
  import '@vscode-elements/elements/dist/vscode-toolbar-button/index.js';
  import '@vscode-elements/elements/dist/vscode-context-menu/index.js';

  let { tabs, selected, select, close, preview, open, move, reveal, files, describe, icon, children }: {
    files: Record<string, { dirty: boolean }>;
    describe: (path: string) => { name: string; title: string; revealLabel?: string };
    icon: Snippet<[string]>;
    children: Snippet<[string, number, string]>;
    tabs: string[];
    selected: number;
    select: (path: string) => void;
    close: (paths: string[]) => void;
    preview: string;
    open: (path: string) => void;
    move: (path: string, target: number) => void;
    reveal: (path: string) => void;
  } = $props();

  let menu: HTMLElementTagNameMap['vscode-context-menu'];
  let contextPath = '';
  let dragging = '';
  let insertion = $state(-1);

  function showMenu(event: MouseEvent, path: string) {
    event.preventDefault();
    contextPath = path;
    const { revealLabel } = describe(path);
    menu.data = [
      ...(preview === path ? [{ label: '保持打开', value: 'keep' }, { separator: true }] : []),
      { label: '关闭', value: 'close' },
      ...(tabs.length > 1 ? [{ label: '关闭其他', value: 'others' }] : []),
      ...(tabs.at(-1) !== path ? [{ label: '关闭右侧', value: 'right' }] : []),
      { label: '关闭已保存的编辑器', value: 'saved' },
      { label: '全部关闭', value: 'all' },
      ...(revealLabel ? [{ separator: true }, { label: revealLabel, value: 'reveal' }] : []),
    ];
    menu.show = true;
    menu.updateComplete.then(() => {
      menu.style.left = Math.max(0, Math.min(event.clientX, innerWidth - menu.offsetWidth)) + 'px';
      menu.style.top = Math.max(0, Math.min(event.clientY, innerHeight - menu.offsetHeight)) + 'px';
    });
  }

  function action(event: GlobalEventHandlersEventMap['vsc-context-menu-select']) {
    if (!tabs.includes(contextPath)) return;
    switch (event.detail.value) {
      case 'keep': open(contextPath); break;
      case 'close': close([contextPath]); break;
      case 'others': close(tabs.filter(path => path !== contextPath)); break;
      case 'right': close(tabs.slice(tabs.indexOf(contextPath) + 1)); break;
      case 'saved': close(tabs.filter(path => !files[path]?.dirty)); break;
      case 'all': close([...tabs]); break;
      case 'reveal': reveal(contextPath); break;
    }
  }

  function headerEvents(header: HTMLElement, path: string) {
    const stop = [
      on(header, 'dblclick', () => open(path)),
      on(header, 'contextmenu', event => showMenu(event, path)),
      // 关闭后台标签或取消关闭时，保留原来接收键盘输入的控件。
      on(header, 'mousedown', event => {
        if (event.button === 1 || (event.target as Element).closest('vscode-toolbar-button')) event.preventDefault();
      }),
      on(header, 'auxclick', event => {
        if (event.button !== 1) return;
        event.preventDefault();
        close([path]);
      }),
      on(header, 'dragstart', event => {
        dragging = path;
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('application/x-traaauth-tab', '1');
        }
      }),
      on(header, 'dragend', () => { dragging = ''; insertion = -1; }),
    ];
    return () => stop.forEach(dispose => dispose());
  }

  function tabDrop(node: HTMLElement) {
    function position(event: DragEvent) {
      const header = (event.target as Element).closest('vscode-tab-header');
      if (header && header.parentElement !== node) return -1;
      if (!header) {
        // 最后一个标签右边的空白区也可接收投放，编辑区不参与排序。
        const row = node.querySelector('vscode-tab-header')?.getBoundingClientRect();
        return row && event.clientY >= row.top && event.clientY < row.bottom ? tabs.length : -1;
      }
      const rect = header.getBoundingClientRect();
      return header.tabId + Number(event.clientX > rect.left + rect.width / 2);
    }

    const stop = [
      on(node, 'dragover', event => {
        if (!dragging) return;
        insertion = position(event);
        if (insertion < 0) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      }),
      on(node, 'dragleave', event => {
        if (!node.contains(event.relatedTarget as Node | null)) insertion = -1;
      }),
      on(node, 'drop', event => {
        if (!dragging) return;
        const target = position(event);
        if (target < 0) return;
        event.preventDefault();
        const from = tabs.indexOf(dragging);
        if (from >= 0 && target !== from && target !== from + 1) move(dragging, target);
        dragging = '';
        insertion = -1;
      }),
    ];
    return () => stop.forEach(dispose => dispose());
  }

  function scrollToTab(header: HTMLElement) {
    const observer = new ResizeObserver(() => header.scrollIntoView({ inline: 'nearest', block: 'nearest' }));
    observer.observe(header.parentElement!);
    return () => observer.disconnect();
  }

  function scrollTabs(node: HTMLElement) {
    return on(node, 'wheel', event => {
      if (event.ctrlKey || event.deltaX || node.scrollWidth <= node.clientWidth) return;
      if (event.clientY >= node.getBoundingClientRect().top + 35) return;
      node.scrollLeft += event.deltaY;
      event.preventDefault();
    }, { passive: false });
  }
</script>

<vscode-tabs selected-index={selected} {@attach scrollTabs} {@attach tabDrop}
  onvsc-tabs-select={(event: GlobalEventHandlersEventMap['vsc-tabs-select']) => select(tabs[event.detail.selectedIndex])}>
  {#each tabs as path, index (path)}
    {@const { name, title } = describe(path)}
    {@const dirty = files[path]?.dirty}
    <vscode-tab-header slot="header" title={dirty ? title + '（未保存）' : title}
      draggable="true" class={{ preview: preview === path, dirty,
        before: insertion === index, after: insertion === tabs.length && index === tabs.length - 1 }}
      {@attach (node: HTMLElement) => headerEvents(node, path)}
      {@attach selected === index ? scrollToTab : undefined}>
      <span slot="content-before">{@render icon(path)}</span>
      <span class="filename">{name}</span>
      <vscode-toolbar-button slot="content-after" label={'关闭 ' + name} title="关闭"
        {@attach (button: HTMLElement) => on(button, 'keydown', event => event.stopPropagation())}
        {@attach (button: HTMLElement) => on(button, 'click', event => {
          event.stopPropagation();
          close([path]);
        })}>
        {#if dirty}<span class="dot"><Circle size={10} fill="currentColor" aria-label="未保存" /></span>{/if}
        <span class="cross"><X size={16} /></span>
      </vscode-toolbar-button>
    </vscode-tab-header>
    {@render children(path, index, name)}
  {/each}
</vscode-tabs>
<vscode-context-menu bind:this={menu} onvsc-context-menu-select={action}></vscode-context-menu>

<style>
  vscode-tabs {
    container-type: inline-size;
    display: grid;
    height: 100%;
    grid-template: auto minmax(0, 1fr) / minmax(0, 1fr);
    overflow-x: auto;
    scrollbar-width: none;
    background: var(--vscode-editorGroupHeader-tabsBackground);
    --vscode-settings-headerBorder: var(--vscode-editorGroupHeader-tabsBorder);
  }

  vscode-tab-header {
    position: relative;
    height: 35px;
    background: var(--vscode-tab-inactiveBackground);
    border-right: 1px solid var(--vscode-tab-border);
    --vscode-foreground: var(--vscode-tab-inactiveForeground);
    --vscode-panelTitle-activeForeground: var(--vscode-tab-activeForeground);
  }

  vscode-tab-header:global([active]) {
    background: var(--vscode-tab-activeBackground);
    --vscode-foreground: var(--vscode-tab-activeForeground);
  }

  vscode-tab-header:global([active])::before {
    content: '';
    position: absolute;
    inset: 0;
    border-top: 1px solid var(--vscode-tab-activeBorderTop, transparent);
    pointer-events: none;
    z-index: 1;
  }

  .preview { font-style: italic; }
  .filename {
    display: block;
    max-width: calc(100cqi - 72px);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .before { box-shadow: inset 2px 0 var(--vscode-focusBorder); }
  .after { box-shadow: inset -2px 0 var(--vscode-focusBorder); }

  [slot='content-before'] {
    display: flex;
    margin-inline: 2px 6px;
  }

  [slot='content-after'] {
    margin-inline: 5px -4px;
    vertical-align: middle;
  }

  vscode-tab-header:not(:global([active]), .dirty, :hover, :focus-within) [slot='content-after'] {
    opacity: 0;
  }

  .dot, .cross { display: grid; place-items: center; width: 16px; }
  .dirty vscode-toolbar-button:not(:hover, :focus-within) .cross,
  vscode-toolbar-button:is(:hover, :focus-within) .dot { display: none; }

  vscode-context-menu { position: fixed; z-index: 10; }
</style>
