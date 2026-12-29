import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron'
import { join } from 'path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import http from 'http'
import https from 'https'
import type {
  HostPreferences,
  HttpRequestOptions,
  HttpResponsePayload,
  OpenedFileResult,
  SaveFileResult
} from '../shared/types'

const DEFAULT_PREFERENCES: HostPreferences = {
  servers: [],
  theme: 'system',
  density: 'comfortable',
  sidebarCollapsed: false
}

let mainWindow: BrowserWindow | null = null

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

function readPreferences(): HostPreferences {
  try {
    const raw = readFileSync(preferencesPath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<HostPreferences>
    return {
      servers: Array.isArray(parsed.servers) ? parsed.servers : [],
      lastServerUrl: typeof parsed.lastServerUrl === 'string' ? parsed.lastServerUrl : undefined,
      theme:
        parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system'
          ? parsed.theme
          : 'system',
      density: parsed.density === 'compact' ? 'compact' : 'comfortable',
      sidebarCollapsed: Boolean(parsed.sidebarCollapsed)
    }
  } catch {
    return { ...DEFAULT_PREFERENCES }
  }
}

function writePreferences(next: HostPreferences): HostPreferences {
  const sanitized: HostPreferences = {
    servers: (next.servers || [])
      .filter((s) => typeof s?.url === 'string' && s.url.trim().length > 0)
      .slice(0, 30)
      .map((s) => ({
        url: s.url.trim(),
        brand: typeof s.brand === 'string' ? s.brand : undefined,
        note: typeof s.note === 'string' ? s.note : undefined,
        lastConnectedAt: typeof s.lastConnectedAt === 'number' ? s.lastConnectedAt : undefined
      })),
    lastServerUrl: typeof next.lastServerUrl === 'string' ? next.lastServerUrl : undefined,
    theme:
      next.theme === 'light' || next.theme === 'dark' || next.theme === 'system'
        ? next.theme
        : 'system',
    density: next.density === 'compact' ? 'compact' : 'comfortable',
    sidebarCollapsed: Boolean(next.sidebarCollapsed)
  }
  writeFileSync(preferencesPath(), JSON.stringify(sanitized, null, 2), 'utf8')
  return sanitized
}

function performHttpRequest(options: HttpRequestOptions): Promise<HttpResponsePayload> {
  return new Promise((resolve) => {
    let parsedUrl: URL
    try {
      parsedUrl = new URL(options.url)
    } catch {
      resolve({ ok: false, status: 0, body: '', networkError: '管理地址格式无效' })
      return
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      resolve({ ok: false, status: 0, body: '', networkError: '仅支持 http:// 或 https:// 地址' })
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
          if (totalBytes <= MAX_RESPONSE_BYTES) {
            chunks.push(chunk)
          }
        })
        res.on('end', () => {
          const status = res.statusCode ?? 0
          const body = Buffer.concat(chunks).toString('utf8')
          resolve({
            ok: status >= 200 && status < 300,
            status,
            body
          })
        })
        res.on('error', (err) => {
          resolve({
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
      resolve({ ok: false, status: 0, body: '', networkError: '请求超时，请检查服务器连接状态' })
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
      resolve({ ok: false, status: 0, body: '', networkError: message })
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

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 960,
    minHeight: 620,
    show: false,
    frame: process.platform === 'darwin',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0d10' : '#f8f9fb',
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

  win.once('ready-to-show', () => {
    if (process.env.TRAAUTH_SMOKE_TEST !== '1') {
      win.show()
    }
  })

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
        console.log('SMOKE_OK', JSON.stringify({ rootLen, title }))
        app.exit(0)
      } catch (err) {
        console.error('SMOKE_FAIL', err)
        app.exit(1)
      }
    })
  }

  win.on('maximize', () => {
    win.webContents.send('traa:window-state', { maximized: true })
  })
  win.on('unmaximize', () => {
    win.webContents.send('traa:window-state', { maximized: false })
  })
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
  ipcMain.handle('traa:save-preferences', (_event, next: HostPreferences) => {
    const saved = writePreferences(next)
    nativeTheme.themeSource = saved.theme
    return saved
  })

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
    }
    return { maximized: mainWindow?.isMaximized() ?? false }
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

  ipcMain.handle('traa:open-external', async (_event, url: string) => {
    if (typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://'))) {
      await shell.openExternal(url)
      return true
    }
    return false
  })

  nativeTheme.on('updated', () => {
    mainWindow?.webContents.send('traa:system-theme', {
      dark: nativeTheme.shouldUseDarkColors
    })
  })
}

app.commandLine.appendSwitch('proxy-bypass-list', '127.0.0.1;localhost;<local>')

app.whenReady().then(() => {
  const prefs = readPreferences()
  nativeTheme.themeSource = prefs.theme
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
