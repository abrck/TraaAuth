import { create } from 'zustand'
import type {
  AdminUser,
  HostPreferences,
  PermissionCapability,
  SavedCredentials,
  SavedServer,
  SoftwarePageMeta,
  SoftwareSummary
} from '@shared/types'
import {
  ApiError,
  authLogout,
  authMe,
  canStoreCredentials,
  deleteServerCredentials,
  fetchLoginDescriptor,
  hasSavedCredentialFor,
  isDesktopHost,
  listSavedCredentialUrls,
  listSoftware,
  loadHostPreferences,
  loadSavedCredentials,
  normalizeServerUrl,
  saveHostPreferences,
  saveServerCredentials,
  serverAccountKey,
  type ManageCallOptions
} from '@/lib/api'
import { authenticateAndListSoftware } from '@/lib/accountAuth'

export type SettingsTabId =
  | 'general'
  | 'account'
  | 'members'
  | 'servers'
  | 'logs'
  | 'schema'
  | 'about'

export type SoftwarePageId = 'resources' | 'data' | 'diagnostics' | `page:${string}`

const DEFAULT_SOFTWARE_PAGE = 'page:overview' as const

export function hasPermission(
  user: AdminUser | null | undefined,
  cap: PermissionCapability
): boolean {
  if (!user) return false
  if (user.role === 'owner') return true
  return Boolean(user.permissions?.[cap])
}

export function canSeeSoftwarePage(
  user: AdminUser | null | undefined,
  perm?: PermissionCapability | 'licenses_or_sessions'
): boolean {
  if (!perm) return true
  if (perm === 'licenses_or_sessions') {
    return hasPermission(user, 'licenses') || hasPermission(user, 'sessions')
  }
  return hasPermission(user, perm)
}

export function isOwnerUser(user: AdminUser | null | undefined): boolean {
  return user?.role === 'owner'
}

interface PendingResourceTarget {
  path: string
  line?: number
  nonce: number
}

interface NavEntry {
  activeSoftwareId: string | null
  softwarePage: SoftwarePageId
}

const MAX_NAV_HISTORY = 50

function isSameNavEntry(a: NavEntry, b: NavEntry): boolean {
  return a.activeSoftwareId === b.activeSoftwareId && a.softwarePage === b.softwarePage
}

function pushNavEntry(
  history: NavEntry[],
  index: number,
  next: NavEntry
): { navHistory: NavEntry[]; navIndex: number } {
  const current = index >= 0 && index < history.length ? history[index] : null
  if (current && isSameNavEntry(current, next)) {
    return { navHistory: history, navIndex: index }
  }
  const sliced = history.slice(0, index + 1)
  sliced.push(next)
  if (sliced.length > MAX_NAV_HISTORY) {
    sliced.shift()
  }
  return { navHistory: sliced, navIndex: sliced.length - 1 }
}

function pruneNavHistory(
  history: NavEntry[],
  index: number,
  validIds: Set<string>,
  fallback: NavEntry
): { navHistory: NavEntry[]; navIndex: number } {
  const kept: NavEntry[] = []
  let nextIndex = -1
  for (let i = 0; i < history.length; i++) {
    const item = history[i]
    if (item.activeSoftwareId !== null && !validIds.has(item.activeSoftwareId)) {
      continue
    }
    if (kept.length > 0 && isSameNavEntry(kept[kept.length - 1], item)) {
      if (i <= index) nextIndex = kept.length - 1
      continue
    }
    kept.push(item)
    if (i <= index) nextIndex = kept.length - 1
  }
  if (kept.length === 0) {
    return { navHistory: [fallback], navIndex: 0 }
  }
  return { navHistory: kept, navIndex: Math.max(0, nextIndex) }
}

interface AppState {
  // 运行模式与宿主状态
  initialized: boolean
  isWebMode: boolean
  platform: string
  appVersion: string
  startupServerUrl: string | null
  systemDark: boolean
  canRememberCreds: boolean
  savedCredUrls: string[]
  preferences: HostPreferences

