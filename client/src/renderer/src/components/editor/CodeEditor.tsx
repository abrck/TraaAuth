import React, { useEffect, useRef } from 'react'
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type DecorationSet
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import {
  bracketMatching,
  defaultHighlightStyle,
  indentOnInput,
  StreamLanguage,
  syntaxHighlighting
} from '@codemirror/language'
import { oneDarkHighlightStyle } from '@codemirror/theme-one-dark'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { markdown } from '@codemirror/lang-markdown'
import { lua } from '@codemirror/legacy-modes/mode/lua'

const setRevealLine = StateEffect.define<number>()
const revealLineDeco = Decoration.line({ class: 'cm-traa-reveal-line' })
const revealLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes)
    for (const effect of tr.effects) {
      if (effect.is(setRevealLine)) {
        next =
          effect.value >= 0
            ? Decoration.set([revealLineDeco.range(effect.value)])
            : Decoration.none
      }
    }
    return next
  },
  provide: (field) => EditorView.decorations.from(field)
})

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

function createEditorTheme(dark: boolean) {
  return [
    EditorView.theme(
      {
        '&': {
          height: '100%',
          color: 'var(--foreground)',
          backgroundColor: 'var(--background)',
          fontSize: '13px',
          lineHeight: '1.6'
        },
        '.cm-gutters': {
          backgroundColor: 'var(--background)',
          color: 'var(--muted-foreground)',
          border: 'none'
        },
        '.cm-traa-reveal-line': {
          backgroundColor: 'var(--accent)'
        },
        '&.cm-focused': {
          outline: 'none'
        }
      },
      { dark }
    ),
    syntaxHighlighting(dark ? oneDarkHighlightStyle : defaultHighlightStyle, { fallback: true })
  ]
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
  const revealTimerRef = useRef<number | null>(null)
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
        revealLineField,
        history(),
        bracketMatching(),
        indentOnInput(),
        highlightSelectionMatches(),
        search({ top: true }),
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
        themeComp.current.of(createEditorTheme(dark)),
        readOnlyComp.current.of(EditorState.readOnly.of(readOnly))
      ]
    })

    const view = new EditorView({ state, parent: containerRef.current })
    viewRef.current = view
    return () => {
      if (revealTimerRef.current !== null) window.clearTimeout(revealTimerRef.current)
      view.destroy()
      viewRef.current = null
    }
  }, [path])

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

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeComp.current.reconfigure(createEditorTheme(dark))
    })
  }, [dark])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: readOnlyComp.current.reconfigure(EditorState.readOnly.of(readOnly))
    })
  }, [readOnly])

  useEffect(() => {
    const view = viewRef.current
    if (!view || !targetLine || targetLine < 1) return
    const lineCount = view.state.doc.lines
    const safeLine = Math.min(targetLine, lineCount)
    const lineInfo = view.state.doc.line(safeLine)
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: [
        setRevealLine.of(lineInfo.from),
        EditorView.scrollIntoView(lineInfo.from, { y: 'center' })
      ]
    })
    view.focus()
    if (revealTimerRef.current !== null) window.clearTimeout(revealTimerRef.current)
    revealTimerRef.current = window.setTimeout(() => {
      viewRef.current?.dispatch({ effects: setRevealLine.of(-1) })
    }, 2000)
  }, [targetLine, path])

  return <div ref={containerRef} className="h-full w-full overflow-hidden" />
}
