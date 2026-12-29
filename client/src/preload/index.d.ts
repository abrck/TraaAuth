import type {
  HostPreferences,
  HttpRequestOptions,
  HttpResponsePayload,
  OpenedFileResult,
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
  httpRequest: (options: HttpRequestOptions) => Promise<HttpResponsePayload>
  windowControl: (action: 'minimize' | 'toggle-maximize' | 'close') => Promise<{ maximized: boolean }>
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
  openExternal: (url: string) => Promise<boolean>
  onWindowState: (listener: (state: { maximized: boolean }) => void) => () => void
  onSystemTheme: (listener: (state: { dark: boolean }) => void) => () => void
}

declare global {
  interface Window {
    traaHost?: TraaHostApi
  }
}
