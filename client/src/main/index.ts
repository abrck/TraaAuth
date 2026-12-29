import { app, BrowserWindow, dialog, ipcMain, nativeTheme, safeStorage, shell } from 'electron'
import { join } from 'path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import http from 'http'
import https from 'https'
import type {
  HostPreferences,
  HttpRequestOptions,
  HttpResponsePayload,
  OpenedFileResult,
  SavedCredentials,
  SaveFileResult
} from '../shared/types'

const DEFAULT_PREFERENCES: HostPreferences = {
  servers: [],
  autoLogin: false,
  theme: 'system',
  sidebarCollapsed: false
}

let mainWindow: BrowserWindow | null = null
let hasUnsavedDrafts = false
let allowForceClose = false

const LOGIN_WINDOW_SIZE = { width: 480, height: 560, minWidth: 420, minHeight: 500 }
const WORKSPACE_WINDOW_SIZE = { width: 1240, height: 780, minWidth: 940, minHeight: 600 }

function resizeWindowForMode(win: BrowserWindow, mode: 'login' | 'workspace'): void {
  const target = mode === 'login' ? LOGIN_WINDOW_SIZE : WORKSPACE_WINDOW_SIZE
  win.setMinimumSize(target.minWidth, target.minHeight)
  if (win.isMaximized() || win.isFullScreen()) {
    return
  }
  const { screen } = require('electron') as typeof import('electron')
  const current = win.getBounds()
  const display = screen.getDisplayMatching(current)
  const workArea = display.workArea
  const width = Math.min(target.width, workArea.width - 32)
  const height = Math.min(target.height, workArea.height - 32)
  if (Math.abs(current.width - width) <= 2 && Math.abs(current.height - height) <= 2) {
    return
  }
  const x = Math.round(workArea.x + (workArea.width - width) / 2)
  const y = Math.round(workArea.y + (workArea.height - height) / 2)
  win.setBounds({ x, y, width, height }, true)
}

function parseStartupServerArg(): string | null {
  for (let i = 1; i < process.argv.length; i++) {
    const arg = process.argv[i]
    if (arg.startsWith('--server=')) {
      return arg.slice('--server='.length).trim() || null
    }
    if (arg === '--server' && process.argv[i + 1]) {
      return process.argv[i + 1].trim() || null
    }
  }
  return null
}

function preferencesPath(): string {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return join(dir, 'preferences.json')
}

function credentialsPath(): string {
  const dir = app.getPath('userData')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return join(dir, 'credentials.json')
}

function readCredentialMap(): Record<string, string> {
  try {
    const raw = readFileSync(credentialsPath(), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'string' && v.length > 0) out[k] = v
      }
      return out
    }
  } catch {
    // 凭据文件尚未创建
  }
  return {}
}

function writeCredentialMap(map: Record<string, string>): void {
  writeFileSync(credentialsPath(), JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600 })
}

function getSavedCredentials(url: string): SavedCredentials | null {
  if (!url || !safeStorage.isEncryptionAvailable()) return null
  const encoded = readCredentialMap()[url]
  if (!encoded) return null
  try {
    const raw = safeStorage.decryptString(Buffer.from(encoded, 'base64'))
    const parsed = JSON.parse(raw) as Partial<SavedCredentials>
    if (typeof parsed?.username === 'string' && typeof parsed?.password === 'string') {
      return { username: parsed.username, password: parsed.password }
    }
    return null
  } catch {
    return null
  }
}

function saveEncryptedCredentials(url: string, cred: SavedCredentials): boolean {
  if (!url || !cred?.username || !cred?.password || !safeStorage.isEncryptionAvailable()) {
    return false
  }
  const encrypted = safeStorage
    .encryptString(JSON.stringify({ username: cred.username, password: cred.password }))
    .toString('base64')
  const map = readCredentialMap()
  map[url] = encrypted
  writeCredentialMap(map)
  return true
}

function deleteSavedCredentials(url: string): void {
  if (!url) return
  const map = readCredentialMap()
  if (url in map) {
    delete map[url]
    writeCredentialMap(map)
  }
}

function sanitizeStringRecordMap(input: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (Array.isArray(v)) {
      out[k] = v.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, 200)
    }
  }
  return out
}

function sanitizeNumberRecordMap(input: unknown): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out
  for (const [serverKey, inner] of Object.entries(input as Record<string, unknown>)) {
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      const m: Record<string, number> = {}
      for (const [swId, ts] of Object.entries(inner as Record<string, unknown>)) {
        if (typeof ts === 'number' && Number.isFinite(ts)) m[swId] = ts
      }
      out[serverKey] = m
    }
  }
  return out
}

function sanitizeTheme(raw: unknown): HostPreferences['theme'] {
  return raw === 'light' || raw === 'dark' ? raw : 'system'
}

