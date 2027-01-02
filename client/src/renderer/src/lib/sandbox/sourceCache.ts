import { fetchAppFiles, type ApiCallOptions } from '@/lib/api'
import { toRelativeResourcePath } from './pages'

export interface SoftwareUiTree {
  entries: string[]
  files: Record<string, string>
  projectError: string | null
}

const cache = new Map<string, { key: string; promise: Promise<SoftwareUiTree> }>()

export function clearSoftwareUiCache(softwareId?: string): void {
  if (!softwareId) {
    cache.clear()
    return
  }
  cache.delete(softwareId)
}

export async function loadSoftwareUiTree(
  opts: ApiCallOptions,
  softwareId: string,
  revision: number,
  epoch = 0
): Promise<SoftwareUiTree> {
  const key = `${revision}:${epoch}`
  const hit = cache.get(softwareId)
  if (hit && hit.key === key) {
    return hit.promise
  }
  const promise = (async () => {
    const snap = await fetchAppFiles(opts, softwareId, { include_ui: true })
    const entries = Array.isArray(snap.entries) ? snap.entries : []
    const files: Record<string, string> = {}

    if (snap.ui_files && typeof snap.ui_files === 'object') {
      for (const [fullPath, text] of Object.entries(snap.ui_files)) {
        if (typeof text === 'string') {
          files[toRelativeResourcePath(softwareId, fullPath)] = text
        }
      }
    }

    return { entries, files, projectError: snap.project_error || null }
  })()
  cache.set(softwareId, { key, promise })
  promise.catch(() => {
    const cur = cache.get(softwareId)
    if (cur && cur.promise === promise) {
      cache.delete(softwareId)
    }
  })
  return promise
}
