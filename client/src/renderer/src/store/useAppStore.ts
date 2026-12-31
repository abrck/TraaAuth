import { create } from 'zustand'
import { getHost } from '@/host'
import { createSessionActions } from './sessionActions'
import {
  DEFAULT_SOFTWARE_PAGE,
  type AppDataState,
  type AppState
} from './types'
import { createWorkspaceActions } from './workspaceActions'

const initialHost = getHost()

const initialState: AppDataState = {
  initialized: false,
  isWebMode: !initialHost.isDesktop,
  platform: initialHost.isDesktop ? 'win32' : 'web',
  appVersion: '0.3.0',
  startupServerUrl: null,
  systemDark:
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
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
  settingsDialogOpen: false,
  settingsTab: 'general',
  softwareSettingsTargetId: null,

  softwarePagesBySoftware: {},
  softwarePagesLoaded: {},
  uiSourcesRevision: 0,
  dirtyCount: 0,
  pendingGuardedAction: null
}

export const useAppStore = create<AppState>((set, get) => ({
  ...initialState,
  ...createSessionActions(set, get),
  ...createWorkspaceActions(set, get)
}))

export {
  canSeeSoftwarePage,
  hasPermission,
  isOwnerUser,
  selectEffectiveDark,
  serverScopeKey,
  type AppState,
  type SettingsTabId,
  type SoftwarePageId
} from './types'