function sanitizeServers(input: unknown): HostPreferences['servers'] {
  if (!Array.isArray(input)) return []
  const out: HostPreferences['servers'] = []
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const s = item as Record<string, unknown>
    if (typeof s.url !== 'string') continue
    const url = s.url.trim()
    if (!url) continue
    out.push({
      url,
      name: typeof s.name === 'string' && s.name.trim() ? s.name.trim() : undefined,
      brand: typeof s.brand === 'string' ? s.brand : undefined,
      username: typeof s.username === 'string' && s.username.trim() ? s.username.trim() : undefined,
      lastConnectedAt:
        typeof s.lastConnectedAt === 'number' && Number.isFinite(s.lastConnectedAt)
          ? s.lastConnectedAt
          : undefined
    })
    if (out.length >= 30) break
  }
  return out
}

function readPreferences(): HostPreferences {
  try {
    const raw = readFileSync(preferencesPath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<HostPreferences>
    return {
      servers: sanitizeServers(parsed.servers),
      lastAccountKey: typeof parsed.lastAccountKey === 'string' ? parsed.lastAccountKey : undefined,
      autoLogin: Boolean(parsed.autoLogin),
      theme: sanitizeTheme(parsed.theme),
      sidebarCollapsed: Boolean(parsed.sidebarCollapsed),
      pinnedSoftware: sanitizeStringRecordMap(parsed.pinnedSoftware),
      softwareLastOpened: sanitizeNumberRecordMap(parsed.softwareLastOpened)
    }
  } catch {
    return { ...DEFAULT_PREFERENCES, pinnedSoftware: {}, softwareLastOpened: {} }
  }
}

function writePreferences(next: HostPreferences): HostPreferences {
  const sanitized: HostPreferences = {
    servers: sanitizeServers(next.servers),
    lastAccountKey: typeof next.lastAccountKey === 'string' ? next.lastAccountKey : undefined,
    autoLogin: Boolean(next.autoLogin),
    theme: sanitizeTheme(next.theme),
    sidebarCollapsed: Boolean(next.sidebarCollapsed),
    pinnedSoftware: sanitizeStringRecordMap(next.pinnedSoftware),
    softwareLastOpened: sanitizeNumberRecordMap(next.softwareLastOpened)
  }
  writeFileSync(preferencesPath(), JSON.stringify(sanitized, null, 2), 'utf8')
  if (nativeTheme.themeSource !== sanitized.theme) {
    nativeTheme.themeSource = sanitized.theme
    if (mainWindow && !mainWindow.isDestroyed() && process.platform !== 'darwin') {
      mainWindow.setTitleBarOverlay(titleBarOverlayConfig(nativeTheme.shouldUseDarkColors))
    }
  }
  return sanitized
}

function performHttpRequest(options: HttpRequestOptions): Promise<HttpResponsePayload> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (payload: HttpResponsePayload): void => {
      if (settled) return
      settled = true
      resolve(payload)
    }
    let parsedUrl: URL
    try {
      parsedUrl = new URL(options.url)
    } catch {
      finish({ ok: false, status: 0, body: '', networkError: '管理地址格式无效' })
      return
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      finish({ ok: false, status: 0, body: '', networkError: '仅支持 http:// 或 https:// 地址' })
      return
    }

    const client = parsedUrl.protocol === 'https:' ? https : http
    const timeoutMs = Math.max(1000, Math.min(options.timeoutMs ?? 30000, 120000))
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(options.headers || {})
    }
    if (options.body !== undefined) {
      headers['Content-Length'] = Buffer.byteLength(options.body, 'utf8').toString()
    }

    const req = client.request(
      parsedUrl,
      {
        method: options.method,
        headers,
        timeout: timeoutMs
      },
      (res) => {
        const chunks: Buffer[] = []
        let totalBytes = 0
        const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length
          if (totalBytes > MAX_RESPONSE_BYTES) {
            res.destroy()
            finish({ ok: false, status: 0, body: '', networkError: '响应超过 16 MiB 上限' })
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          const status = res.statusCode ?? 0
          const body = Buffer.concat(chunks).toString('utf8')
          finish({
            ok: status >= 200 && status < 300,
            status,
            body
          })
        })
        res.on('error', (err) => {
          finish({
            ok: false,
            status: 0,
            body: '',
            networkError: `读取响应失败：${err.message}`
          })
        })
      }
    )

    req.on('timeout', () => {
      req.destroy()
      finish({ ok: false, status: 0, body: '', networkError: '请求超时，请检查服务器连接状态' })
    })

    req.on('error', (err: NodeJS.ErrnoException) => {
      let message = err.message
      if (err.code === 'ECONNREFUSED') {
        message = '无法连接到服务器（连接被拒绝）'
      } else if (err.code === 'ENOTFOUND') {
        message = '无法解析服务器域名，请检查管理地址'
      } else if (err.code === 'ETIMEDOUT') {
        message = '连接服务器超时'
      } else if (
        err.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
        err.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
        err.code === 'ERR_TLS_CERT_ALTNAME_INVALID'
      ) {
        message = `TLS 证书校验失败：${err.message}`
      }
      finish({ ok: false, status: 0, body: '', networkError: message })
    })

    if (options.body !== undefined) {
      req.write(options.body, 'utf8')
    }
    req.end()
  })
}

