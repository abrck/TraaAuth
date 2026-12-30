import React, { createContext, useContext, useEffect, useState } from 'react'

export interface SoftwareState {
  id: string
  name: string
  enabled: boolean
  revision: number
  created?: number
  updated?: number
  settings: Record<string, unknown>
}

export interface PermissionsState {
  canDeleteSoftware: boolean
  canEditSettings: boolean
  canManageLicenses: boolean
  canManageSessions: boolean
  canManageResources: boolean
}

export interface TraaBridgeApi {
  software: SoftwareState | null
  permissions: PermissionsState
  filters: Record<string, string>
  serverUrl: string
  managementPort?: number
  invoke: <T = Record<string, unknown>>(action: string, input?: Record<string, unknown>) => Promise<T>
  readResource: (path: string) => Promise<{ path: string; text?: string; source?: string; size?: number }>
  getSoftware: () => Promise<SoftwareState>
  editSoftware: (name: string, settings: Record<string, unknown>) => Promise<SoftwareState>
  toggleEnabled: (enabled: boolean) => Promise<SoftwareState>
  deleteSoftware: () => Promise<unknown>
  signingKey: () => Promise<{ public_key?: string }>
  saveFile: (defaultName: string, content: string, base64?: boolean) => Promise<{ canceled: boolean; error?: string }>
  openFile: (opts?: {
    binary?: boolean
    maxBytes?: number
    filters?: Array<{ name: string; extensions: string[] }>
  }) => Promise<{ canceled: boolean; name?: string; text?: string; base64?: string; error?: string }>
  toast: (message: string, tone?: 'info' | 'success' | 'error' | 'warning') => Promise<boolean>
  navigate: (page: string, filters?: Record<string, string>) => Promise<boolean>
  setFilter: (key: string, value: string) => void
  openSource: (path: string, line?: number) => Promise<boolean>
  copy: (text: string) => Promise<boolean>
  onThemeChange: (fn: (dark: boolean) => void) => () => void
  onSoftwareChange: (fn: (sw: SoftwareState) => void) => () => void
}

export const CHANNEL = window.__TRAA_CHANNEL__ || 'traa-sandbox'

let rpcSeq = 0
const pendingRpc = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
const themeListeners = new Set<(dark: boolean) => void>()
const softwareListeners = new Set<(sw: SoftwareState) => void>()
const contextListeners = new Set<() => void>()

let currentSoftware: SoftwareState | null = null
let currentPermissions: PermissionsState = {
  canDeleteSoftware: false,
  canEditSettings: false,
  canManageLicenses: false,
  canManageSessions: false,
  canManageResources: false
}
let currentFilters: Record<string, string> = {}
let currentServerUrl = ''
let currentManagementPort: number | undefined

function notifyContext() {
  contextListeners.forEach((fn) => fn())
}

function callHost<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const id = ++rpcSeq
  return new Promise<T>((resolve, reject) => {
    pendingRpc.set(id, { resolve: (v) => resolve(v as T), reject })
    parent.postMessage({ channel: CHANNEL, type: 'rpc-request', id, method, params }, '*')
  })
}

export function applyDark(dark: boolean) {
  document.documentElement.classList.toggle('dark', Boolean(dark))
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
}

export function handleBridgeMessage(msg: Record<string, unknown>): boolean {
  if (msg.type === 'rpc-response') {
    const entry = pendingRpc.get(Number(msg.id))
    if (!entry) return true
    pendingRpc.delete(Number(msg.id))
    if (msg.error) entry.reject(new Error(String(msg.error)))
    else entry.resolve(msg.result)
    return true
  }

  if (msg.type === 'theme-update') {
    applyDark(Boolean(msg.dark))
    themeListeners.forEach((fn) => fn(Boolean(msg.dark)))
    return true
  }

  if (msg.type === 'context-update') {
    if (msg.software) {
      currentSoftware = msg.software as SoftwareState
      softwareListeners.forEach((fn) => fn(currentSoftware!))
    }
    if (msg.permissions) currentPermissions = msg.permissions as PermissionsState
    if (msg.filters) currentFilters = msg.filters as Record<string, string>
    if (typeof msg.serverUrl === 'string') currentServerUrl = msg.serverUrl
    if (msg.managementPort !== undefined) {
      currentManagementPort = msg.managementPort as number | undefined
    }
    notifyContext()
    return true
  }

  if (msg.type === 'mount-bundle') {
    if (msg.software) currentSoftware = msg.software as SoftwareState
    if (msg.permissions) currentPermissions = msg.permissions as PermissionsState
    currentFilters = (msg.filters as Record<string, string>) || {}
    if (typeof msg.serverUrl === 'string') currentServerUrl = msg.serverUrl
    currentManagementPort = msg.managementPort as number | undefined
    if (typeof msg.dark === 'boolean') applyDark(msg.dark)
    return false
  }

  return false
}

