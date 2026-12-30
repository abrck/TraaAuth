import type { TraaHostApi } from '../../../preload/index.d'
import { createDesktopHost } from './desktopHost'
import type { HostAdapter } from './types'
import { createWebHost } from './webHost'

let cachedBridge: TraaHostApi | undefined
let cachedHost: HostAdapter | null = null

export function getHost(): HostAdapter {
  const bridge = typeof window !== 'undefined' ? window.traaHost : undefined
  if (cachedHost && cachedBridge === bridge) {
    return cachedHost
  }
  cachedBridge = bridge
  cachedHost = bridge ? createDesktopHost(bridge) : createWebHost()
  return cachedHost
}

export const host: HostAdapter = getHost()

export { createDesktopHost } from './desktopHost'
export { createWebHost, WEB_PREFS_STORAGE_KEY } from './webHost'
export type {
  HostAdapter,
  HostCredentialsAdapter,
  HostFilesAdapter,
  HostPreferencesAdapter,
  HostStartupInfo,
  HostWindowAdapter,
  OpenFileOptions,
  SaveFileOptions,
  WindowControlAction,
  WindowMode
} from './types'
