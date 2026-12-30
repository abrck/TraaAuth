import type { TraaHostApi } from '../../../preload/index.d'
import type { HostAdapter } from './types'

export function createDesktopHost(bridge: TraaHostApi): HostAdapter {
  return {
    isDesktop: true,
    getStartupInfo: () => bridge.getStartupInfo(),
    httpRequest: (options) => bridge.httpRequest(options),
    preferences: {
      load: () => bridge.getPreferences(),
      save: (next) => bridge.savePreferences(next)
    },
    credentials: {
      canStore: () => bridge.canStoreCredentials(),
      get: (key) => bridge.getSavedCredentials(key),
      save: (key, cred) => bridge.saveCredentials(key, cred),
      remove: (key) => bridge.deleteCredentials(key),
      listKeys: () => bridge.listSavedCredentialUrls()
    },
    files: {
      openFile: (opts) => bridge.openFile(opts),
      saveFile: (opts) => bridge.saveFile(opts)
    },
    window: {
      control: (action) => bridge.windowControl(action),
      setMode: (mode) => bridge.setWindowMode(mode),
      setUnsaved: (dirty) => bridge.setUnsaved(dirty),
      onSystemTheme: (cb) => bridge.onSystemTheme(cb),
      onConfirmClose: (cb) => bridge.onConfirmClose(cb)
    }
  }
}
