import { cpSync } from 'node:fs';

// 宿主依赖只进 host。可编辑模块随 src 分发，软件创建后使用自己的副本。
const shared = new URL('../', import.meta.url);
for (const name of ['editor', 'workbench', 'theme.ts']) {
  cpSync(new URL(name, shared), 'src/shared/' + name, { recursive: true });
}
cpSync(new URL('loader', shared), 'host/shared', {
  recursive: true, filter: path => !path.endsWith('.mjs'),
});
