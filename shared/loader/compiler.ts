import { compile, compileModule, parseCss } from 'svelte/compiler';
import { transform } from 'sucrase';
import { parse } from 'acorn';

export function transformSource(path: string, source: string, runes?: boolean) {
  let code = source;
  let css = '';
  if (path.endsWith('.css')) {
    parseCss(source);
    css = source;
    code = '';
  } else if (path.endsWith('.svelte')) {
    const result = compile(source, {
      filename: path, generate: 'client', css: 'external',
      runes,
    });
    code = result.js.code;
    css = result.css?.code ?? '';
  } else {
    code = transform(source, { transforms: ['typescript'], disableESTransforms: true }).code;
    if (path.endsWith('.svelte.ts')) code = compileModule(code, { filename: path }).js.code;
  }
  const imports: string[] = [];
  if (code) {
    for (const node of parse(code, { ecmaVersion: 'latest', sourceType: 'module' }).body) {
      if ((node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration' || node.type === 'ExportNamedDeclaration')
        && typeof node.source?.value === 'string') imports.push(node.source.value);
    }
  }
  code = transform(code, { transforms: ['imports'], disableESTransforms: true }).code;
  return { code, css, imports };
}

export function compileError(path: string, error: unknown) {
  const cause = error as { message: string; start?: { line: number; column: number } };
  const at = cause.start ? ':' + cause.start.line + ':' + (cause.start.column + 1) : '';
  return new Error(path + at + ' ' + cause.message.split('\n')[0]);
}
