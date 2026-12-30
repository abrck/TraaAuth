import type {
  HostPreferences,
  HttpRequestOptions,
  HttpResponsePayload,
  OpenedFileResult,
  SaveFileResult
} from '@shared/types'
import type { HostAdapter, HostStartupInfo, OpenFileOptions, SaveFileOptions } from './types'

export const WEB_PREFS_STORAGE_KEY = 'traaauth:web-preferences:v1'

const DEFAULT_TIMEOUT_MS = 30000
const DEFAULT_MAX_FILE_BYTES = 8 * 1024 * 1024
const DEFAULT_WEB_VERSION = '0.3.0'

function detectSystemDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

function sanitizeWebPreferences(input: Partial<HostPreferences>): HostPreferences {
  return {
    servers: [],
    theme: input.theme === 'light' || input.theme === 'dark' ? input.theme : 'system',
    sidebarCollapsed: Boolean(input.sidebarCollapsed),
    pinnedSoftware: input.pinnedSoftware || {},
    softwareLastOpened: input.softwareLastOpened || {}
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

function base64ToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  const binary = atob(encoded)
  const buffer = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buffer)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

async function performBrowserRequest(options: HttpRequestOptions): Promise<HttpResponsePayload> {
  const controller = new AbortController()
  const timer = globalThis.setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  try {
    const res = await fetch(options.url, {
      method: options.method,
      headers: options.headers,
      body: options.body,
      credentials: 'include',
      signal: controller.signal
    })
    return {
      ok: res.ok,
      status: res.status,
      body: await res.text()
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    let message = '网络请求失败'
    if (isAbort) {
      message = '请求超时'
    } else if (err instanceof Error && err.message) {
      message = err.message
    }
    return { ok: false, status: 0, body: '', networkError: message }
  } finally {
    globalThis.clearTimeout(timer)
  }
}

function browserOpenFile(opts?: OpenFileOptions): Promise<OpenedFileResult> {
  if (typeof document === 'undefined') {
    return Promise.resolve({ canceled: true })
  }
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    if (opts?.filters?.length) {
      input.accept = opts.filters.flatMap((f) => f.extensions.map((ext) => `.${ext}`)).join(',')
    }

    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) {
        resolve({ canceled: true })
        return
      }
      const limit = opts?.maxBytes ?? DEFAULT_MAX_FILE_BYTES
      if (file.size > limit) {
        resolve({
          canceled: false,
          error: `文件大小超过上限（${Math.round(limit / 1024 / 1024)} MiB）`
        })
        return
      }
      try {
        if (opts?.binary) {
          const bytes = new Uint8Array(await file.arrayBuffer())
          resolve({ canceled: false, name: file.name, size: file.size, base64: bytesToBase64(bytes) })
        } else {
          resolve({ canceled: false, name: file.name, size: file.size, text: await file.text() })
        }
      } catch (err) {
        resolve({
          canceled: false,
          error: err instanceof Error ? err.message : '读取文件失败'
        })
      }
    }

    input.oncancel = () => resolve({ canceled: true })
    input.click()
  })
}

function browserSaveFile(opts: SaveFileOptions): Promise<SaveFileResult> {
  if (typeof document === 'undefined') {
    return Promise.resolve({ canceled: true })
  }
  try {
    const blob = opts.base64
      ? new Blob([base64ToBytes(opts.content)])
      : new Blob([opts.content], { type: 'text/plain;charset=utf-8' })
    const href = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = href
    link.download = opts.defaultName
    link.click()
    URL.revokeObjectURL(href)
    return Promise.resolve({ canceled: false, path: opts.defaultName })
  } catch (err) {
    return Promise.resolve({
      canceled: false,
      error: err instanceof Error ? err.message : '保存文件失败'
    })
  }
}

export function createWebHost(appVersion = DEFAULT_WEB_VERSION): HostAdapter {
  let hasUnsaved = false
  const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
    event.preventDefault()
    event.returnValue = ''
  }

  return {
    isDesktop: false,

    getStartupInfo: async (): Promise<HostStartupInfo> => ({
      platform: 'web',
      version: appVersion,
      startupServerUrl: null,
      systemDark: detectSystemDark()
    }),

    httpRequest: performBrowserRequest,

    preferences: {
      load: async (): Promise<HostPreferences> => {
        try {
          if (typeof localStorage !== 'undefined') {
            const raw = localStorage.getItem(WEB_PREFS_STORAGE_KEY)
            if (raw) {
              return sanitizeWebPreferences(JSON.parse(raw) as Partial<HostPreferences>)
            }
          }
        } catch {
          // 忽略浏览器隐私模式或损坏的本地存储
        }
        return sanitizeWebPreferences({})
      },

      save: async (next: HostPreferences): Promise<HostPreferences> => {
        // 仅保存外观与界面布局偏好，严禁在 Web localStorage 中保存凭据或服务器账户
        const sanitized = sanitizeWebPreferences(next)
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(WEB_PREFS_STORAGE_KEY, JSON.stringify(sanitized))
          }
        } catch {
          // 忽略存储空间不足
        }
        return sanitized
      }
    },

    credentials: {
      canStore: async () => false,
      get: async () => null,
      save: async () => false,
      remove: async () => undefined,
      listKeys: async () => []
    },

    files: {
      openFile: browserOpenFile,
      saveFile: browserSaveFile
    },

    window: {
      control: async () => ({ maximized: false }),
      setMode: async () => undefined,
      setUnsaved: async (dirty: boolean) => {
        const nextDirty = Boolean(dirty)
        if (nextDirty === hasUnsaved) return
        hasUnsaved = nextDirty
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
        if (hasUnsaved) {
          window.addEventListener('beforeunload', handleBeforeUnload)
        } else {
          window.removeEventListener('beforeunload', handleBeforeUnload)
        }
      },
      onSystemTheme: (cb) => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
          return () => undefined
        }
        const mql = window.matchMedia('(prefers-color-scheme: dark)')
        const onChange = (event: MediaQueryListEvent): void => cb({ dark: event.matches })
        mql.addEventListener('change', onChange)
        return () => mql.removeEventListener('change', onChange)
      },
      onConfirmClose: () => () => undefined
    }
  }
}
