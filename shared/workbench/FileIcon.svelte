<script lang="ts">
  import File from '@lucide/svelte/icons/file';
  import FileImage from '@lucide/svelte/icons/file-image';
  import FileText from '@lucide/svelte/icons/file-text';
  import FileCode from '@lucide/svelte/icons/file-code';
  import FileBraces from '@lucide/svelte/icons/file-braces';
  import FileTerminal from '@lucide/svelte/icons/file-terminal';
  import FileType from '@lucide/svelte/icons/file-type';
  import Settings from '@lucide/svelte/icons/settings';

  let { path }: { path: string } = $props();
</script>

{#if path === '设置'}
  <Settings size={16} />
{:else if path.endsWith('.ts')}
  <FileType size={16} color="var(--vscode-symbolIcon-variableForeground)" />
{:else if path.endsWith('.lua')}
  <FileTerminal size={16} color="var(--vscode-symbolIcon-functionForeground)" />
{:else if /\.(css|json|toml|ya?ml)$/i.test(path)}
  <FileBraces size={16} color="var(--vscode-symbolIcon-fieldForeground)" />
{:else if /\.(png|jpe?g|webp|gif|svg|ico)$/i.test(path)}
  <FileImage size={16} />
{:else if /\.(md|txt|csv|log)$/i.test(path)}
  <FileText size={16} />
{:else if /\.(svelte|rs|js|html|sh)$/i.test(path)}
  <FileCode size={16} color="var(--vscode-symbolIcon-classForeground)" />
{:else}
  <File size={16} />
{/if}
