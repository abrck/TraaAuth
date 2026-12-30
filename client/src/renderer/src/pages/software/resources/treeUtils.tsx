import { useEffect, useRef, useState } from 'react'
import { File, FileCode2, FileImage, FileJson, FileText } from 'lucide-react'
import { Input } from '@/components/ui/input'

export interface OpenTab {
  path: string
  original: string
  draft: string
  binary?: boolean
  base64?: string
  mime?: string
  size?: number
  large?: boolean
  loading?: boolean
  targetLine?: number
}

export interface TreeNode {
  name: string
  path: string
  isDir: boolean
  children: TreeNode[]
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml'
}

export function getFileExt(path: string): string {
  const name = path.split('/').pop() || ''
  const idx = name.lastIndexOf('.')
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : ''
}

export function getImageMime(path: string): string | undefined {
  return IMAGE_MIME[getFileExt(path)]
}

export function parentDirOf(path: string): string {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path
  const idx = trimmed.lastIndexOf('/')
  return idx >= 0 ? trimmed.slice(0, idx + 1) : '/'
}

export function entryBaseName(path: string): string {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path
  const idx = trimmed.lastIndexOf('/')
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed
}

export function renderFileIcon(name: string) {
  const ext = getFileExt(name)
  if (IMAGE_MIME[ext]) return <FileImage className="size-3.5 shrink-0 text-muted-foreground" />
  if (ext === 'json') return <FileJson className="size-3.5 shrink-0 text-muted-foreground" />
  if (
    ext === 'tsx' ||
    ext === 'jsx' ||
    ext === 'ts' ||
    ext === 'js' ||
    ext === 'lua' ||
    ext === 'html' ||
    ext === 'htm' ||
    ext === 'css'
  ) {
    return <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
  }
  if (ext === 'md' || ext === 'txt') {
    return <FileText className="size-3.5 shrink-0 text-muted-foreground" />
  }
  return <File className="size-3.5 shrink-0 text-muted-foreground" />
}

export function buildTree(entries: string[], rootPrefix: string): TreeNode[] {
  const roots: TreeNode[] = []
  const map = new Map<string, TreeNode>()

  const sorted = [...entries].sort((a, b) => {
    const aDir = a.endsWith('/')
    const bDir = b.endsWith('/')
    if (aDir !== bDir) return aDir ? -1 : 1
    return a.localeCompare(b)
  })

  for (const fullPath of sorted) {
    if (!fullPath.startsWith(rootPrefix) || fullPath === rootPrefix) continue
    const rel = fullPath.slice(rootPrefix.length)
    const isDir = fullPath.endsWith('/')
    const cleanRel = isDir ? rel.slice(0, -1) : rel
    const parts = cleanRel.split('/')
    let parentPath = rootPrefix

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const leafDir = i < parts.length - 1 || isDir
      const currentPath = `${parentPath}${part}${leafDir ? '/' : ''}`
      if (!map.has(currentPath)) {
        const node: TreeNode = {
          name: part,
          path: currentPath,
          isDir: leafDir,
          children: []
        }
        map.set(currentPath, node)
        if (parentPath === rootPrefix) {
          roots.push(node)
        } else {
          map.get(parentPath)?.children.push(node)
        }
      }
      parentPath = currentPath
    }
  }
  return roots
}

export function flattenVisibleTree(
  nodes: TreeNode[],
  expanded: Set<string>,
  filtering: boolean
): TreeNode[] {
  const out: TreeNode[] = []
  const walk = (list: TreeNode[]) => {
    for (const n of list) {
      out.push(n)
      if (n.isDir && (filtering || expanded.has(n.path))) {
        walk(n.children)
      }
    }
  }
  walk(nodes)
  return out
}

export function InlineNameInput({
  initialValue,
  selectStem,
  placeholder,
  onCommit,
  onCancel
}: {
  initialValue: string
  selectStem?: boolean
  placeholder?: string
  onCommit: (value: string) => void
  onCancel: () => void
}) {
  const [val, setVal] = useState(initialValue)
  const inputRef = useRef<HTMLInputElement>(null)
  const settledRef = useRef(false)

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    if (selectStem && initialValue) {
      const dot = initialValue.lastIndexOf('.')
      el.setSelectionRange(0, dot > 0 ? dot : initialValue.length)
    } else {
      el.select()
    }
  }, [initialValue, selectStem])

  const commit = () => {
    if (settledRef.current) return
    settledRef.current = true
    const trimmed = val.trim()
    if (!trimmed) {
      onCancel()
      return
    }
    onCommit(trimmed)
  }

  const cancel = () => {
    if (settledRef.current) return
    settledRef.current = true
    onCancel()
  }

  return (
    <Input
      ref={inputRef}
      value={val}
      placeholder={placeholder}
      onChange={(e) => setVal(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={() => {
        if (val.trim() && val.trim() !== initialValue) commit()
        else cancel()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          cancel()
        }
      }}
      className="h-6 min-w-0 flex-1 px-2 text-xs"
    />
  )
}
