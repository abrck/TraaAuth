import { getHost } from '@/host'
import {
  ApiError,
  authLogout,
  authMe,
  fetchLoginDescriptor,
  hasSavedCredentialFor,
  listSoftware,
  normalizeServerUrl,
  serverAccountKey
} from '@/lib/api'
import {
  authenticateAndListSoftware,
  loadAccountCredentials,
  removeAccountCredentials,
  saveAccountCredentials
} from '@/lib/accountAuth'
import type { SavedServer } from '@shared/types'
import {
  DEFAULT_SOFTWARE_PAGE,
  type SessionActions,
  type StoreGet,
  type StoreSet
} from './types'

export function createSessionActions(set: StoreSet, get: StoreGet): SessionActions {
  return {
    bootstrap: async () => {
      const host = getHost()
      const [prefs, info, canRemember, savedUrls] = await Promise.all([
        host.preferences.load(),
        host.getStartupInfo(),
        host.credentials.canStore(),
        host.credentials.listKeys()
      ])

      const baseState = {
        initialized: true,
        isWebMode: !host.isDesktop,
        preferences: prefs,
        platform: info.platform,
        appVersion: info.version,
        startupServerUrl: info.startupServerUrl,
        systemDark: info.systemDark,
        canRememberCreds: canRemember,
        savedCredentialKeys: savedUrls
      }

      if (host.isDesktop) {
        const argUrl = normalizeServerUrl(info.startupServerUrl || '')
        const lastAccount = prefs.lastAccountKey
          ? prefs.servers.find((s) => serverAccountKey(s.url, s.username) === prefs.lastAccountKey)
          : undefined
        const argAccount = argUrl
          ? (lastAccount && normalizeServerUrl(lastAccount.url) === argUrl
              ? lastAccount
              : undefined) || prefs.servers.find((s) => normalizeServerUrl(s.url) === argUrl)
          : undefined
        const targetAccount = argUrl ? argAccount : lastAccount || prefs.servers[0]
        const targetUrl = argUrl || normalizeServerUrl(targetAccount?.url || '')
        const targetUsername = targetAccount?.username

        if (
          prefs.autoLogin &&
          targetUrl &&
          hasSavedCredentialFor(savedUrls, targetUrl, targetUsername)
        ) {
          try {
            const cred = await loadAccountCredentials(targetUrl, targetUsername)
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
              set({
                ...baseState,
                autoLoginError: null,
                connected: true,
                serverUrl: targetUrl,
                serverDisplayName: existingServer?.name || desc.brand || 'TraaAuth',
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
            set({
              ...baseState,
              autoLoginError: err instanceof ApiError ? err.message : '自动登录失败，请重新登录'
            })
            return
          }
        }

        set({ ...baseState, autoLoginError: null })
        return
      }

      // 浏览器 WebUI 模式：同源读取品牌、初始化状态与现有会话 Cookie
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
            ...baseState,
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

      set({ ...baseState, brand, webNeedsSetup })
    },

    clearAutoLoginError: () => set({ autoLoginError: null }),

    setSystemDark: (dark) => set({ systemDark: dark }),

    setBrand: (brand) => set({ brand }),

    updatePreferences: async (patch) => {
      const next = { ...get().preferences, ...patch }
      set({ preferences: next })
      await getHost().preferences.save(next)
    },

    saveServerRecord: async (server, cred, previousKey) => {
      const host = getHost()
      const normalized = normalizeServerUrl(server.url)
      const nextUser = server.username?.trim() || cred?.username?.trim() || undefined
      const nextKey = serverAccountKey(normalized, nextUser)
      const prevKey = previousKey || null

      if (prevKey && prevKey !== nextKey) {
        await host.credentials.remove(prevKey)
      }
      if (cred && cred.username && cred.password && get().canRememberCreds) {
        await saveAccountCredentials(normalized, cred)
      } else if (cred === null) {
        await removeAccountCredentials(normalized, nextUser)
      }
      const savedCredentialKeys = await host.credentials.listKeys()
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
      set({ savedCredentialKeys })
      await get().updatePreferences({
        servers: [merged, ...others]
      })
    },

    removeSavedServer: async (url, username) => {
      const host = getHost()
      const normalized = normalizeServerUrl(url)
      const targetKey = serverAccountKey(normalized, username)
      await removeAccountCredentials(normalized, username)
      const savedCredentialKeys = await host.credentials.listKeys()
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
      set({ savedCredentialKeys })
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
      await removeAccountCredentials(url, username)
      const savedCredentialKeys = await getHost().credentials.listKeys()
      set({ savedCredentialKeys })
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
      const host = getHost()
      const webMode = get().isWebMode
      const normalized = webMode ? '' : normalizeServerUrl(serverUrl)
      if (!webMode && saveCreds && get().canRememberCreds) {
        await saveAccountCredentials(normalized, saveCreds)
      }
      const savedCredentialKeys = webMode ? [] : await host.credentials.listKeys()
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
        savedCredentialKeys,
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
        const hasSaved = hasSavedCredentialFor(savedCredentialKeys, normalized, user.username)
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
        await saveAccountCredentials(serverUrl, saveCreds)
      }
      const savedCredentialKeys = isWebMode ? [] : await getHost().credentials.listKeys()
      set({ sessionToken: token, currentUser: user, reauthOpen: false, savedCredentialKeys })
    },

    getCallOptions: () => ({
      serverUrl: get().serverUrl,
      token: get().sessionToken,
      onUnauthorized: () => get().openReauth()
    })
  }
}
