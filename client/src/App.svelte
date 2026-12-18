<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity';
  import Settings from './pages/Settings.svelte';
  import { applyTheme, themes } from './shared/theme';
  import Workbench from './workbench/Workbench.svelte';

  const storageKey = 'traaauth.colorTheme';
  const saved = localStorage.getItem(storageKey);
  const systemDark = new MediaQuery('(prefers-color-scheme: dark)');
  let preference = $state(themes.find(theme => theme.id === saved)?.id ?? 'system');

  const theme = $derived(themes.find(theme => theme.id === preference)
    ?? themes[systemDark.current ? 0 : 1]);

  $effect(() => applyTheme(theme));

  function changeTheme(value: string) {
    preference = value;
    localStorage.setItem(storageKey, value);
  }
</script>

<Workbench dark={theme.id === 'dark-v2' || theme.id === 'hc-dark'}>
  {#snippet settings()}
    <Settings {preference} {changeTheme} />
  {/snippet}
</Workbench>
