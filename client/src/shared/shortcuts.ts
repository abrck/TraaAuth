export type WorkspaceShortcut = 'settings' | 'back' | 'forward'

interface ShortcutEventLike {
  target: unknown
  key: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
}

export function isEditableEventTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { tagName?: string; isContentEditable?: boolean }
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    Boolean(el.isContentEditable)
  )
}

export function matchWorkspaceShortcut(e: ShortcutEventLike): WorkspaceShortcut | null {
  if ((e.metaKey || e.ctrlKey) && e.key === ',') {
    return 'settings'
  }
  if (!isEditableEventTarget(e.target) && e.altKey && !e.ctrlKey && !e.metaKey) {
    if (e.key === 'ArrowLeft') return 'back'
    if (e.key === 'ArrowRight') return 'forward'
  }
  return null
}
