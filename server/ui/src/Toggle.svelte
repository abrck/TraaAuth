<script lang="ts">
  import { on } from 'svelte/events';
  import '@vscode-elements/elements/dist/vscode-checkbox/index.js';
  let { label, checked = $bindable(), disabled=false }: {label:string; checked:boolean; disabled?:boolean} = $props();
</script>
<vscode-checkbox {checked} {disabled} {@attach (el: HTMLElementTagNameMap['vscode-checkbox']) => on(el, 'change', () => checked = el.checked)}>{label}</vscode-checkbox>
