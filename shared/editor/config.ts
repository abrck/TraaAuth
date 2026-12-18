import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { gotoLine, openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, StreamLanguage } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import { css } from '@codemirror/lang-css';
import { svelte } from '@replit/codemirror-lang-svelte';
import { lua } from '@codemirror/legacy-modes/mode/lua';
import { vscodeDarkInit, vscodeLightInit } from '@uiw/codemirror-theme-vscode';

const settings = {
  background: 'var(--vscode-editor-background)',
  foreground: 'var(--vscode-editor-foreground)',
  caret: 'var(--vscode-editorCursor-foreground)',
  selection: 'var(--vscode-editor-selectionBackground)',
  gutterBackground: 'var(--vscode-editorGutter-background)',
  gutterForeground: 'var(--vscode-editorLineNumber-foreground)',
  gutterBorder: 'var(--vscode-editorGutter-background)',
  fontFamily: 'var(--vscode-editor-font-family)',
  fontSize: 'var(--vscode-editor-font-size)',
};
export const dark = vscodeDarkInit({ settings });
export const light = vscodeLightInit({ settings });
const languages = new Map<string, [string, Extension]>([
  ['svelte', ['Svelte', svelte()]],
  ['ts', ['TypeScript', javascript({ typescript: true })]],
  ['css', ['CSS', css()]],
  ['lua', ['Lua', StreamLanguage.define(lua)]],
]);

function language(path: string) {
  return languages.get(path.slice(path.lastIndexOf('.') + 1));
}

export function languageName(path: string) {
  return language(path)?.[0] ?? '纯文本';
}

export function editorExtensions(path: string, readOnly: boolean, syntax?: Extension) {
  return [
    EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
    EditorView.contentAttributes.of({ 'aria-label': path, 'aria-readonly': String(readOnly) }),
    readOnly ? EditorView.contentAttributes.of({ tabindex: '0' }) : [],
    syntax ?? language(path)?.[1] ?? [],
    lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), history(), bracketMatching(),
    search({ top: true }),
    EditorState.phrases.of({
      Find: '查找', Replace: '替换', next: '下一个', previous: '上一个', all: '全选',
      'match case': '区分大小写', regexp: '正则表达式', 'by word': '全字匹配',
      replace: '替换', 'replace all': '全部替换', close: '关闭', 'Go to line': '转到行', go: '转到',
    }),
    keymap.of([
      { key: 'Mod-g', run: gotoLine }, { key: 'Mod-h', run: openSearchPanel },
      ...searchKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab,
    ]),
  ];
}
