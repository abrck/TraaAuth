<script lang="ts">
  import { on } from 'svelte/events';
  import '@vscode-elements/elements/dist/vscode-form-group/index.js';
  import '@vscode-elements/elements/dist/vscode-label/index.js';
  import '@vscode-elements/elements/dist/vscode-single-select/index.js';
  import '@vscode-elements/elements/dist/vscode-option/index.js';
  import { themes } from '../shared/theme';

  let { preference, changeTheme }: {
    preference: string;
    changeTheme: (value: string) => void;
  } = $props();

  function listen(selector: HTMLElementTagNameMap['vscode-single-select']) {
    return on(selector, 'change', () => changeTheme(selector.value));
  }
</script>

<vscode-form-group variant="settings-group">
  <vscode-label for="color-theme">颜色主题</vscode-label>
  <vscode-single-select id="color-theme" value={preference} {@attach listen}>
    <vscode-option value="system">跟随系统</vscode-option>
    {#each themes as theme (theme.id)}
      <vscode-option value={theme.id}>{theme.name}</vscode-option>
    {/each}
  </vscode-single-select>
</vscode-form-group>
