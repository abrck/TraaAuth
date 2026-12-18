<script lang="ts" generics="T extends string | number">
  import { on } from 'svelte/events';
  import '@vscode-elements/elements/dist/vscode-textfield/index.js';
  let { label, value = $bindable(), id, min, max, step = 1, required = false, placeholder = '', disabled = false }: {
    label: string; value: T; id?: string; min?: number; max?: number; step?: number;
    required?: boolean; placeholder?: string; disabled?: boolean;
  } = $props();
  const numeric = $derived(typeof value === 'number');
</script>
<vscode-form-group variant="vertical">
  <vscode-label for={id}>{label}</vscode-label>
  <vscode-textfield {id} aria-label={label} {placeholder} {required} {disabled} type={numeric ? 'number' : 'text'}
    {min} {max} {step} value={Number.isNaN(value) ? '' : String(value)}
    {@attach (el: HTMLElementTagNameMap['vscode-textfield']) => on(el,'input',() => {
      value = (numeric ? (el.value === '' ? NaN : Number(el.value)) : el.value) as T;
    })}></vscode-textfield>
</vscode-form-group>
<style>vscode-form-group { min-width:0; margin:0 } vscode-textfield { width:100% }</style>
