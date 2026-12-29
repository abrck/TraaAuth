import type {
  HostPreferences,
  HttpRequestOptions,
  HttpResponsePayload,
  OpenedFileResult,
  SavedCredentials,
  SaveFileResult
} from '../shared/types'

export interface TraaHostApi {
  getStartupInfo: () => Promise<{
    platform: string
    version: string
    startupServerUrl: string | null
    systemDark: boolean
  }>
  getPreferences: () => Promise<HostPreferences>
  savePreferences: (next: HostPreferences) => Promise<HostPreferences>
  canStoreCredentials: () => Promise<boolean>
  getSavedCredentials: (url: string) => Promise<SavedCredentials | null>
  saveCredentials: (url: string, cred: SavedCredentials) => Promise<boolean>
  deleteCredentials: (url: string) => Promise<void>
  listSavedCredentialUrls: () => Promise<string[]>
  httpRequest: (options: HttpRequestOptions) => Promise<HttpResponsePayload>
  windowControl: (
    action: 'minimize' | 'toggle-maximize' | 'close' | 'force-close'
  ) => Promise<{ maximized: boolean }>
  setWindowMode: (mode: 'login' | 'workspace') => Promise<void>
  setUnsaved: (dirty: boolean) => Promise<void>
  openFile: (opts?: {
    binary?: boolean
    maxBytes?: number
    filters?: Array<{ name: string; extensions: string[] }>
  }) => Promise<OpenedFileResult>
  saveFile: (opts: {
    defaultName: string
    content: string
    base64?: boolean
  }) => Promise<SaveFileResult>
  onSystemTheme: (listener: (state: { dark: boolean }) => void) => () => void
  onConfirmClose: (listener: () => void) => () => void
}

declare global {
  interface Window {
    traaHost?: TraaHostApi
  }
}
