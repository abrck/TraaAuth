<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { on } from 'svelte/events';
  import '@vscode-elements/elements/dist/vscode-button/index.js';
  import '@vscode-elements/elements/dist/vscode-form-group/index.js';
  import '@vscode-elements/elements/dist/vscode-label/index.js';
  import '@vscode-elements/elements/dist/vscode-textfield/index.js';

  let { title, confirm, busy, issue, submit, close, escape = close, wide = false, blocked = false, beforeConfirm, children }: {
    title: string; confirm: string; busy: boolean; issue: string;
    submit: () => void; close?: () => void; escape?: () => void; wide?: boolean; blocked?: boolean; beforeConfirm?: Snippet; children: Snippet;
  } = $props();
  let dialog: HTMLDialogElement;
  let cancel = $state<HTMLElementTagNameMap['vscode-button']>();
  onMount(() => {
    const previous = document.activeElement;
    dialog.showModal();
    const input = dialog.querySelector<HTMLElement>('vscode-textfield');
    if (input) input.focus();
    else if (cancel) void cancel.updateComplete.then(() => cancel?.focus());
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  });
</script>

<dialog class:wide bind:this={dialog} aria-label={title} oncancel={event => { event.preventDefault(); if (!busy) escape?.(); }}>
  <form autocomplete="off" onsubmit={event => { event.preventDefault(); if (!busy && !blocked) submit(); }}>
    <h3>{title}</h3>
    <div class="body">{@render children()}</div>
    {#if issue}<p role="alert">{issue}</p>{/if}
    <div class="actions">
      {@render beforeConfirm?.()}
      {#if close}
        <vscode-button bind:this={cancel} type="button" secondary disabled={busy} {@attach (el: HTMLElement) => on(el, 'click', () => close?.())}>取消</vscode-button>
      {/if}
      <vscode-button type="submit" disabled={busy || blocked}>{confirm}</vscode-button>
    </div>
  </form>
</dialog>

<style>
  dialog {
    width: min(390px, 80vw);
    background: var(--vscode-editorWidget-background);
    color: var(--vscode-foreground);
    border: 1px solid var(--vscode-widget-border);
  }
  dialog.wide { width: min(540px, 86vw); }
  form { display: flex; flex-direction: column; max-height: 82vh; }
  .body { min-height: 0; overflow: auto; padding: 3px 8px 4px 2px; }
  .body :global(.fields) { display:grid; gap:12px; grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr)); margin-block:10px; }
  .body :global(.stack) { display:grid; gap:12px; min-width:0; }
  .body :global(.hint) { color: var(--vscode-descriptionForeground); margin: 0; }
  h3 { margin-top: 0; overflow-wrap: anywhere; }
  dialog :global(vscode-textfield), dialog :global(vscode-textarea) { width: 100%; }
  .actions { display: flex; gap: 9px; justify-content: flex-end; margin-top: 14px; }
  [role='alert'] { color: var(--vscode-errorForeground); }
</style>
