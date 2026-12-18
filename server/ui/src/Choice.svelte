<script lang="ts">
  import { on } from 'svelte/events';
  import '@vscode-elements/elements/dist/vscode-single-select/index.js';
  import '@vscode-elements/elements/dist/vscode-option/index.js';
  let { label, value = $bindable(), options, compact = false, id, disabled = false }: {
    label: string; value: string; options: Record<string,string>; compact?: boolean; id?: string; disabled?: boolean;
  } = $props();
</script>
<vscode-form-group variant="vertical">
  {#if !compact}<vscode-label for={id}>{label}</vscode-label>{/if}
  <vscode-single-select {id} aria-label={label} title={label} {disabled} {value}
    {@attach (el: HTMLElementTagNameMap['vscode-single-select']) => on(el, 'change', () => value = el.value)}>
    {#each Object.entries(options) as [key, text] (key)}
      <vscode-option value={key} selected={key === value}>{text}</vscode-option>
    {/each}
  </vscode-single-select>
</vscode-form-group>
<style>vscode-form-group { min-width:0; margin:0 } vscode-single-select { width:100%; min-width:96px }</style>
