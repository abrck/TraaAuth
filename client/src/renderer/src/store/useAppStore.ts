import { create } from 'zustand'
import type {
  CustomPageMeta,
  DensityPreference,
  HostPreferences,
  SavedServer,
  SoftwareSummary,
  ThemePreference
} from '@shared/types'
import {
  listSoftware,
  loadHostPreferences,
  normalizeServerUrl,
  saveHostPreferences,
  type ManageCallOptions
} from '@/lib/api'

export type MainPageId =
  | 'software'
  | 'servers'
  | 'logs'
  | 'schema'
  | 'workbench-resources'
  | 'preferences'

export type SoftwarePageId =
  | 'overview'
  | 'licenses'
  | 'sessions'
  | 'devices'
  | 'audit'
  | 'integration'
  | 'settings'
  | 'resources'
  | 'data'
  | 'modules'
  | 'diagnostics'
  | `custom:${string}`

export interface PendingResourceTarget {
  path: string
  line?: number
  nonce: number
}

interface AppState {
  // 宿主启动与偏好
  initialized: boolean
  platform: string
  appVersion: string
  startupServerUrl: string | null
  systemDark: boolean
  preferences: HostPreferences

  // 连接会话（管理令牌仅存于进程内存）
  connected: boolean
  serverUrl: string
  brand: string
  token: string
  reauthOpen: boolean

  // 导航与业务上下文
  apps: SoftwareSummary[]
  appsLoading: boolean
  activeSoftwareId: string | null
  mainPage: MainPageId
  softwarePage: SoftwarePageId
  pageFilters: Record<string, Record<string, string>>
  pendingResourceTarget: PendingResourceTarget | null
  commandPaletteOpen: boolean

  // 软件自定义页面（方案 1）
  customPagesBySoftware: Record<string, CustomPageMeta[]>
  customPageRevision: number

  // 未保存草稿计数（用于切换/断开前提示）
  dirtyCount: number

  // 操作
  bootstrap: () => Promise<void>
  setSystemDark: (dark: boolean) => void
  updatePreferences: (patch: Partial<HostPreferences>) => Promise<void>
  upsertSavedServer: (server: SavedServer) => Promise<void>
  removeSavedServer: (url: string) => Promise<void>
  completeLogin: (params: {
    serverUrl: string
    token: string
    brand: string
    apps: SoftwareSummary[]
  }) => Promise<void>
  disconnect: () => void
  openReauth: () => void
  completeReauth: (token: string) => void
  refreshApps: () => Promise<SoftwareSummary[]>
  updateAppSummary: (app: SoftwareSummary) => void
  removeAppSummary: (id: string) => void
  enterSoftware: (id: string, page?: SoftwarePageId) => void
  exitSoftware: (page?: MainPageId) => void
  setMainPage: (page: MainPageId) => void
  setSoftwarePage: (page: SoftwarePageId, filters?: Record<string, string>) => void
  setPageFilter: (page: string, key: string, value: string) => void
  openResourceAt: (path: string, line?: number) => void
  clearPendingResourceTarget: () => void
  setCommandPaletteOpen: (open: boolean) => void
  setCustomPages: (softwareId: string, pages: CustomPageMeta[]) => void
  bumpCustomPageRevision: () => void
  setDirtyCount: (count: number) => void
  getCallOptions: () => ManageCallOptions
}

