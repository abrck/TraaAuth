import type { BuildOptions } from 'vite';

export const build: BuildOptions = {
  rolldownOptions: {
    output: {
      codeSplitting: {
        groups: [
          { name: 'compiler', test: /svelte\/src\/compiler\//, includeDependenciesRecursively: false },
          { name: 'parsers', test: /\/(acorn|@sveltejs\/acorn-typescript|aria-query|axobject-query|esrap)\// },
          { name: 'typescript', test: /\/sucrase\// },
          { name: 'elements', test: /@vscode-elements\// },
          { name: 'editor', test: /@codemirror\/(state|view|language|commands|autocomplete|search)\// },
          { name: 'languages', test: /@codemirror\/lang-|@replit\/codemirror|@lezer\// },
        ],
      },
    },
  },
};
