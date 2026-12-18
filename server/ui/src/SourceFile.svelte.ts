import { untrack } from 'svelte';
import { Compartment, EditorState, StateEffect, Text, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { gotoLine } from '@codemirror/search';
import { dark, editorExtensions, languageName, light } from './shared/editor/config';
import { isolateHistory } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';

const json = javascript();

function editorSnapshot(view: EditorView, scroll?: ReturnType<EditorView['scrollSnapshot']>) {
  return {
    state: view.state, focused: view.hasFocus,
    scroll: view.scrollDOM.clientHeight ? view.scrollSnapshot() : scroll,
  };
}

export class SourceFile {
  private saved = $state.raw<Text>(Text.empty);
  private draft = $state.raw<Text>(Text.empty);
  line = $state(1);
  column = $state(1);
  saving = $state(false);
  revision: number;
  stamp?: string;
  base = $state('');
  incoming = $state.raw<SourceFile>();
  comparing = $state(false);
  conflict = $state('');
  error = $state('');
  // 文件和撤销栈会随标签交给下一个工作台，直接读取当前文档。
  get dirty() { return !!this.conflict || !this.draft.eq(this.saved); }

  private resume?: ReturnType<typeof editorSnapshot>;
  private view?: EditorView;

  get language() {
    return this.path === 'app:data' ? 'JSON' : languageName(this.path);
  }

  get lineEnding() {
    return this.base.includes('\r\n') ? 'CRLF' : this.base.includes('\r') ? 'CR' : 'LF';
  }

  // 热更新前已打开的文件仍使用旧原型，直接操作它挂载的视图。
  static revealLine(file: SourceFile, line: number) {
    const view = file.view;
    if (!view || !Number.isInteger(line) || line < 1 || line > view.state.doc.lines) return false;
    const anchor = view.state.doc.line(line).from;
    view.dispatch({
      selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
      annotations: Transaction.addToHistory.of(false),
    });
    return true;
  }

  goToLine() {
    if (this.view) gotoLine(this.view);
  }

  constructor(readonly path: string, base: string, revision: number, readonly readOnly = false) {
    this.base = base;
    this.saved = Text.of(base.replace(/^\uFEFF/, '').split(/\r\n?|\n/));
    this.revision = revision;
    this.draft = this.saved;
  }

  unavailable(reason: string) {
    this.stamp = undefined;
    this.incoming = undefined;
    this.comparing = false;
    this.conflict = reason;
  }

  receiveChange(text: string) {
    if (this.incoming?.base === text || (!this.conflict && this.base === text)) return;
    this.comparing = false;
    this.incoming = text === this.base ? undefined : new SourceFile(this.path, text, 0, true);
    this.conflict = this.incoming ? '文件已在外部修改' : '';
    if (this.incoming) this.error = '';
    this.checkDraft();
  }

  private checkDraft() {
    const server = this.incoming;
    if (server && this.draft.eq(server.saved)) this.accept(server);
  }

  private accept(server: SourceFile) {
    this.base = server.base;
    this.saved = server.saved;
    this.incoming = undefined;
    this.comparing = false;
    this.conflict = this.error = '';
  }

  closeComparison() {
    this.comparing = false;
    this.view?.focus();
  }

  resolveChange(server: SourceFile, useServer: boolean) {
    if (!this.comparing || server !== this.incoming || !this.view) return;
    if (useServer) {
      this.view.dispatch({
        changes: { from: 0, to: this.view.state.doc.length, insert: server.saved },
        annotations: isolateHistory.of('full'),
      });
    } else this.accept(server);
    this.view.focus();
  }

  private updatePosition(state: EditorState) {
    const head = state.selection.main.head;
    const line = state.doc.lineAt(head);
    this.line = line.number;
    this.column = head - line.from + 1;
  }

  mount(parent: HTMLElement, isDark: () => boolean, focusRequest: () => number) {
    const theme = new Compartment();
    const resume = this.resume;
    let scroll = resume?.scroll;
    const extensions = [
      this.path === 'app:data' ? editorExtensions('JSON', this.readOnly, json) : editorExtensions(this.path, this.readOnly),
      theme.of([]),
      // 工作台卸载时节点可能已经脱离文档，保留最近一次可见时的滚动锚点。
      EditorView.domEventObservers({
        scroll(event, view) {
          if (event.target === view.scrollDOM && view.scrollDOM.clientHeight) scroll = view.scrollSnapshot();
        },
      }),
      EditorView.updateListener.of(update => {
        if (update.selectionSet || update.docChanged) this.updatePosition(update.state);
        if (update.docChanged) {
          scroll = scroll?.map(update.changes);
          this.draft = update.state.doc;
          this.error = '';
          this.checkDraft();
        }
      }),
    ];
    // 重配扩展以使用新模块的监听器，同时保留旧文档、选区与撤销栈。
    const state = resume
      ? resume.state.update({ effects: StateEffect.reconfigure.of(extensions) }).state
      : EditorState.create({ doc: untrack(() => this.draft), extensions });
    this.updatePosition(state);
    const view = new EditorView({ parent, root: parent.ownerDocument, state, scrollTo: scroll });
    this.view = view;
    if (resume) {
      if (resume.focused) view.focus();
      this.resume = undefined;
    }
    $effect(() => {
      if (!focusRequest()) return;
      // 等自定义标签面板完成显示后再聚焦，否则隐藏的编辑器无法接收按键。
      const frame = requestAnimationFrame(() => view.focus());
      return () => cancelAnimationFrame(frame);
    });
    $effect(() => {
      view.dispatch({ effects: theme.reconfigure(isDark() ? dark : light) });
    });
    return () => {
      this.resume = editorSnapshot(view, scroll);
      this.view = undefined;
      view.destroy();
    };
  }

  async save(write: (content: string) => Promise<void>) {
    if (this.readOnly || this.conflict || !this.dirty || this.saving) return;
    this.saving = true;
    const draft = this.draft;
    const bom = this.base.startsWith('\uFEFF') ? '\uFEFF' : '';
    const eol = this.base.match(/\r\n?|\n/)?.[0] ?? '\n';
    const content = bom + draft.sliceString(0, draft.length, eol);
    try {
      await write(content);
      this.base = content;
      this.saved = draft;
      this.conflict = this.error = '';
    } catch (reason) {
      this.error = typeof reason === 'string' ? reason : '保存失败';
    } finally {
      this.saving = false;
    }
  }
}