function resolveAppIcon(): string | undefined {
  const candidates = [
    join(app.getAppPath(), 'assets', 'traaauth.ico'),
    join(__dirname, '../../assets/traaauth.ico')
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return undefined
}

function titleBarOverlayConfig(dark: boolean): Electron.TitleBarOverlay {
  return {
    color: '#00000000',
    symbolColor: dark ? '#e5e5e5' : '#1c2024',
    height: 44
  }
}

function normalizeUrlKey(raw?: string | null): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}

function shouldStartInWorkspaceWindow(): boolean {
  if (process.env.TRAAUTH_SMOKE_TEST === '1') return false
  const prefs = readPreferences()
  if (!prefs.autoLogin) return false
  const argUrl = normalizeUrlKey(parseStartupServerArg())
  if (argUrl) {
    const matched = prefs.servers.find((s) => normalizeUrlKey(s.url) === argUrl)
    const userKey = matched?.username ? `${argUrl}::${matched.username.trim().toLowerCase()}` : ''
    return Boolean(userKey && getSavedCredentials(userKey))
  }
  return Boolean(prefs.lastAccountKey && getSavedCredentials(prefs.lastAccountKey))
}

function createWindow(): void {
  const isMac = process.platform === 'darwin'
  const initialSize = shouldStartInWorkspaceWindow() ? WORKSPACE_WINDOW_SIZE : LOGIN_WINDOW_SIZE
  const win = new BrowserWindow({
    width: initialSize.width,
    height: initialSize.height,
    minWidth: initialSize.minWidth,
    minHeight: initialSize.minHeight,
    center: true,
    show: false,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac ? {} : { titleBarOverlay: titleBarOverlayConfig(nativeTheme.shouldUseDarkColors) }),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff',
    icon: resolveAppIcon(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })

  mainWindow = win

  win.on('close', (event) => {
    if (hasUnsavedDrafts && !allowForceClose) {
      event.preventDefault()
      win.webContents.send('traa:confirm-close')
    }
  })

  let shown = false
  let readyToShowFired = false
  const showWindowOnce = () => {
    if (shown || win.isDestroyed() || process.env.TRAAUTH_SMOKE_TEST === '1') return
    shown = true
    win.show()
    win.focus()
  }

  win.once('ready-to-show', () => {
    readyToShowFired = true
    showWindowOnce()
  })

  win.webContents.once('did-finish-load', () => {
    showWindowOnce()
  })

  if (process.env.TRAAUTH_SMOKE_TEST !== '1') {
    setTimeout(showWindowOnce, 1500)
  }

  if (process.env.TRAAUTH_SMOKE_TEST === '1') {
    const errors: string[] = []
    win.webContents.on('console-message', (_e, level, message) => {
      if (level >= 3) errors.push(message)
    })
    win.webContents.on('render-process-gone', (_e, details) => {
      console.error('SMOKE_FAIL render-process-gone', details.reason)
      app.exit(1)
    })
    win.webContents.once('did-finish-load', async () => {
      try {
        await new Promise((r) => setTimeout(r, 600))
        const rootLen = await win.webContents.executeJavaScript(
          'document.getElementById("root")?.innerHTML.length || 0'
        )
        const title = await win.webContents.executeJavaScript(
          'document.querySelector("h1")?.textContent || ""'
        )
        if (!rootLen || errors.length > 0) {
          console.error('SMOKE_FAIL', { rootLen, errors })
          app.exit(1)
          return
        }
        const bounds = win.getBounds()
        console.log(
          'SMOKE_OK',
          JSON.stringify({
            rootLen,
            title,
            readyToShowFired,
            width: bounds.width,
            height: bounds.height
          })
        )
        app.exit(0)
      } catch (err) {
        console.error('SMOKE_FAIL', err)
        app.exit(1)
      }
    })
  }

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    const devUrl = process.env.ELECTRON_RENDERER_URL.replace(
      '://localhost:',
      '://127.0.0.1:'
    )
    let retries = 0
    win.webContents.on('did-fail-load', (_event, errorCode) => {
      if (errorCode === -102 && retries < 8) {
        retries += 1
        setTimeout(() => {
          if (!win.isDestroyed()) {
            void win.loadURL(devUrl)
          }
        }, 300)
      }
    })
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function registerIpc(): void {
  ipcMain.handle('traa:startup-info', () => ({
    platform: process.platform,
    version: app.getVersion(),
    startupServerUrl: parseStartupServerArg(),
    systemDark: nativeTheme.shouldUseDarkColors
  }))

  ipcMain.handle('traa:get-preferences', () => readPreferences())
  ipcMain.handle('traa:save-preferences', (_event, next: HostPreferences) =>
    writePreferences(next)
  )

  ipcMain.handle('traa:can-store-cred', () => safeStorage.isEncryptionAvailable())
  ipcMain.handle('traa:get-saved-cred', (_event, url: string) => getSavedCredentials(url))
  ipcMain.handle('traa:save-cred', (_event, url: string, cred: SavedCredentials) =>
    saveEncryptedCredentials(url, cred)
  )
  ipcMain.handle('traa:delete-cred', (_event, url: string) => {
    deleteSavedCredentials(url)
  })
  ipcMain.handle('traa:list-saved-cred-urls', () => Object.keys(readCredentialMap()))

  ipcMain.handle('traa:http-request', (_event, options: HttpRequestOptions) =>
    performHttpRequest(options)
  )

  ipcMain.handle('traa:window-control', (_event, action: string) => {
    if (!mainWindow) return { maximized: false }
    if (action === 'minimize') {
      mainWindow.minimize()
    } else if (action === 'toggle-maximize') {
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize()
      } else {
        mainWindow.maximize()
      }
    } else if (action === 'close') {
      mainWindow.close()
    } else if (action === 'force-close') {
      allowForceClose = true
      mainWindow.close()
    }
    return { maximized: mainWindow?.isMaximized() ?? false }
  })

  ipcMain.handle('traa:set-window-mode', (_event, mode: 'login' | 'workspace') => {
    if (mainWindow && (mode === 'login' || mode === 'workspace')) {
      resizeWindowForMode(mainWindow, mode)
    }
  })

  ipcMain.handle('traa:set-unsaved', (_event, dirty: boolean) => {
    hasUnsavedDrafts = Boolean(dirty)
  })

  ipcMain.handle(
    'traa:open-file',
    async (
      _event,
      opts?: { binary?: boolean; maxBytes?: number; filters?: Electron.FileFilter[] }
    ): Promise<OpenedFileResult> => {
      if (!mainWindow) return { canceled: true }
      const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openFile'],
        filters: opts?.filters
      })
      if (result.canceled || !result.filePaths[0]) {
        return { canceled: true }
      }
      const filePath = result.filePaths[0]
      try {
        const buf = readFileSync(filePath)
        const limit = opts?.maxBytes ?? 8 * 1024 * 1024
        if (buf.length > limit) {
          return {
            canceled: false,
            error: `文件大小超过上限（${Math.round(limit / 1024 / 1024)} MiB）`
          }
        }
        const name = filePath.split(/[\\/]/).pop() || 'file'
        if (opts?.binary) {
          return { canceled: false, name, size: buf.length, base64: buf.toString('base64') }
        }
        return { canceled: false, name, size: buf.length, text: buf.toString('utf8') }
      } catch (err) {
        return {
          canceled: false,
          error: err instanceof Error ? err.message : '读取文件失败'
        }
      }
    }
  )

  ipcMain.handle(
    'traa:save-file',
    async (
      _event,
      opts: { defaultName: string; content: string; base64?: boolean }
    ): Promise<SaveFileResult> => {
      if (!mainWindow) return { canceled: true }
      const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: opts.defaultName
      })
      if (result.canceled || !result.filePath) {
        return { canceled: true }
      }
      try {
        if (opts.base64) {
          writeFileSync(result.filePath, Buffer.from(opts.content, 'base64'))
        } else {
          writeFileSync(result.filePath, opts.content, 'utf8')
        }
        return { canceled: false, path: result.filePath }
      } catch (err) {
        return {
          canceled: false,
          error: err instanceof Error ? err.message : '保存文件失败'
        }
      }
    }
  )

  nativeTheme.on('updated', () => {
    const dark = nativeTheme.shouldUseDarkColors
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (process.platform !== 'darwin') {
        mainWindow.setTitleBarOverlay(titleBarOverlayConfig(dark))
      }
      mainWindow.webContents.send('traa:system-theme', { dark })
    }
  })
}

app.commandLine.appendSwitch('proxy-bypass-list', '127.0.0.1;localhost;<local>')

app.whenReady().then(() => {
  nativeTheme.themeSource = readPreferences().theme
  registerIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
