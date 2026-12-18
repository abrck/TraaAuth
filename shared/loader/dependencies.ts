import * as svelte from 'svelte';
import * as client from 'svelte/internal/client';
import * as events from 'svelte/events';
import * as reactivity from 'svelte/reactivity';
import * as elements from '@vscode-elements/elements';
import * as playground from '@vscode-elements/webview-playground/dist/shared.js';
import * as dark from '@vscode-elements/webview-playground/dist/themes/dark-v2.js';
import * as light from '@vscode-elements/webview-playground/dist/themes/light-v2.js';
import * as hcDark from '@vscode-elements/webview-playground/dist/themes/hc-dark.js';
import * as hcLight from '@vscode-elements/webview-playground/dist/themes/hc-light.js';
import * as commands from '@codemirror/commands';
import * as state from '@codemirror/state';
import * as search from '@codemirror/search';
import * as view from '@codemirror/view';
import * as language from '@codemirror/language';
import * as js from '@codemirror/lang-javascript';
import * as css from '@codemirror/lang-css';
import * as lua from '@codemirror/legacy-modes/mode/lua';
import * as svelteLanguage from '@replit/codemirror-lang-svelte';
import * as vscode from '@uiw/codemirror-theme-vscode';
import Files from '@lucide/svelte/icons/files';
import Server from '@lucide/svelte/icons/server';
import Settings from '@lucide/svelte/icons/settings';
import File from '@lucide/svelte/icons/file';
import FileImage from '@lucide/svelte/icons/file-image';
import FileText from '@lucide/svelte/icons/file-text';
import FileCode from '@lucide/svelte/icons/file-code';
import FileBraces from '@lucide/svelte/icons/file-braces';
import FileTerminal from '@lucide/svelte/icons/file-terminal';
import FileType from '@lucide/svelte/icons/file-type';
import ChevronRight from '@lucide/svelte/icons/chevron-right';
import CopyMinus from '@lucide/svelte/icons/copy-minus';
import FilePlus from '@lucide/svelte/icons/file-plus';
import FolderPlus from '@lucide/svelte/icons/folder-plus';
import Plus from '@lucide/svelte/icons/plus';
import Monitor from '@lucide/svelte/icons/monitor';
import ArrowRight from '@lucide/svelte/icons/arrow-right';
import RefreshCw from '@lucide/svelte/icons/refresh-cw';
import Circle from '@lucide/svelte/icons/circle';
import X from '@lucide/svelte/icons/x';
import Minus from '@lucide/svelte/icons/minus';
import Square from '@lucide/svelte/icons/square';
import Copy from '@lucide/svelte/icons/copy';
import Upload from '@lucide/svelte/icons/upload';

// 与宿主共享同一份 Svelte 和编辑器运行时，避免重复注册自定义元素。
export const commonDependencies = {
  svelte, 'svelte/internal/client': client, 'svelte/events': events, 'svelte/reactivity': reactivity,
  'svelte/internal/init-operations': {}, 'svelte/internal/disclose-version': {},
  '@vscode-elements/elements': elements,
  '@vscode-elements/webview-playground/dist/shared.js': playground,
  '@vscode-elements/webview-playground/dist/themes/dark-v2.js': dark,
  '@vscode-elements/webview-playground/dist/themes/light-v2.js': light,
  '@vscode-elements/webview-playground/dist/themes/hc-dark.js': hcDark,
  '@vscode-elements/webview-playground/dist/themes/hc-light.js': hcLight,
  '@codemirror/commands': commands, '@codemirror/state': state, '@codemirror/view': view,
  '@codemirror/search': search, '@codemirror/language': language, '@codemirror/lang-javascript': js,
  '@codemirror/lang-css': css, '@codemirror/legacy-modes/mode/lua': lua,
  '@replit/codemirror-lang-svelte': svelteLanguage, '@uiw/codemirror-theme-vscode': vscode,
  '@lucide/svelte/icons/files': Files, '@lucide/svelte/icons/settings': Settings,
  '@lucide/svelte/icons/server': Server, '@lucide/svelte/icons/plus': Plus,
  '@lucide/svelte/icons/monitor': Monitor,
  '@lucide/svelte/icons/arrow-right': ArrowRight,
  '@lucide/svelte/icons/file': File, '@lucide/svelte/icons/file-image': FileImage,
  '@lucide/svelte/icons/file-text': FileText,
  '@lucide/svelte/icons/file-code': FileCode, '@lucide/svelte/icons/refresh-cw': RefreshCw,
  '@lucide/svelte/icons/file-braces': FileBraces, '@lucide/svelte/icons/file-terminal': FileTerminal,
  '@lucide/svelte/icons/file-type': FileType, '@lucide/svelte/icons/chevron-right': ChevronRight,
  '@lucide/svelte/icons/copy-minus': CopyMinus,
  '@lucide/svelte/icons/file-plus': FilePlus, '@lucide/svelte/icons/folder-plus': FolderPlus,
  '@lucide/svelte/icons/circle': Circle, '@lucide/svelte/icons/x': X,
  '@lucide/svelte/icons/minus': Minus, '@lucide/svelte/icons/square': Square,
  '@lucide/svelte/icons/upload': Upload,
  '@lucide/svelte/icons/copy': Copy,
};
