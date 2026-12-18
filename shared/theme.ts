import { getDefaultStylesCSS } from '@vscode-elements/webview-playground/dist/shared.js';
import { theme as dark } from '@vscode-elements/webview-playground/dist/themes/dark-v2.js';
import { theme as light } from '@vscode-elements/webview-playground/dist/themes/light-v2.js';
import { theme as hcDark } from '@vscode-elements/webview-playground/dist/themes/hc-dark.js';
import { theme as hcLight } from '@vscode-elements/webview-playground/dist/themes/hc-light.js';

export const themes = [
  { id: 'dark-v2', name: 'Dark Modern', kind: 'vscode-dark', tokens: dark },
  { id: 'light-v2', name: 'Light Modern', kind: 'vscode-light', tokens: light },
  { id: 'hc-dark', name: 'Dark High Contrast', kind: 'vscode-high-contrast', tokens: hcDark },
  { id: 'hc-light', name: 'Light High Contrast', kind: 'vscode-high-contrast-light', tokens: hcLight },
];

export function applyTheme(theme: (typeof themes)[number]) {
  const { body, documentElement } = document;
  const classes = theme.id === 'hc-light' ? ['vscode-high-contrast', theme.kind] : [theme.kind];
  body.classList.add(...classes);
  body.dataset.vscodeThemeKind = theme.kind;
  body.dataset.vscodeThemeName = theme.name;

  // 独立 WebView2 没有 VS Code 宿主，补齐 Playground 的 Windows 字体和编辑区背景映射。
  const styles = document.createElement('style');
  styles.textContent = getDefaultStylesCSS();
  document.head.append(styles);
  const root = documentElement.style;
  root.setProperty('--vscode-font-family', '"Segoe WPC", "Segoe UI", sans-serif');
  root.setProperty('--vscode-editor-font-family', 'Consolas, "Courier New", monospace');
  root.setProperty('--playground-body-background', 'var(--vscode-editor-background)');
  for (const [key, value] of theme.tokens) root.setProperty(key, value);

  return () => {
    styles.remove();
    body.classList.remove(...classes);
    delete body.dataset.vscodeThemeKind;
    delete body.dataset.vscodeThemeName;
    root.removeProperty('--vscode-font-family');
    root.removeProperty('--vscode-editor-font-family');
    root.removeProperty('--playground-body-background');
    for (const [key] of theme.tokens) root.removeProperty(key);
  };
}
