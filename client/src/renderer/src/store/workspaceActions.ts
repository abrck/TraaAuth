import { listSoftware } from '@/lib/api'
import {
  canSeeSoftwarePage,
  DEFAULT_SOFTWARE_PAGE,
  pruneNavHistory,
  pushNavEntry,
  serverScopeKey,
  type SoftwarePageId,
  type StoreGet,
  type StoreSet,
  type WorkspaceActions
} from './types'

export function createWorkspaceActions(set: StoreSet, get: StoreGet): WorkspaceActions {
  return {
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

    refreshApps: async () => {
      const apps = await listSoftware(get().getCallOptions())
      const activeId = get().activeSoftwareId
      const stillExists = activeId ? apps.some((a) => a.id === activeId) : false
      const validIds = new Set(apps.map((a) => a.id))
      set((state) => {
        const nextActiveId =
          activeId && !stillExists
            ? apps[0]?.id ?? null
            : state.activeSoftwareId || apps[0]?.id || null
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
      set((state) => {
        const nextApps = state.apps.map((item) => (item.id === app.id ? app : item))
        let nextPage = state.softwarePage
        if (state.activeSoftwareId === app.id && state.softwarePage.startsWith('page:')) {
          const pages = state.softwarePagesBySoftware[app.id] || []
          const cur = pages.find((p) => p.id === state.softwarePage)
          if (cur && !canSeeSoftwarePage(state.currentUser, cur.perm, cur.requires, app)) {
            nextPage = DEFAULT_SOFTWARE_PAGE
          }
        }
        return {
          apps: nextApps,
          softwarePage: nextPage
        }
      })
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
      const state = get()
      const sw = state.apps.find((a) => a.id === id) || null
      const cachedPages = state.softwarePagesBySoftware[id] || []
      const visiblePages = cachedPages.filter((p) =>
        canSeeSoftwarePage(state.currentUser, p.perm, p.requires, sw)
      )
      let defaultTarget: SoftwarePageId = visiblePages[0]?.id || DEFAULT_SOFTWARE_PAGE
      if (page) {
        if (!page.startsWith('page:')) {
          defaultTarget = page
        } else {
          const matched = cachedPages.find((p) => p.id === page)
          if (!matched || canSeeSoftwarePage(state.currentUser, matched.perm, matched.requires, sw)) {
            defaultTarget = page
          }
        }
      }
      set((s) => ({
        activeSoftwareId: id,
        softwarePage: defaultTarget,
        expandedSoftwareIds: s.expandedSoftwareIds.includes(id)
          ? s.expandedSoftwareIds
          : [...s.expandedSoftwareIds, id],
        pageFilters: {},
        ...pushNavEntry(s.navHistory, s.navIndex, {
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
      const { navHistory, navIndex, apps, softwarePagesBySoftware, currentUser } = get()
      for (let i = navIndex - 1; i >= 0; i--) {
        const target = navHistory[i]
        if (!target) continue
        if (target.activeSoftwareId && target.softwarePage.startsWith('page:')) {
          const sw = apps.find((a) => a.id === target.activeSoftwareId) || null
          const meta = (softwarePagesBySoftware[target.activeSoftwareId] || []).find(
            (p) => p.id === target.softwarePage
          )
          if (meta && !canSeeSoftwarePage(currentUser, meta.perm, meta.requires, sw)) {
            continue
          }
        }
        set((state) => ({
          navIndex: i,
          activeSoftwareId: target.activeSoftwareId,
          softwarePage: target.softwarePage,
          expandedSoftwareIds:
            target.activeSoftwareId && !state.expandedSoftwareIds.includes(target.activeSoftwareId)
              ? [...state.expandedSoftwareIds, target.activeSoftwareId]
              : state.expandedSoftwareIds
        }))
        return
      }
    },

    navigateForward: () => {
      const { navHistory, navIndex, apps, softwarePagesBySoftware, currentUser } = get()
      for (let i = navIndex + 1; i < navHistory.length; i++) {
        const target = navHistory[i]
        if (!target) continue
        if (target.activeSoftwareId && target.softwarePage.startsWith('page:')) {
          const sw = apps.find((a) => a.id === target.activeSoftwareId) || null
          const meta = (softwarePagesBySoftware[target.activeSoftwareId] || []).find(
            (p) => p.id === target.softwarePage
          )
          if (meta && !canSeeSoftwarePage(currentUser, meta.perm, meta.requires, sw)) {
            continue
          }
        }
        set((state) => ({
          navIndex: i,
          activeSoftwareId: target.activeSoftwareId,
          softwarePage: target.softwarePage,
          expandedSoftwareIds:
            target.activeSoftwareId && !state.expandedSoftwareIds.includes(target.activeSoftwareId)
              ? [...state.expandedSoftwareIds, target.activeSoftwareId]
              : state.expandedSoftwareIds
        }))
        return
      }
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

    cancelGuardedAction: () => set({ pendingGuardedAction: null })
  }
}
