import { app, BrowserWindow, dialog, ipcMain, nativeTheme, screen, shell } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import type {
  HostPreferences,
  HttpRequestOptions,
  OpenedFileResult,
  SavedCredentials,
  SaveFileResult
} from '../shared/types'
import { performHttpRequest } from './httpProxy'
import {
  canStoreCredentials,
  deleteSavedCredentials,
  getSavedCredentials,
  listSavedCredentialKeys,
  readPreferences,
  saveEncryptedCredentials,
  writePreferences
} from './storage'

const LOGIN_WINDOW_SIZE = { width: 480, height: 560, minWidth: 420, minHeight: 500 }
const WORKSPACE_WINDOW_SIZE = { width: 1240, height: 780, minWidth: 940, minHeight: 600 }
const DEFAULT_MAX_FILE_BYTES = 8 * 1024 * 1024

let mainWindow: BrowserWindow | null = null
let hasUnsavedDrafts = false
let allowForceClose = false

function titleBarOverlayConfig(dark: boolean): Electron.TitleBarOverlay {
  return {
    color: '#00000000',
    symbolColor: dark ? '#e5e5e5' : '#1c2024',
    height: 44
  }
}

function syncTitleBarOverlay(win: BrowserWindow | null, dark: boolean): void {
  if (win && !win.isDestroyed() && process.platform !== 'darwin') {
    win.setTitleBarOverlay(titleBarOverlayConfig(dark))
  }
}

function resizeWindowForMode(win: BrowserWindow, mode: 'login' | 'workspace'): void {
  const target = mode === 'login' ? LOGIN_WINDOW_SIZE : WORKSPACE_WINDOW_SIZE
  win.setMinimumSize(target.minWidth, target.minHeight)
  if (win.isMaximized() || win.isFullScreen()) return

  const current = win.getBounds()
  const { workArea } = screen.getDisplayMatching(current)
  const width = Math.min(target.width, workArea.width - 32)
  const height = Math.min(target.height, workArea.height - 32)
  if (Math.abs(current.width - width) <= 2 && Math.abs(current.height - height) <= 2) return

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

function resolveAppIcon(): string | undefined {
  const candidates = [
    join(app.getAppPath(), 'assets', 'traaauth.ico'),
    join(__dirname, '../../assets/traaauth.ico')
  ]
  return candidates.find((candidate) => existsSync(candidate))
}

function attachSmokeTest(win: BrowserWindow, isReadyToShow: () => boolean): void {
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
      const { width, height } = win.getBounds()
      console.log(
        'SMOKE_OK',
        JSON.stringify({ rootLen, title, readyToShowFired: isReadyToShow(), width, height })
      )
      app.exit(0)
    } catch (err) {
      console.error('SMOKE_FAIL', err)
      app.exit(1)
    }
  })
}

function loadRenderer(win: BrowserWindow): void {
  const devUrl = process.env.ELECTRON_RENDERER_URL?.replace('://localhost:', '://127.0.0.1:')
  if (!devUrl) {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
    return
  }

  let retries = 0
  win.webContents.on('did-fail-load', (_event, errorCode) => {
    if (errorCode === -102 && retries < 8) {
      retries += 1
      setTimeout(() => {
        if (!win.isDestroyed()) void win.loadURL(devUrl)
      }, 300)
    }
  })
  void win.loadURL(devUrl)
}

function createWindow(): void {
  const isMac = process.platform === 'darwin'
  const isSmoke = process.env.TRAAUTH_SMOKE_TEST === '1'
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
  const showWindowOnce = (): void => {
    if (shown || win.isDestroyed() || isSmoke) return
    shown = true
    win.show()
    win.focus()
  }

  win.once('ready-to-show', () => {
    readyToShowFired = true
    showWindowOnce()
  })
  win.webContents.once('did-finish-load', showWindowOnce)

  if (isSmoke) {
    attachSmokeTest(win, () => readyToShowFired)
  } else {
    setTimeout(showWindowOnce, 1500)
  }

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  loadRenderer(win)
}

async function handleOpenFile(opts?: {
  binary?: boolean
  maxBytes?: number
  filters?: Electron.FileFilter[]
}): Promise<OpenedFileResult> {
  if (!mainWindow) return { canceled: true }
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: opts?.filters
  })
  if (result.canceled || !result.filePaths[0]) return { canceled: true }

  const filePath = result.filePaths[0]
  try {
    const buf = readFileSync(filePath)
    const limit = opts?.maxBytes ?? DEFAULT_MAX_FILE_BYTES
    if (buf.length > limit) {
      return {
        canceled: false,
        error: `文件大小超过上限（${Math.round(limit / 1024 / 1024)} MiB）`
      }
    }
    const name = filePath.split(/[\\/]/).pop() || 'file'
    return opts?.binary
      ? { canceled: false, name, size: buf.length, base64: buf.toString('base64') }
      : { canceled: false, name, size: buf.length, text: buf.toString('utf8') }
  } catch (err) {
    return { canceled: false, error: err instanceof Error ? err.message : '读取文件失败' }
  }
}

async function handleSaveFile(opts: {
  defaultName: string
  content: string
  base64?: boolean
}): Promise<SaveFileResult> {
  if (!mainWindow) return { canceled: true }
  const result = await dialog.showSaveDialog(mainWindow, { defaultPath: opts.defaultName })
  if (result.canceled || !result.filePath) return { canceled: true }

  try {
    if (opts.base64) {
      writeFileSync(result.filePath, Buffer.from(opts.content, 'base64'))
    } else {
      writeFileSync(result.filePath, opts.content, 'utf8')
    }
    return { canceled: false, path: result.filePath }
  } catch (err) {
    return { canceled: false, error: err instanceof Error ? err.message : '保存文件失败' }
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
  ipcMain.handle('traa:save-preferences', (_event, next: HostPreferences) => {
    const saved = writePreferences(next)
    if (nativeTheme.themeSource !== saved.theme) {
      nativeTheme.themeSource = saved.theme
      syncTitleBarOverlay(mainWindow, nativeTheme.shouldUseDarkColors)
    }
    return saved
  })

  ipcMain.handle('traa:can-store-cred', () => canStoreCredentials())
  ipcMain.handle('traa:get-saved-cred', (_event, key: string) => getSavedCredentials(key))
  ipcMain.handle('traa:save-cred', (_event, key: string, cred: SavedCredentials) =>
    saveEncryptedCredentials(key, cred)
  )
  ipcMain.handle('traa:delete-cred', (_event, key: string) => {
    deleteSavedCredentials(key)
  })
  ipcMain.handle('traa:list-saved-cred-urls', () => listSavedCredentialKeys())

  ipcMain.handle('traa:http-request', (_event, options: HttpRequestOptions) =>
    performHttpRequest(options)
  )

  ipcMain.handle('traa:window-control', (_event, action: string) => {
    if (!mainWindow) return { maximized: false }
    if (action === 'minimize') {
      mainWindow.minimize()
    } else if (action === 'toggle-maximize') {
      if (mainWindow.isMaximized()) mainWindow.unmaximize()
      else mainWindow.maximize()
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

  ipcMain.handle('traa:open-file', (_event, opts) => handleOpenFile(opts))
  ipcMain.handle('traa:save-file', (_event, opts) => handleSaveFile(opts))

  nativeTheme.on('updated', () => {
    const dark = nativeTheme.shouldUseDarkColors
    if (mainWindow && !mainWindow.isDestroyed()) {
      syncTitleBarOverlay(mainWindow, dark)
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
