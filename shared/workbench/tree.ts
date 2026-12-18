import { on } from 'svelte/events';

type Item = HTMLElementTagNameMap['vscode-tree-item'];

export function treeIndex(files: string[]) {
  const index = new Map<string, string[]>();
  // 维护快照可能只包含 /ui/src/，需要补出可展开的 /ui/。
  const seen = new Set<string>();
  for (let path of files) {
    while (path && path !== '/' && !seen.has(path)) {
      seen.add(path);
      const end = path.endsWith('/') ? path.length - 2 : path.length - 1;
      const parent = path.slice(0, path.lastIndexOf('/', end) + 1);
      const group = index.get(parent);
      if (group) group.push(path);
      else index.set(parent, [path]);
      path = parent;
    }
  }
  for (const group of index.values()) group.sort((a, b) => Number(b.endsWith('/')) - Number(a.endsWith('/')));
  return index;
}

export async function revealItem(tree: HTMLElement, path: string, focus: boolean,
    section?: HTMLElementTagNameMap['vscode-collapsible']) {
  const item = tree.querySelector<Item>('[data-' + (path.endsWith('/') ? 'folder' : 'file') + '="' + CSS.escape(path) + '"]');
  if (!item) return;
  if (focus && section) section.open = true;
  for (const other of tree.querySelectorAll<Item>('vscode-tree-item[selected]')) other.selected = false;
  for (let parent = item.parentElement; parent !== tree && parent; parent = parent.parentElement) {
    if (parent.matches('[branch]')) (parent as Item).open = true;
  }
  item.selected = true;
  item.active = true;
  if (item.branch) item.open = true;
  await item.updateComplete;
  if (focus) item.focus({ preventScroll: true });
  item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// 组件的选择事件不携带触发方式，需单独处理键盘确认和鼠标中键。
export function listenTree(node: HTMLElement, open: (path: string, mode: 'keep' | 'edit') => void,
    context: (event: MouseEvent) => void) {
  const enter = on(node, 'keydown', event => {
    const path = (event.target as HTMLElement).dataset.file;
    if (event.key !== 'Enter' || !path) return;
    event.stopPropagation();
    event.preventDefault();
    open(path, 'edit');
  }, { capture: true });
  const double = on(node, 'dblclick', event => {
    const path = (event.target as HTMLElement).closest<HTMLElement>('[data-file]')?.dataset.file;
    if (path) open(path, 'edit');
  });
  // Windows 的中键自动滚动会吞掉文件项的 auxclick。
  const press = on(node, 'mousedown', event => {
    if (event.button !== 1) return;
    const item = (event.target as Element).closest<HTMLElement>('[data-file]');
    if (!item) return;
    event.preventDefault();
    item.focus({ preventScroll: true });
  });
  const middle = on(node, 'auxclick', event => {
    const path = (event.target as HTMLElement).closest<HTMLElement>('[data-file]')?.dataset.file;
    if (event.button !== 1 || !path) return;
    event.preventDefault();
    open(path, 'keep');
  });
  const right = on(node, 'contextmenu', context);
  return () => { enter(); double(); press(); middle(); right(); };
}