export const traaApi: TraaBridgeApi = {
  get software() {
    return currentSoftware
  },
  get permissions() {
    return currentPermissions
  },
  get filters() {
    return currentFilters
  },
  get serverUrl() {
    return currentServerUrl
  },
  get managementPort() {
    return currentManagementPort
  },
  invoke: (action, input = {}) => callHost('invoke', { action, input }),
  readResource: (path) => callHost('read_resource', { path }),
  getSoftware: () => callHost('get_software', {}),
  editSoftware: async (name, settings) => {
    const updated = await callHost<SoftwareState>('edit_software', { name, settings })
    currentSoftware = updated
    softwareListeners.forEach((fn) => fn(updated))
    notifyContext()
    return updated
  },
  toggleEnabled: async (enabled) => {
    const updated = await callHost<SoftwareState>('toggle_enabled', { enabled })
    currentSoftware = updated
    softwareListeners.forEach((fn) => fn(updated))
    notifyContext()
    return updated
  },
  deleteSoftware: () => callHost('delete_software', {}),
  signingKey: () => callHost('signing_key', {}),
  saveFile: (defaultName, content, base64 = false) =>
    callHost('save_file', { defaultName, content, base64 }),
  openFile: (opts = {}) => callHost('open_file', opts),
  toast: (message, tone = 'info') => callHost('toast', { message, tone }),
  navigate: (page, filters = {}) => callHost('navigate', { page, filters }),
  setFilter: (key, value) => {
    currentFilters = { ...currentFilters, [key]: value }
    notifyContext()
    void callHost('set_filter', { key, value }).catch(() => undefined)
  },
  openSource: (path, line) => callHost('open_source', { path, line }),
  copy: (text) => callHost('copy', { text }),
  onThemeChange: (fn) => {
    themeListeners.add(fn)
    return () => themeListeners.delete(fn)
  },
  onSoftwareChange: (fn) => {
    softwareListeners.add(fn)
    return () => softwareListeners.delete(fn)
  }
}

export const TraaContext = createContext<TraaBridgeApi>(traaApi)

export function useTraa(): TraaBridgeApi {
  const [, setTick] = useState(0)
  useEffect(() => {
    const onUpdate = () => setTick((t) => t + 1)
    contextListeners.add(onUpdate)
    return () => {
      contextListeners.delete(onUpdate)
    }
  }, [])
  return useContext(TraaContext)
}

export function installSandboxGlobals() {
  window.traa = traaApi
  window.React = React
  Object.assign(window, {
    useState: React.useState,
    useEffect: React.useEffect,
    useMemo: React.useMemo,
    useCallback: React.useCallback,
    useRef: React.useRef
  })

  // 将全局工作台快捷键转发回宿主；文本输入框内不拦截导航快捷键
  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null
    const editable = Boolean(
      target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
    )
    if ((e.metaKey || e.ctrlKey) && e.key === ',') {
      e.preventDefault()
      parent.postMessage({ channel: CHANNEL, type: 'shortcut', shortcut: 'settings' }, '*')
    } else if (!editable && e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowLeft') {
      e.preventDefault()
      parent.postMessage({ channel: CHANNEL, type: 'shortcut', shortcut: 'back' }, '*')
    } else if (!editable && e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowRight') {
      e.preventDefault()
      parent.postMessage({ channel: CHANNEL, type: 'shortcut', shortcut: 'forward' }, '*')
    }
  })

  window.addEventListener('error', (ev) => {
    parent.postMessage(
      { channel: CHANNEL, type: 'runtime-error', message: ev.message || '页面运行异常' },
      '*'
    )
  })

  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev.reason
    parent.postMessage(
      {
        channel: CHANNEL,
        type: 'runtime-error',
        message: (reason && reason.message) || String(reason || '未处理的异步异常')
      },
      '*'
    )
  })
}
