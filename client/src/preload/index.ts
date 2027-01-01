import { contextBridge, ipcRenderer } from 'electron'
import type { TraaHostApi } from './index.d'
import type {
  HostPreferences,
  HttpRequestOptions,
  HttpResponsePayload,
  OpenedFileResult,
  SavedCredentials,
  SaveFileResult
} from '../shared/types'

const traaHost = {
  getStartupInfo: (): Promise<{
    platform: string
    version: string
    startupServerUrl: string | null
    systemDark: boolean
  }> => ipcRenderer.invoke('traa:startup-info'),

  getPreferences: (): Promise<HostPreferences> => ipcRenderer.invoke('traa:get-preferences'),

  savePreferences: (next: HostPreferences): Promise<HostPreferences> =>
    ipcRenderer.invoke('traa:save-preferences', next),

  canStoreCredentials: (): Promise<boolean> => ipcRenderer.invoke('traa:can-store-cred'),

  getSavedCredentials: (url: string): Promise<SavedCredentials | null> =>
    ipcRenderer.invoke('traa:get-saved-cred', url),

  saveCredentials: (url: string, cred: SavedCredentials): Promise<boolean> =>
    ipcRenderer.invoke('traa:save-cred', url, cred),

  deleteCredentials: (url: string): Promise<void> =>
    ipcRenderer.invoke('traa:delete-cred', url),

  listSavedCredentialKeys: (): Promise<string[]> =>
    ipcRenderer.invoke('traa:list-saved-cred-keys'),

  httpRequest: (options: HttpRequestOptions): Promise<HttpResponsePayload> =>
    ipcRenderer.invoke('traa:http-request', options),

  windowControl: (
    action: 'minimize' | 'toggle-maximize' | 'close' | 'force-close'
  ): Promise<{ maximized: boolean }> => ipcRenderer.invoke('traa:window-control', action),

  setWindowMode: (mode: 'login' | 'workspace'): Promise<void> =>
    ipcRenderer.invoke('traa:set-window-mode', mode),

  setUnsaved: (dirty: boolean): Promise<void> => ipcRenderer.invoke('traa:set-unsaved', dirty),

  openFile: (opts?: {
    binary?: boolean
    maxBytes?: number
    filters?: Array<{ name: string; extensions: string[] }>
  }): Promise<OpenedFileResult> => ipcRenderer.invoke('traa:open-file', opts),

  saveFile: (opts: {
    defaultName: string
    content: string
    base64?: boolean
  }): Promise<SaveFileResult> => ipcRenderer.invoke('traa:save-file', opts),

  onSystemTheme: (listener: (state: { dark: boolean }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: { dark: boolean }) =>
      listener(state)
    ipcRenderer.on('traa:system-theme', handler)
    return () => ipcRenderer.removeListener('traa:system-theme', handler)
  },

  onConfirmClose: (listener: () => void): (() => void) => {
    const handler = () => listener()
    ipcRenderer.on('traa:confirm-close', handler)
    return () => ipcRenderer.removeListener('traa:confirm-close', handler)
  }
} satisfies TraaHostApi

contextBridge.exposeInMainWorld('traaHost', traaHost)
