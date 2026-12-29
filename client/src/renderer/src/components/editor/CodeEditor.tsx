import React, { useEffect, useRef } from 'react'
import { EditorState, Compartment } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { bracketMatching, indentOnInput, StreamLanguage, syntaxHighlighting, HighlightStyle } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { markdown } from '@codemirror/lang-markdown'
import { lua } from '@codemirror/legacy-modes/mode/lua'

function languageForPath(path: string) {
  const lower = path.toLowerCase()
  if (lower.endsWith('.lua')) return StreamLanguage.define(lua)
  if (lower.endsWith('.tsx')) return javascript({ jsx: true, typescript: true })
  if (lower.endsWith('.ts')) return javascript({ typescript: true })
  if (lower.endsWith('.jsx')) return javascript({ jsx: true })
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return javascript()
  if (lower.endsWith('.json')) return json()
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return html()
  if (lower.endsWith('.css')) return css()
  if (lower.endsWith('.md')) return markdown()
  return []
}

function buildEditorTheme(dark: boolean) {
  const highlight = HighlightStyle.define(
    dark
      ? [
          { tag: tags.keyword, color: '#c678dd' },
          { tag: [tags.name, tags.deleted, tags.character, tags.macroName], color: '#e2e8f0' },
          { tag: [tags.function(tags.variableName), tags.labelName], color: '#61afef' },
          { tag: [tags.color, tags.constant(tags.name), tags.standard(tags.name)], color: '#d19a66' },
          { tag: [tags.definition(tags.name), tags.separator], color: '#cbd5e1' },
          { tag: [tags.typeName, tags.className, tags.number, tags.changed, tags.annotation], color: '#e5c07b' },
          { tag: [tags.operator, tags.operatorKeyword, tags.url, tags.escape, tags.regexp], color: '#56b6c2' },
          { tag: [tags.meta, tags.comment], color: '#64748b', fontStyle: 'italic' },
          { tag: [tags.string, tags.special(tags.string)], color: '#98c379' },
          { tag: tags.bool, color: '#d19a66' },
          { tag: tags.propertyName, color: '#38bdf8' }
        ]
      : [
          { tag: tags.keyword, color: '#8b2fc9' },
          { tag: [tags.name, tags.deleted, tags.character, tags.macroName], color: '#1e293b' },
          { tag: [tags.function(tags.variableName), tags.labelName], color: '#0369a1' },
          { tag: [tags.color, tags.constant(tags.name), tags.standard(tags.name)], color: '#b45309' },
          { tag: [tags.typeName, tags.className, tags.number, tags.changed, tags.annotation], color: '#0f766e' },
          { tag: [tags.operator, tags.operatorKeyword, tags.url, tags.escape, tags.regexp], color: '#087887' },
          { tag: [tags.meta, tags.comment], color: '#94a3b8', fontStyle: 'italic' },
          { tag: [tags.string, tags.special(tags.string)], color: '#15803d' },
          { tag: tags.bool, color: '#c2410c' },
          { tag: tags.propertyName, color: '#0284c7' }
        ]
  )

  const chrome = EditorView.theme(
    {
      '&': {
        color: 'var(--traa-fg)',
        backgroundColor: 'transparent',
        height: '100%'
      },
      '.cm-content': {
        caretColor: 'var(--traa-brand)',
        padding: '12px 0'
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: 'var(--traa-brand)'
      },
      '.cm-gutters': {
        backgroundColor: 'transparent',
        color: 'var(--traa-muted)',
        border: 'none',
        paddingRight: '8px'
      },
      '.cm-activeLine': {
        backgroundColor: dark ? 'rgba(255,255,255,0.035)' : 'rgba(15,23,42,0.03)'
      },
      '.cm-activeLineGutter': {
        backgroundColor: 'transparent',
        color: 'var(--traa-fg)'
      },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
        backgroundColor: dark ? 'rgba(18, 159, 178, 0.28)' : 'rgba(8, 120, 135, 0.16)'
      }
    },
    { dark }
  )

  return [chrome, syntaxHighlighting(highlight)]
}

export function CodeEditor({
  path,
  value,
  dark,
  readOnly = false,
  targetLine,
  onChange,
  onSave
}: {
  path: string
  value: string
  dark: boolean
  readOnly?: boolean
  targetLine?: number
  onChange: (next: string) => void
  onSave?: () => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const themeComp = useRef(new Compartment())
  const langComp = useRef(new Compartment())
  const readOnlyComp = useRef(new Compartment())
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSave)
  onChangeRef.current = onChange
  onSaveRef.current = onSave

  useEffect(() => {
    if (!containerRef.current) return
    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        history(),
        bracketMatching(),
        indentOnInput(),
        highlightSelectionMatches(),
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              onSaveRef.current?.()
              return true
            }
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString())
          }
        }),
        langComp.current.of(languageForPath(path)),
        themeComp.current.of(buildEditorTheme(dark)),
        readOnlyComp.current.of(EditorState.readOnly.of(readOnly))
      ]
    })

    const view = new EditorView({ state, parent: containerRef.current })
    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
  }, [path])

  // 外部更新文本（如切换文件/重置草稿）
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value }
      })
    }
  }, [value])

  // 主题变化实时切换
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeComp.current.reconfigure(buildEditorTheme(dark))
    })
  }, [dark])

  // 只读切换
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: readOnlyComp.current.reconfigure(EditorState.readOnly.of(readOnly))
    })
  }, [readOnly])

  // 诊断行号跳转
  useEffect(() => {
    const view = viewRef.current
    if (!view || !targetLine || targetLine < 1) return
    const lineCount = view.state.doc.lines
    const safeLine = Math.min(targetLine, lineCount)
    const lineInfo = view.state.doc.line(safeLine)
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: 'center' })
    })
    view.focus()
  }, [targetLine, path])

  return <div ref={containerRef} className="h-full w-full overflow-hidden" />
}
