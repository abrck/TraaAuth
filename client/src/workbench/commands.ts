export type MenuItems = HTMLElementTagNameMap['vscode-context-menu']['data'];
export type Menu = { label: string; key: string; items: MenuItems };
export type WorkbenchView = {
  menus: Menu[];
  explorer: MenuItems;
  bindings: Record<string, string>;
  status: string;
  indicators: string[];
};

export type Action =
  | { kind: 'create'; folder: boolean }
  | { kind: 'save' | 'close' | 'settings' | 'refresh' | 'go-to-line' | 'remote' }
  | { kind: 'select'; index: number }
  | { kind: 'sidebar'; visible: boolean }
  | { kind: 'reveal'; path: string }
  | { kind: 'edit'; operation: 'cut' | 'copy' | 'paste' | 'selectAll' }
  | { kind: 'message'; text: string };

export function keyName(event: KeyboardEvent) {
  const key = event.code === 'Comma' ? ',' : event.code.replace(/^(Key|Digit)/, '');
  return ((event.ctrlKey || event.metaKey) ? 'Ctrl+' : '') + (event.altKey ? 'Alt+' : '') + (event.shiftKey ? 'Shift+' : '') + key;
}