  // Web 模式或当前登录服务器状态
  webNeedsSetup: boolean
  autoLoginError: string | null
  connected: boolean
  serverUrl: string
  serverDisplayName: string
  brand: string
  sessionToken: string
  currentUser: AdminUser | null
  reauthOpen: boolean

  // 导航与树形工作台状态
  apps: SoftwareSummary[]
  activeSoftwareId: string | null
  expandedSoftwareIds: string[]
  softwarePage: SoftwarePageId
  navHistory: NavEntry[]
  navIndex: number
  pageFilters: Record<string, Record<string, string>>
  pendingResourceTarget: PendingResourceTarget | null
  commandPaletteOpen: boolean
  settingsDialogOpen: boolean
  settingsTab: SettingsTabId

  // 每个软件从 /resources/<id>/ui/pages/ 发现的可编辑页面
  softwarePagesBySoftware: Record<string, SoftwarePageMeta[]>
  softwarePagesLoaded: Record<string, boolean>
  uiSourcesRevision: number

  // 未保存草稿拦截
  dirtyCount: number
  pendingGuardedAction: { label: string; run: () => void } | null

  // 动作
  bootstrap: () => Promise<void>
  clearAutoLoginError: () => void
  setSystemDark: (dark: boolean) => void
  updatePreferences: (patch: Partial<HostPreferences>) => Promise<void>
  saveServerRecord: (
    server: SavedServer,
    cred?: SavedCredentials | null,
    previousKey?: string
  ) => Promise<void>
  removeSavedServer: (url: string, username?: string) => Promise<void>
  forgetServerCredentials: (url: string, username?: string) => Promise<void>
  toggleSoftwarePin: (serverUrl: string, softwareId: string) => Promise<void>
  recordSoftwareOpened: (serverUrl: string, softwareId: string) => Promise<void>
  completeLogin: (params: {
    serverUrl: string
    serverName?: string
    token: string
    user: AdminUser
    brand: string
    apps: SoftwareSummary[]
    saveCreds?: SavedCredentials | null
  }) => Promise<void>
  disconnect: () => void
  openReauth: () => void
  completeReauth: (token: string, user: AdminUser, saveCreds?: SavedCredentials | null) => Promise<void>
  refreshApps: () => Promise<SoftwareSummary[]>
  updateAppSummary: (app: SoftwareSummary) => void
  removeAppSummary: (id: string) => void
  enterSoftware: (id: string, page?: SoftwarePageId) => void
  toggleSoftwareExpanded: (id: string) => void
  setSoftwarePage: (page: SoftwarePageId, filters?: Record<string, string>) => void
  navigateBack: () => void
  navigateForward: () => void
  setPageFilter: (page: string, key: string, value: string) => void
  openResourceAt: (path: string, line?: number) => void
  clearPendingResourceTarget: () => void
  setCommandPaletteOpen: (open: boolean) => void
  openSettings: (tab?: SettingsTabId) => void
  closeSettings: () => void
  setSoftwarePages: (softwareId: string, pages: SoftwarePageMeta[]) => void
  bumpUiSourcesRevision: () => void
  setDirtyCount: (count: number) => void
  runWithDraftGuard: (label: string, action: () => void) => void
  confirmGuardedAction: () => void
  cancelGuardedAction: () => void
  getCallOptions: () => ManageCallOptions
}

export function serverScopeKey(serverUrl: string): string {
  return serverUrl ? normalizeServerUrl(serverUrl) : '__origin__'
}

