import { build } from './host/shared/build';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { transformSource } from './host/shared/compiler.js';

export default defineConfig({
  plugins: [svelte(), {
    name: 'workbench-modules',
    enforce: 'pre',
    async load(id) {
      if (!id.endsWith('?workbench&raw')) return;
      const file = id.split('?')[0];
      this.addWatchFile(file);
      const source = await this.fs.readFile(file, { encoding: 'utf8' });
      const path = '/resources/default/frontend/' + file.slice(file.lastIndexOf('/src/') + 5);
      const { code, css, imports } = transformSource(path, source, true);
      return `export default { ...${JSON.stringify({ source, css, imports })}, run(exports, require) {
        ${code}
      } }`;
    },
  }],
  build,
});
