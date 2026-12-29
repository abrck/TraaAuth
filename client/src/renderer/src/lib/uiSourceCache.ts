import { fetchRuntimeConfig, readResourceFile, type ManageCallOptions } from './api'
import { discoverUiModulePaths, toRelativeResourcePath } from './softwarePages'

interface SoftwareUiTree {
  entries: string[]
  files: Record<string, string>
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
  opts: ManageCallOptions,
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
    const snap = await fetchRuntimeConfig(opts, softwareId, { index_only: true })
    const entries = Array.isArray(snap.entries) ? snap.entries : []
    const paths = discoverUiModulePaths(softwareId, entries)
    const files: Record<string, string> = {}
    await Promise.all(
      paths.map(async (fullPath) => {
        try {
          const res = await readResourceFile(opts, softwareId, fullPath)
          if (res.text !== undefined) {
            files[toRelativeResourcePath(softwareId, fullPath)] = res.text
          }
        } catch {
          // 忽略单个辅助文件读取失败，入口缺失会在编译阶段提示
        }
      })
    )
    return { entries, files }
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