export const useAppStore = create<AppState>((set, get) => ({
  initialized: false,
  platform: 'win32',
  appVersion: '0.3.0',
  startupServerUrl: null,
  systemDark: false,
  preferences: {
    servers: [],
    theme: 'system',
    density: 'comfortable',
    sidebarCollapsed: false
  },

  connected: false,
  serverUrl: '',
  brand: 'TraaAuth',
  token: '',
  reauthOpen: false,

  apps: [],
  appsLoading: false,
  activeSoftwareId: null,
  mainPage: 'software',
  softwarePage: 'overview',
  pageFilters: {},
  pendingResourceTarget: null,
  commandPaletteOpen: false,

  customPagesBySoftware: {},
  customPageRevision: 0,
  dirtyCount: 0,

  bootstrap: async () => {
    const [prefs, info] = await Promise.all([
      loadHostPreferences(),
      window.traaHost!.getStartupInfo()
    ])
    set({
      initialized: true,
      preferences: prefs,
      platform: info.platform,
      appVersion: info.version,
      startupServerUrl: info.startupServerUrl,
      systemDark: info.systemDark
    })
  },

  setSystemDark: (dark) => set({ systemDark: dark }),

  updatePreferences: async (patch) => {
    const next = { ...get().preferences, ...patch }
    set({ preferences: next })
    await saveHostPreferences(next)
  },

  upsertSavedServer: async (server) => {
    const normalized = normalizeServerUrl(server.url)
    const current = get().preferences.servers
    const existing = current.find((s) => normalizeServerUrl(s.url) === normalized)
    const merged: SavedServer = {
      ...existing,
      ...server,
      url: normalized,
      lastConnectedAt: server.lastConnectedAt ?? existing?.lastConnectedAt ?? Date.now()
    }
    const others = current.filter((s) => normalizeServerUrl(s.url) !== normalized)
    await get().updatePreferences({
      servers: [merged, ...others],
      lastServerUrl: normalized
    })
  },

  removeSavedServer: async (url) => {
    const normalized = normalizeServerUrl(url)
    const filtered = get().preferences.servers.filter(
      (s) => normalizeServerUrl(s.url) !== normalized
    )
    const lastServerUrl =
      get().preferences.lastServerUrl &&
      normalizeServerUrl(get().preferences.lastServerUrl!) === normalized
        ? filtered[0]?.url
        : get().preferences.lastServerUrl
    await get().updatePreferences({ servers: filtered, lastServerUrl })
  },

  completeLogin: async ({ serverUrl, token, brand, apps }) => {
    const normalized = normalizeServerUrl(serverUrl)
    set({
      connected: true,
      serverUrl: normalized,
      token,
      brand: brand || 'TraaAuth',
      apps,
      activeSoftwareId: null,
      mainPage: 'software',
      softwarePage: 'overview',
      pageFilters: {},
      customPagesBySoftware: {},
      reauthOpen: false,
      dirtyCount: 0
    })
    await get().upsertSavedServer({
      url: normalized,
      brand: brand || 'TraaAuth',
      lastConnectedAt: Date.now()
    })
  },

  disconnect: () => {
    set({
      connected: false,
      token: '',
      apps: [],
      activeSoftwareId: null,
      mainPage: 'software',
      softwarePage: 'overview',
      pageFilters: {},
      customPagesBySoftware: {},
      reauthOpen: false,
      dirtyCount: 0
    })
  },

  openReauth: () => set({ reauthOpen: true }),

  completeReauth: (token) => set({ token, reauthOpen: false }),

  refreshApps: async () => {
    set({ appsLoading: true })
    try {
      const apps = await listSoftware(get().getCallOptions())
      const activeId = get().activeSoftwareId
      const stillExists = activeId ? apps.some((a) => a.id === activeId) : false
      set({
        apps,
        appsLoading: false,
        ...(activeId && !stillExists ? { activeSoftwareId: null, mainPage: 'software' } : {})
      })
      return apps
    } catch (err) {
      set({ appsLoading: false })
      throw err
    }
  },

  updateAppSummary: (app) => {
    set((state) => ({
      apps: state.apps.map((item) => (item.id === app.id ? app : item))
    }))
  },

  removeAppSummary: (id) => {
    set((state) => ({
      apps: state.apps.filter((item) => item.id !== id),
      activeSoftwareId: state.activeSoftwareId === id ? null : state.activeSoftwareId,
      mainPage: state.activeSoftwareId === id ? 'software' : state.mainPage
    }))
  },

  enterSoftware: (id, page = 'overview') => {
    set({
      activeSoftwareId: id,
      softwarePage: page,
      pageFilters: {}
    })
  },

  exitSoftware: (page = 'software') => {
    set({
      activeSoftwareId: null,
      mainPage: page
    })
  },

  setMainPage: (page) => set({ activeSoftwareId: null, mainPage: page }),

  setSoftwarePage: (page, filters) =>
    set((state) => ({
      softwarePage: page,
      pageFilters: filters
        ? {
            ...state.pageFilters,
            [page]: { ...(state.pageFilters[page] || {}), ...filters }
          }
        : state.pageFilters
    })),

  setPageFilter: (page, key, value) =>
    set((state) => ({
      pageFilters: {
        ...state.pageFilters,
        [page]: { ...(state.pageFilters[page] || {}), [key]: value }
      }
    })),

  openResourceAt: (path, line) =>
    set({
      softwarePage: 'resources',
      pendingResourceTarget: { path, line, nonce: Date.now() }
    }),

  clearPendingResourceTarget: () => set({ pendingResourceTarget: null }),

  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),

  setCustomPages: (softwareId, pages) =>
    set((state) => ({
      customPagesBySoftware: { ...state.customPagesBySoftware, [softwareId]: pages }
    })),

  bumpCustomPageRevision: () =>
    set((state) => ({ customPageRevision: state.customPageRevision + 1 })),

  setDirtyCount: (count) => set({ dirtyCount: count }),

  getCallOptions: () => {
    const state = get()
    return {
      serverUrl: state.serverUrl,
      token: state.token,
      onUnauthorized: () => {
        if (get().connected) {
          get().openReauth()
        }
      }
    }
  }
}))

export function selectEffectiveDark(state: Pick<AppState, 'preferences' | 'systemDark'>): boolean {
  const pref: ThemePreference = state.preferences.theme
  if (pref === 'dark') return true
  if (pref === 'light') return false
  return state.systemDark
}

export function selectDensity(state: Pick<AppState, 'preferences'>): DensityPreference {
  return state.preferences.density
}
