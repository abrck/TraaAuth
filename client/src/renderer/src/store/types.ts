import type {
  AdminUser,
  AuthMode,
  HostPreferences,
  PermissionCapability,
  SavedCredentials,
  SavedServer,
  SoftwarePageMeta,
  SoftwareSummary
} from '@shared/types'
import { normalizeServerUrl, type ApiCallOptions } from '@/lib/api'

export type SettingsTabId =
  | 'general'
  | 'account'
  | 'members'
  | 'servers'
  | 'logs'
  | 'about'

export type SoftwarePageId = 'resources' | 'diagnostics' | `page:${string}`

export const DEFAULT_SOFTWARE_PAGE = 'page:overview' as const

export interface PendingResourceTarget {
  path: string
  line?: number
  nonce: number
}

export interface NavEntry {
  activeSoftwareId: string | null
  softwarePage: SoftwarePageId
}

export interface AppDataState {
  initialized: boolean
  isWebMode: boolean
  platform: string
  appVersion: string
  startupServerUrl: string | null
  systemDark: boolean
  canRememberCreds: boolean
  savedCredUrls: string[]
  preferences: HostPreferences

  webNeedsSetup: boolean
  autoLoginError: string | null
  connected: boolean
  serverUrl: string
  serverDisplayName: string
  brand: string
  sessionToken: string
  currentUser: AdminUser | null
  reauthOpen: boolean

  apps: SoftwareSummary[]
  activeSoftwareId: string | null
  expandedSoftwareIds: string[]
  softwarePage: SoftwarePageId
  navHistory: NavEntry[]
  navIndex: number
  pageFilters: Record<string, Record<string, string>>
  pendingResourceTarget: PendingResourceTarget | null
  settingsDialogOpen: boolean
  settingsTab: SettingsTabId

  softwarePagesBySoftware: Record<string, SoftwarePageMeta[]>
  softwarePagesLoaded: Record<string, boolean>
  uiSourcesRevision: number

  dirtyCount: number
  pendingGuardedAction: { label: string; run: () => void } | null
}

export interface SessionActions {
  bootstrap: () => Promise<void>
  clearAutoLoginError: () => void
  setSystemDark: (dark: boolean) => void
  setBrand: (brand: string) => void
  updatePreferences: (patch: Partial<HostPreferences>) => Promise<void>
  saveServerRecord: (
    server: SavedServer,
    cred?: SavedCredentials | null,
    previousKey?: string
  ) => Promise<void>
  removeSavedServer: (url: string, username?: string) => Promise<void>
  forgetServerCredentials: (url: string, username?: string) => Promise<void>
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
  completeReauth: (
    token: string,
    user: AdminUser,
    saveCreds?: SavedCredentials | null
  ) => Promise<void>
  getCallOptions: () => ApiCallOptions
}

export interface WorkspaceActions {
  toggleSoftwarePin: (serverUrl: string, softwareId: string) => Promise<void>
  recordSoftwareOpened: (serverUrl: string, softwareId: string) => Promise<void>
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
  openSettings: (tab?: SettingsTabId) => void
  closeSettings: () => void
  setSoftwarePages: (softwareId: string, pages: SoftwarePageMeta[]) => void
  bumpUiSourcesRevision: () => void
  setDirtyCount: (count: number) => void
  runWithDraftGuard: (label: string, action: () => void) => void
  confirmGuardedAction: () => void
  cancelGuardedAction: () => void
}

export type AppState = AppDataState & SessionActions & WorkspaceActions

export type StoreSet = (
  partial: Partial<AppState> | ((state: AppState) => Partial<AppState>)
) => void
export type StoreGet = () => AppState

export function hasPermission(
  user: AdminUser | null | undefined,
  cap: PermissionCapability
): boolean {
  if (!user) return false
  if (user.role === 'owner') return true
  return Boolean(user.permissions?.[cap])
}

export function resolveSoftwareAuthMode(software?: SoftwareSummary | null): AuthMode {
  const settings = software?.settings
  if (!settings) return 'key'
  if (settings.auth_mode === 'key' || settings.auth_mode === 'password' || settings.auth_mode === 'mixed') {
    return settings.auth_mode
  }
  const legacy = settings.auth_methods as { key?: boolean; password?: boolean } | undefined
  if (legacy && typeof legacy === 'object') {
    if (legacy.key && legacy.password) return 'mixed'
    if (legacy.password) return 'password'
  }
  return 'key'
}

export function canSeeSoftwarePage(
  user: AdminUser | null | undefined,
  perm?: PermissionCapability | 'licenses_or_sessions',
  requires?: 'password' | 'key',
  software?: SoftwareSummary | null
): boolean {
  if (requires && software) {
    const mode = resolveSoftwareAuthMode(software)
    if (requires === 'password' && mode !== 'password' && mode !== 'mixed') return false
    if (requires === 'key' && mode !== 'key' && mode !== 'mixed') return false
  }
  if (!perm) return true
  if (perm === 'licenses_or_sessions') {
    return hasPermission(user, 'licenses') || hasPermission(user, 'sessions')
  }
  return hasPermission(user, perm)
}

export function isOwnerUser(user: AdminUser | null | undefined): boolean {
  return user?.role === 'owner'
}

export function serverScopeKey(serverUrl: string): string {
  return serverUrl ? normalizeServerUrl(serverUrl) : '__origin__'
}

export function selectEffectiveDark(state: AppState): boolean {
  if (state.preferences.theme === 'dark') return true
  if (state.preferences.theme === 'light') return false
  return state.systemDark
}

const MAX_NAV_HISTORY = 50

function isSameNavEntry(a: NavEntry, b: NavEntry): boolean {
  return a.activeSoftwareId === b.activeSoftwareId && a.softwarePage === b.softwarePage
}

export function pushNavEntry(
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

export function pruneNavHistory(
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
