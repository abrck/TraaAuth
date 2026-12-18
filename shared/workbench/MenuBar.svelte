<script lang="ts">
  import { on } from 'svelte/events';
  import '@vscode-elements/elements/dist/vscode-context-menu/index.js';

  let { menus, command }: {
    menus: { key: string; label: string; items: HTMLElementTagNameMap['vscode-context-menu']['data'] }[];
    command: (action: string) => void;
  } = $props();

  let popup = $state<HTMLElementTagNameMap['vscode-context-menu']>()!;
  let bar = $state<HTMLDivElement>()!;
  let previous: HTMLElement | null;
  let openedOnPress = false;
  let opened = $state(-1);

  function hide(restore = true) {
    if (opened < 0) return;
    opened = -1;
    popup.show = false;
    if (restore) previous?.focus({ preventScroll: true });
  }

  async function show(index: number) {
    if (!menus[index]) return;
    if (opened < 0) previous = document.activeElement as HTMLElement | null;
    opened = index;
    const anchor = bar.children[index].getBoundingClientRect();
    popup.show = true;
    await popup.updateComplete;
    popup.style.left = Math.max(0, Math.min(anchor.left, innerWidth - popup.offsetWidth)) + 'px';
  }

  function toggle(index: number) {
    if (opened === index) hide();
    else void show(index);
  }

  function press(event: MouseEvent, index: number) {
    event.preventDefault();
    if (event.button !== 0) return;
    openedOnPress = opened < 0;
    if (openedOnPress) void show(index);
  }

  // 菜单按下即展开；松开时的 click 不应被弹层当成外部点击。
  function menuClicks(node: HTMLElement) {
    return on(node, 'click', event => event.stopPropagation());
  }

  function select(action: string) {
    hide();
    command(action);
  }

  $effect(() => {
    if (opened < 0) return;
    const menu = menus[opened];
    if (!menu) hide(false);
    else popup.data = menu.items;
  });

  function keydown(event: KeyboardEvent) {
    if (document.querySelector('dialog[open]') || !menus.length || event.isComposing || event.defaultPrevented && event.key !== 'Escape') return;
    const key = event.key;
    const index = event.altKey && !event.ctrlKey ? menus.findIndex(menu => menu.key === key.toLowerCase()) : -1;
    if (index >= 0) void show(index);
    else if (key === 'F10' && !event.shiftKey) opened < 0 ? void show(0) : hide();
    else if (opened >= 0 && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      void show((opened + (key === 'ArrowRight' ? 1 : -1) + menus.length) % menus.length);
    } else if (opened >= 0 && (key === 'Escape' || key === 'Tab')) hide();
    else return;
    event.preventDefault();
  }

  function outside(event: PointerEvent) {
    if (opened < 0) return;
    const path = event.composedPath();
    if (!path.includes(bar) && !path.includes(popup)) hide(false);
  }
</script>

<svelte:window onkeydown={keydown} onpointerdown={outside} onblur={() => hide(false)} />

<div bind:this={bar} role="menubar" aria-label="主菜单" class={{ open: opened >= 0 }} {@attach menuClicks}>
  {#each menus as menu, index (menu.key)}
    <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={opened === index}
      aria-keyshortcuts={'Alt+' + menu.key.toUpperCase()} tabindex={index === 0 ? 0 : -1}
      onmousedown={event => press(event, index)}
      onmouseup={event => {
        if (event.button === 0 && !openedOnPress && opened >= 0) toggle(index);
        openedOnPress = false;
      }}
      onclick={event => { if (event.detail === 0) toggle(index); }}
      onpointerenter={event => {
        if (event.pointerType !== 'touch' && opened >= 0 && opened !== index) void show(index);
      }}
    ><span>{menu.label}</span></button>
  {/each}
</div>
<vscode-context-menu bind:this={popup}
  onvsc-context-menu-select={(event: GlobalEventHandlersEventMap['vsc-context-menu-select']) => select(event.detail.value)}>
</vscode-context-menu>

<style>
  [role=menubar] { display: flex; align-items: center; }
  [role=menuitem] {
    height: var(--title-height);
    padding: 0;
    border: none;
    color: inherit;
    background: transparent;
    font: inherit;
    white-space: nowrap;
  }
  [role=menuitem] span { display: block; padding: 4px 8px; border-radius: 5px; }
  [role=menubar]:not(.open) [role=menuitem]:is(:hover, :focus-visible) span,
  [role=menuitem][aria-expanded=true] span {
    color: var(--vscode-menubar-selectionForeground);
    background: var(--vscode-menubar-selectionBackground);
    outline: 1px solid var(--vscode-menubar-selectionBorder, transparent);
  }

  vscode-context-menu {
    position: fixed;
    top: var(--title-height);
    z-index: 20;
    max-height: calc(100vh - var(--title-height));
    overflow-y: auto;
  }
</style>
