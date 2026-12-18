<script lang="ts">
  import { on } from 'svelte/events';
  import type { Snippet } from 'svelte';
  import '@vscode-elements/elements/dist/vscode-button/index.js';
  let { click, children, primary = false, disabled = false, title }: {
    click: () => unknown; children: Snippet; primary?: boolean; disabled?: boolean; title?: string;
  } = $props();
</script>
<vscode-button type="button" {disabled} {title} secondary={!primary}
  {@attach (el: HTMLElement) => on(el,'click',() => { if (!disabled) void click(); })}>{@render children()}</vscode-button>
