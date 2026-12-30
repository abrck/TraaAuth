import type {
  HostPreferences,
  HttpRequestOptions,
  HttpResponsePayload,
  OpenedFileResult,
  SavedCredentials,
  SaveFileResult
} from '@shared/types'

export interface HostStartupInfo {
  platform: string
  version: string
  startupServerUrl: string | null
  systemDark: boolean
}

export type WindowControlAction = 'minimize' | 'toggle-maximize' | 'close' | 'force-close'

export type WindowMode = 'login' | 'workspace'

export interface OpenFileOptions {
  binary?: boolean
  maxBytes?: number
  filters?: Array<{ name: string; extensions: string[] }>
}

export interface SaveFileOptions {
  defaultName: string
  content: string
  base64?: boolean
}

export interface HostPreferencesAdapter {
  load(): Promise<HostPreferences>
  save(next: HostPreferences): Promise<HostPreferences>
}

export interface HostCredentialsAdapter {
  canStore(): Promise<boolean>
  get(key: string): Promise<SavedCredentials | null>
  save(key: string, cred: SavedCredentials): Promise<boolean>
  remove(key: string): Promise<void>
  listKeys(): Promise<string[]>
}

export interface HostFilesAdapter {
  openFile(opts?: OpenFileOptions): Promise<OpenedFileResult>
  saveFile(opts: SaveFileOptions): Promise<SaveFileResult>
}

export interface HostWindowAdapter {
  control(action: WindowControlAction): Promise<{ maximized: boolean }>
  setMode(mode: WindowMode): Promise<void>
  setUnsaved(dirty: boolean): Promise<void>
  onSystemTheme(cb: (state: { dark: boolean }) => void): () => void
  onConfirmClose(cb: () => void): () => void
}

export interface HostAdapter {
  readonly isDesktop: boolean
  getStartupInfo(): Promise<HostStartupInfo>
  httpRequest(options: HttpRequestOptions): Promise<HttpResponsePayload>
  readonly preferences: HostPreferencesAdapter
  readonly credentials: HostCredentialsAdapter
  readonly files: HostFilesAdapter
  readonly window: HostWindowAdapter
}
