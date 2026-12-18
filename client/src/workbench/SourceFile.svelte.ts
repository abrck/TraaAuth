import { untrack } from 'svelte';
import { Compartment, EditorState, StateEffect, Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { gotoLine } from '@codemirror/search';
import { dark, editorExtensions, languageName, light } from '../shared/editor/config';
import { saveSource } from '../../host/sources';

export class SourceFile {
  private saved = $state.raw<Text>(Text.empty);
  private draft = $state.raw<Text>(Text.empty);
  line = $state(1);
  column = $state(1);
  saving = $state(false);
  conflict = $state('');
  error = $state('');
  dirty = $derived(!!this.conflict || !this.draft.eq(this.saved));

  private resume?: { state: EditorState; top: number; left: number; focused: boolean };
  private view?: EditorView;

  get language() {
    return languageName(this.path);
  }

  get lineEnding() {
    return this.base.includes('\r\n') ? 'CRLF' : this.base.includes('\r') ? 'CR' : 'LF';
  }

  goToLine() {
    if (this.view) gotoLine(this.view);
  }

  constructor(readonly path: string, public base: string, private readonly onEdit: (path: string) => void, readonly readOnly = false, previous?: SourceFile) {
    this.saved = Text.of(base.replace(/^\uFEFF/, '').split(/\r\n?|\n/));
    this.resume = previous?.resume;
    this.draft = this.resume?.state.doc ?? this.saved;
    this.conflict = previous?.conflict ?? '';
    this.error = previous?.error ?? '';
  }

  private updatePosition(state: EditorState) {
    const head = state.selection.main.head;
    const line = state.doc.lineAt(head);
    this.line = line.number;
    this.column = head - line.from + 1;
  }

  mount(parent: HTMLElement, isDark: () => boolean, focusRequest: () => number) {
    const theme = new Compartment();
    const extensions = [
      editorExtensions(this.path, this.readOnly),
      theme.of([]),
      EditorView.updateListener.of(update => {
        if (update.selectionSet || update.docChanged) this.updatePosition(update.state);
        if (update.docChanged) {
          this.onEdit(this.path);
          this.draft = update.state.doc;
          this.error = '';
        }
      }),
    ];
    // 重配扩展以使用新模块的监听器，同时保留旧文档、选区与撤销栈。
    const state = this.resume
      ? this.resume.state.update({ effects: StateEffect.reconfigure.of(extensions) }).state
      : EditorState.create({ doc: untrack(() => this.draft), extensions });
    this.updatePosition(state);
    const view = new EditorView({ parent, root: parent.ownerDocument, state });
    this.view = view;
    if (this.resume) {
      view.scrollDOM.scrollTo(this.resume.left, this.resume.top);
      if (this.resume.focused) view.focus();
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
      this.resume = {
        state: view.state, focused: view.hasFocus,
        top: view.scrollDOM.scrollTop, left: view.scrollDOM.scrollLeft,
      };
      this.view = undefined;
      view.destroy();
    };
  }

  async save(write = saveSource) {
    if (this.readOnly) return;
    if (!this.dirty || this.saving) return;
    this.saving = true;
    const draft = this.draft;
    const bom = this.base.startsWith('\uFEFF') ? '\uFEFF' : '';
    const eol = this.base.match(/\r\n?|\n/)?.[0] ?? '\n';
    const content = bom + draft.sliceString(0, draft.length, eol);
    try {
      await write(this.path, this.base, content);
      this.base = content;
      this.saved = draft;
      this.conflict = this.error = '';
    } catch (reason) {
      this.error = reason instanceof Error ? reason.message : String(reason);
    } finally {
      this.saving = false;
    }
  }
}