export const useAppStore = create<AppState>((set, get) => ({
  initialized: false,
  isWebMode: !isDesktopHost(),
  platform: isDesktopHost() ? 'win32' : 'web',
  appVersion: '0.3.0',
  startupServerUrl: null,
  systemDark:
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  canRememberCreds: false,
  savedCredUrls: [],
  preferences: {
    servers: [],
    autoLogin: false,
    theme: 'system',
    sidebarCollapsed: false,
    pinnedSoftware: {},
    softwareLastOpened: {}
  },

  webNeedsSetup: false,
  autoLoginError: null,
  connected: false,
  serverUrl: '',
  serverDisplayName: '',
  brand: 'TraaAuth',
  sessionToken: '',
  currentUser: null,
  reauthOpen: false,

  apps: [],
  activeSoftwareId: null,
  expandedSoftwareIds: [],
  softwarePage: DEFAULT_SOFTWARE_PAGE,
  navHistory: [],
  navIndex: -1,
  pageFilters: {},
  pendingResourceTarget: null,
  commandPaletteOpen: false,
  settingsDialogOpen: false,
  settingsTab: 'general',

  softwarePagesBySoftware: {},
  softwarePagesLoaded: {},
  uiSourcesRevision: 0,
  dirtyCount: 0,
  pendingGuardedAction: null,

  bootstrap: async () => {
    const webMode = !isDesktopHost()
    if (!webMode && window.traaHost) {
      const [prefs, info, canRemember, savedUrls] = await Promise.all([
        loadHostPreferences(),
        window.traaHost.getStartupInfo(),
        canStoreCredentials(),
        listSavedCredentialUrls()
      ])

      const argUrl = normalizeServerUrl(info.startupServerUrl || '')
      const lastAccount = prefs.lastAccountKey
        ? prefs.servers.find((s) => serverAccountKey(s.url, s.username) === prefs.lastAccountKey)
        : undefined
      const argAccount = argUrl
        ? (lastAccount && normalizeServerUrl(lastAccount.url) === argUrl ? lastAccount : undefined) ||
          prefs.servers.find((s) => normalizeServerUrl(s.url) === argUrl)
        : undefined
      const targetAccount = argUrl ? argAccount : (lastAccount || prefs.servers[0])
      const targetUrl = argUrl || normalizeServerUrl(targetAccount?.url || '')
      const targetUsername = targetAccount?.username

      if (
        prefs.autoLogin &&
        targetUrl &&
        hasSavedCredentialFor(savedUrls, targetUrl, targetUsername)
      ) {
        try {
          const cred = await loadSavedCredentials(targetUrl, targetUsername)
          if (cred) {
            const { desc, session, apps } = await authenticateAndListSoftware(
              targetUrl,
              cred.username,
              cred.password
            )
            const existingServer = prefs.servers.find(
              (s) =>
                serverAccountKey(s.url, s.username) ===
                serverAccountKey(targetUrl, session.user.username)
            )
            const firstId = apps[0]?.id ?? null
            const displayName = existingServer?.name || desc.brand || 'TraaAuth'
            set({
              initialized: true,
              isWebMode: false,
              preferences: prefs,
              platform: info.platform,
              appVersion: info.version,
              startupServerUrl: info.startupServerUrl,
              systemDark: info.systemDark,
              canRememberCreds: canRemember,
              savedCredUrls: savedUrls,
              autoLoginError: null,
              connected: true,
              serverUrl: targetUrl,
              serverDisplayName: displayName,
              brand: desc.brand || 'TraaAuth',
              sessionToken: session.token,
              currentUser: session.user,
              apps,
              activeSoftwareId: firstId,
              expandedSoftwareIds: firstId ? [firstId] : [],
              softwarePage: DEFAULT_SOFTWARE_PAGE,
              navHistory: firstId
                ? [{ activeSoftwareId: firstId, softwarePage: DEFAULT_SOFTWARE_PAGE }]
                : [],
              navIndex: firstId ? 0 : -1
            })
            void get().saveServerRecord({
              url: targetUrl,
              name: existingServer?.name,
              brand: desc.brand || 'TraaAuth',
              username: session.user.username,
              lastConnectedAt: Date.now()
            })
            if (firstId) {
              void get().recordSoftwareOpened(targetUrl, firstId)
            }
            return
          }
        } catch (err) {
          const msg = err instanceof ApiError ? err.message : '自动登录失败，请重新登录'
          set({
            initialized: true,
            isWebMode: false,
            preferences: prefs,
            platform: info.platform,
            appVersion: info.version,
            startupServerUrl: info.startupServerUrl,
            systemDark: info.systemDark,
            canRememberCreds: canRemember,
            savedCredUrls: savedUrls,
            autoLoginError: msg
          })
          return
        }
      }

      set({
        initialized: true,
        isWebMode: false,
        preferences: prefs,
        platform: info.platform,
        appVersion: info.version,
        startupServerUrl: info.startupServerUrl,
        systemDark: info.systemDark,
        canRememberCreds: canRemember,
        savedCredUrls: savedUrls,
        autoLoginError: null
      })
      return
    }

    // 浏览器 WebUI 模式：同源读取品牌、初始化状态与现有会话 Cookie
    const prefs = await loadHostPreferences()
    const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
    let brand = 'TraaAuth'
    let webNeedsSetup = false
    try {
      const desc = await fetchLoginDescriptor('')
      brand = desc.brand || 'TraaAuth'
      webNeedsSetup = Boolean(desc.needs_setup)
    } catch {
      // 忽略首次加载错误
    }

    if (!webNeedsSetup) {
      try {
        const me = await authMe('')
        const apps = await listSoftware({ serverUrl: '' })
        const firstId = apps[0]?.id ?? null
        set({
          initialized: true,
          isWebMode: true,
          platform: 'web',
          preferences: prefs,
          systemDark,
          brand,
          webNeedsSetup: false,
          connected: true,
          serverUrl: '',
          serverDisplayName: brand,
          sessionToken: '',
          currentUser: me.user,
          apps,
          activeSoftwareId: firstId,
          expandedSoftwareIds: firstId ? [firstId] : [],
          softwarePage: DEFAULT_SOFTWARE_PAGE,
          navHistory: firstId
            ? [{ activeSoftwareId: firstId, softwarePage: DEFAULT_SOFTWARE_PAGE }]
            : [],
          navIndex: firstId ? 0 : -1
        })
        return
      } catch {
        // 未登录，停留在 Web 登录页
      }
    }

    set({
      initialized: true,
      isWebMode: true,
      platform: 'web',
      preferences: prefs,
      systemDark,
      brand,
      webNeedsSetup
    })
  },

  clearAutoLoginError: () => set({ autoLoginError: null }),

  setSystemDark: (dark) => set({ systemDark: dark }),

  updatePreferences: async (patch) => {
    const next = { ...get().preferences, ...patch }
    set({ preferences: next })
    await saveHostPreferences(next)
  },

  saveServerRecord: async (server, cred, previousKey) => {
    const normalized = normalizeServerUrl(server.url)
    const nextUser = server.username?.trim() || cred?.username?.trim() || undefined
    const nextKey = serverAccountKey(normalized, nextUser)
    const prevKey = previousKey || null

    if (prevKey && prevKey !== nextKey) {
      const [prevUrlPart, prevUserPart] = prevKey.split('::')
      await deleteServerCredentials(prevUrlPart, prevUserPart)
    }
    if (cred && cred.username && cred.password && get().canRememberCreds) {
      await saveServerCredentials(normalized, cred)
    } else if (cred === null) {
      await deleteServerCredentials(normalized, nextUser)
    }
    const savedCredUrls = await listSavedCredentialUrls()
    const current = get().preferences.servers
    const existing = current.find(
      (s) => serverAccountKey(s.url, s.username) === (prevKey || nextKey)
    )
    const merged: SavedServer = {
      ...existing,
      ...server,
      url: normalized,
      name: server.name?.trim() || existing?.name,
      username: nextUser || existing?.username,
      lastConnectedAt: server.lastConnectedAt ?? existing?.lastConnectedAt
    }
    const others = current.filter((s) => {
      const k = serverAccountKey(s.url, s.username)
      return k !== nextKey && k !== prevKey
    })
    set({ savedCredUrls })
    await get().updatePreferences({
      servers: [merged, ...others]
    })
  },

  removeSavedServer: async (url, username) => {
    const normalized = normalizeServerUrl(url)
    const targetKey = serverAccountKey(normalized, username)
    await deleteServerCredentials(normalized, username)
    const savedCredUrls = await listSavedCredentialUrls()
    const filtered = get().preferences.servers.filter(
      (s) => serverAccountKey(s.url, s.username) !== targetKey
    )
    const stillHasUrl = filtered.some((s) => normalizeServerUrl(s.url) === normalized)
    const pinnedSoftware = { ...(get().preferences.pinnedSoftware || {}) }
    const softwareLastOpened = { ...(get().preferences.softwareLastOpened || {}) }
    if (!stillHasUrl) {
      delete pinnedSoftware[normalized]
      delete softwareLastOpened[normalized]
    }
    const wasLast = get().preferences.lastAccountKey === targetKey
    const nextFallback = filtered[0]
    set({ savedCredUrls })
    await get().updatePreferences({
      servers: filtered,
      lastAccountKey: wasLast
        ? nextFallback
          ? serverAccountKey(nextFallback.url, nextFallback.username)
          : undefined
        : get().preferences.lastAccountKey,
      pinnedSoftware,
      softwareLastOpened
    })
  },

  forgetServerCredentials: async (url, username) => {
    const normalized = normalizeServerUrl(url)
    await deleteServerCredentials(normalized, username)
    const savedCredUrls = await listSavedCredentialUrls()
    set({ savedCredUrls })
  },

  toggleSoftwarePin: async (serverUrl, softwareId) => {
    const key = serverScopeKey(serverUrl)
    const map = { ...(get().preferences.pinnedSoftware || {}) }
    const current = map[key] || []
    map[key] = current.includes(softwareId)
      ? current.filter((id) => id !== softwareId)
      : [softwareId, ...current]
    await get().updatePreferences({ pinnedSoftware: map })
  },

  recordSoftwareOpened: async (serverUrl, softwareId) => {
    const key = serverScopeKey(serverUrl)
    const map = { ...(get().preferences.softwareLastOpened || {}) }
    map[key] = { ...(map[key] || {}), [softwareId]: Date.now() }
    await get().updatePreferences({ softwareLastOpened: map })
  },

  completeLogin: async ({
    serverUrl,
    serverName,
    token,
    user,
    brand,
    apps,
    saveCreds
  }) => {
    const webMode = get().isWebMode
    const normalized = webMode ? '' : normalizeServerUrl(serverUrl)
    if (!webMode && saveCreds && get().canRememberCreds) {
      await saveServerCredentials(normalized, saveCreds)
    }
    const savedCredUrls = webMode ? [] : await listSavedCredentialUrls()
    const targetSoftwareId = apps[0]?.id ?? null

    const acctKey = webMode ? '' : serverAccountKey(normalized, user.username)
    const existingServer = !webMode
      ? get().preferences.servers.find((s) => serverAccountKey(s.url, s.username) === acctKey)
      : undefined
    const displayName = serverName?.trim() || existingServer?.name || brand || 'TraaAuth'

    set({
      connected: true,
      webNeedsSetup: false,
      autoLoginError: null,
      serverUrl: normalized,
      serverDisplayName: displayName,
      sessionToken: token,
      currentUser: user,
      brand: brand || 'TraaAuth',
      apps,
      savedCredUrls,
      activeSoftwareId: targetSoftwareId,
      expandedSoftwareIds: targetSoftwareId ? [targetSoftwareId] : [],
      softwarePage: DEFAULT_SOFTWARE_PAGE,
      navHistory: targetSoftwareId
        ? [{ activeSoftwareId: targetSoftwareId, softwarePage: DEFAULT_SOFTWARE_PAGE }]
        : [],
      navIndex: targetSoftwareId ? 0 : -1,
      pageFilters: {},
      softwarePagesBySoftware: {},
      softwarePagesLoaded: {},
      reauthOpen: false,
      settingsDialogOpen: false,
      dirtyCount: 0
    })

    if (!webMode && normalized) {
      const hasSaved = hasSavedCredentialFor(savedCredUrls, normalized, user.username)
      await get().saveServerRecord({
        url: normalized,
        name: existingServer?.name || serverName,
        brand: brand || 'TraaAuth',
        username: user.username,
        lastConnectedAt: Date.now()
      })
      await get().updatePreferences({
        lastAccountKey: acctKey,
        autoLogin: hasSaved
      })
    }
    if (targetSoftwareId) {
      await get().recordSoftwareOpened(normalized, targetSoftwareId)
    }
  },

  disconnect: () => {
    const { isWebMode, serverUrl, sessionToken } = get()
    void authLogout(serverUrl, sessionToken)
    if (!isWebMode) {
      void get().updatePreferences({ autoLogin: false })
    }
    set({
      connected: false,
      autoLoginError: null,
      sessionToken: '',
      currentUser: null,
      apps: [],
      activeSoftwareId: null,
      expandedSoftwareIds: [],
      softwarePage: DEFAULT_SOFTWARE_PAGE,
      navHistory: [],
      navIndex: -1,
      pageFilters: {},
      softwarePagesBySoftware: {},
      softwarePagesLoaded: {},
      reauthOpen: false,
      settingsDialogOpen: false,
      dirtyCount: 0
    })
  },

  openReauth: () => set({ reauthOpen: true }),

  completeReauth: async (token, user, saveCreds) => {
    const { serverUrl, isWebMode, canRememberCreds } = get()
    if (!isWebMode && saveCreds && canRememberCreds) {
      await saveServerCredentials(serverUrl, saveCreds)
    }
    const savedCredUrls = isWebMode ? [] : await listSavedCredentialUrls()
    set({ sessionToken: token, currentUser: user, reauthOpen: false, savedCredUrls })
  },

  refreshApps: async () => {
    const apps = await listSoftware(get().getCallOptions())
    const activeId = get().activeSoftwareId
    const stillExists = activeId ? apps.some((a) => a.id === activeId) : false
    const validIds = new Set(apps.map((a) => a.id))
    set((state) => {
      const nextActiveId =
        activeId && !stillExists ? apps[0]?.id ?? null : state.activeSoftwareId || apps[0]?.id || null
      const pruned = pruneNavHistory(state.navHistory, state.navIndex, validIds, {
        activeSoftwareId: nextActiveId,
        softwarePage: state.softwarePage
      })
      return {
        apps,
        activeSoftwareId: nextActiveId,
        ...pruned
      }
    })
    return apps
  },

  updateAppSummary: (app) => {
    set((state) => ({
      apps: state.apps.map((item) => (item.id === app.id ? app : item))
    }))
  },

  removeAppSummary: (id) => {
    set((state) => {
      const nextApps = state.apps.filter((item) => item.id !== id)
      const nextActiveId =
        state.activeSoftwareId === id ? nextApps[0]?.id ?? null : state.activeSoftwareId
      const pruned = pruneNavHistory(
        state.navHistory,
        state.navIndex,
        new Set(nextApps.map((a) => a.id)),
        {
          activeSoftwareId: nextActiveId,
          softwarePage: DEFAULT_SOFTWARE_PAGE
        }
      )
      return {
        apps: nextApps,
        expandedSoftwareIds: state.expandedSoftwareIds.filter((x) => x !== id),
        activeSoftwareId: nextActiveId,
        softwarePage: state.activeSoftwareId === id ? DEFAULT_SOFTWARE_PAGE : state.softwarePage,
        softwarePagesBySoftware: Object.fromEntries(
          Object.entries(state.softwarePagesBySoftware).filter(([key]) => key !== id)
        ),
        softwarePagesLoaded: Object.fromEntries(
          Object.entries(state.softwarePagesLoaded).filter(([key]) => key !== id)
        ),
        ...pruned
      }
    })
  },

  enterSoftware: (id, page) => {
    const cachedPages = get().softwarePagesBySoftware[id] || []
    const defaultTarget: SoftwarePageId =
      page || cachedPages[0]?.id || DEFAULT_SOFTWARE_PAGE
    set((state) => ({
      activeSoftwareId: id,
      softwarePage: defaultTarget,
      expandedSoftwareIds: state.expandedSoftwareIds.includes(id)
        ? state.expandedSoftwareIds
        : [...state.expandedSoftwareIds, id],
      pageFilters: {},
      ...pushNavEntry(state.navHistory, state.navIndex, {
        activeSoftwareId: id,
        softwarePage: defaultTarget
      })
    }))
    void get().recordSoftwareOpened(get().serverUrl, id)
  },

  toggleSoftwareExpanded: (id) => {
    set((state) => ({
      expandedSoftwareIds: state.expandedSoftwareIds.includes(id)
        ? state.expandedSoftwareIds.filter((x) => x !== id)
        : [...state.expandedSoftwareIds, id]
    }))
  },

  setSoftwarePage: (page, filters) =>
    set((state) => ({
      softwarePage: page,
      pageFilters: filters
        ? {
            ...state.pageFilters,
            [page]: { ...(state.pageFilters[page] || {}), ...filters }
          }
        : state.pageFilters,
      ...pushNavEntry(state.navHistory, state.navIndex, {
        activeSoftwareId: state.activeSoftwareId,
        softwarePage: page
      })
    })),

  navigateBack: () => {
    const { navHistory, navIndex } = get()
    if (navIndex <= 0) return
    const target = navHistory[navIndex - 1]
    if (!target) return
    set((state) => ({
      navIndex: navIndex - 1,
      activeSoftwareId: target.activeSoftwareId,
      softwarePage: target.softwarePage,
      expandedSoftwareIds:
        target.activeSoftwareId && !state.expandedSoftwareIds.includes(target.activeSoftwareId)
          ? [...state.expandedSoftwareIds, target.activeSoftwareId]
          : state.expandedSoftwareIds
    }))
  },

  navigateForward: () => {
    const { navHistory, navIndex } = get()
    if (navIndex < 0 || navIndex >= navHistory.length - 1) return
    const target = navHistory[navIndex + 1]
    if (!target) return
    set((state) => ({
      navIndex: navIndex + 1,
      activeSoftwareId: target.activeSoftwareId,
      softwarePage: target.softwarePage,
      expandedSoftwareIds:
        target.activeSoftwareId && !state.expandedSoftwareIds.includes(target.activeSoftwareId)
          ? [...state.expandedSoftwareIds, target.activeSoftwareId]
          : state.expandedSoftwareIds
    }))
  },

  setPageFilter: (page, key, value) =>
    set((state) => ({
      pageFilters: {
        ...state.pageFilters,
        [page]: { ...(state.pageFilters[page] || {}), [key]: value }
      }
    })),

  openResourceAt: (path, line) =>
    set((state) => ({
      softwarePage: 'resources',
      pendingResourceTarget: { path, line, nonce: Date.now() },
      ...pushNavEntry(state.navHistory, state.navIndex, {
        activeSoftwareId: state.activeSoftwareId,
        softwarePage: 'resources'
      })
    })),

  clearPendingResourceTarget: () => set({ pendingResourceTarget: null }),

  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),

  openSettings: (tab = 'general') => set({ settingsDialogOpen: true, settingsTab: tab }),

  closeSettings: () => set({ settingsDialogOpen: false }),

  setSoftwarePages: (softwareId, pages) =>
    set((state) => ({
      softwarePagesBySoftware: { ...state.softwarePagesBySoftware, [softwareId]: pages },
      softwarePagesLoaded: { ...state.softwarePagesLoaded, [softwareId]: true }
    })),

  bumpUiSourcesRevision: () =>
    set((state) => ({ uiSourcesRevision: state.uiSourcesRevision + 1 })),

  setDirtyCount: (count) => set({ dirtyCount: count }),

  runWithDraftGuard: (label, action) => {
    if (get().dirtyCount > 0) {
      set({ pendingGuardedAction: { label, run: action } })
      return
    }
    action()
  },

  confirmGuardedAction: () => {
    const pending = get().pendingGuardedAction
    set({ pendingGuardedAction: null, dirtyCount: 0 })
    pending?.run()
  },

  cancelGuardedAction: () => set({ pendingGuardedAction: null }),

  getCallOptions: () => ({
    serverUrl: get().serverUrl,
    token: get().sessionToken,
    onUnauthorized: () => get().openReauth()
  })
}))

export function selectEffectiveDark(state: AppState): boolean {
  if (state.preferences.theme === 'dark') return true
  if (state.preferences.theme === 'light') return false
  return state.systemDark
}
