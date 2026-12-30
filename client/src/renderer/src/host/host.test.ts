import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TraaHostApi } from '../../../preload/index.d'
import { createDesktopHost, createWebHost, getHost, WEB_PREFS_STORAGE_KEY } from './index'

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key)
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('webHost 适配层', () => {
  it('返回 Web 启动信息并检测系统深色模式', async () => {
    const matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    })
    vi.stubGlobal('window', { matchMedia })

    const web = createWebHost('0.3.0')
    expect(web.isDesktop).toBe(false)
    await expect(web.getStartupInfo()).resolves.toEqual({
      platform: 'web',
      version: '0.3.0',
      startupServerUrl: null,
      systemDark: true
    })
  })

  it('httpRequest 使用 credentials: include 发起请求并处理超时与网络错误', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => '{"protocol":"traaauth/2","data":{"ok":true}}'
    })
    vi.stubGlobal('fetch', fetchMock)

    const web = createWebHost()
    const okRes = await web.httpRequest({
      url: '/api/login',
      method: 'GET',
      headers: { 'Cache-Control': 'no-store' }
    })

    expect(okRes).toEqual({
      ok: true,
      status: 200,
      body: '{"protocol":"traaauth/2","data":{"ok":true}}'
    })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/login',
      expect.objectContaining({
        method: 'GET',
        credentials: 'include',
        headers: { 'Cache-Control': 'no-store' }
      })
    )

    vi.useFakeTimers()
    fetchMock.mockImplementationOnce(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          })
        })
    )
    const pendingTimeout = web.httpRequest({ url: '/api/apps', method: 'GET', timeoutMs: 100 })
    vi.advanceTimersByTime(100)
    await expect(pendingTimeout).resolves.toEqual({
      ok: false,
      status: 0,
      body: '',
      networkError: '请求超时'
    })

    vi.useRealTimers()
    fetchMock.mockRejectedValueOnce(new Error('Failed to fetch'))
    await expect(web.httpRequest({ url: '/api/apps', method: 'GET' })).resolves.toEqual({
      ok: false,
      status: 0,
      body: '',
      networkError: 'Failed to fetch'
    })
  })

  it('preferences 仅持久化界面外观偏好且绝不保存服务器列表或凭据', async () => {
    const storage = createMemoryStorage()
    vi.stubGlobal('localStorage', storage)

    const web = createWebHost()
    const saved = await web.preferences.save({
      servers: [{ url: 'https://secret.example.com', username: 'admin' }],
      lastAccountKey: 'https://secret.example.com::admin',
      autoLogin: true,
      theme: 'dark',
      sidebarCollapsed: true,
      pinnedSoftware: { __origin__: ['sw-1'] },
      softwareLastOpened: { __origin__: { 'sw-1': 1700000000000 } }
    })

    expect(saved.servers).toEqual([])
    expect(saved.lastAccountKey).toBeUndefined()
    expect(saved.autoLogin).toBeUndefined()
    expect(saved.theme).toBe('dark')
    expect(saved.sidebarCollapsed).toBe(true)

    const rawStored = storage.getItem(WEB_PREFS_STORAGE_KEY)
    expect(rawStored).toBeTruthy()
    expect(rawStored).not.toContain('secret.example.com')

    await expect(web.preferences.load()).resolves.toEqual({
      servers: [],
      theme: 'dark',
      sidebarCollapsed: true,
      pinnedSoftware: { __origin__: ['sw-1'] },
      softwareLastOpened: { __origin__: { 'sw-1': 1700000000000 } }
    })

    storage.setItem(WEB_PREFS_STORAGE_KEY, '{invalid-json')
    await expect(web.preferences.load()).resolves.toEqual({
      servers: [],
      theme: 'system',
      sidebarCollapsed: false,
      pinnedSoftware: {},
      softwareLastOpened: {}
    })

    expect(await web.credentials.canStore()).toBe(false)
    expect(await web.credentials.save('k', { username: 'a', password: 'b' })).toBe(false)
    expect(await web.credentials.get('k')).toBeNull()
    expect(await web.credentials.listKeys()).toEqual([])
  })

  it('window 适配器正确绑定/解绑 beforeunload 与 matchMedia 主题变化', async () => {
    const listeners = new Map<string, Set<EventListener>>()
    const themeListeners: Array<(e: { matches: boolean }) => void> = []
    const addMql = vi.fn((_ev: string, fn: (e: { matches: boolean }) => void) => {
      themeListeners.push(fn)
    })
    const removeMql = vi.fn((_ev: string, fn: (e: { matches: boolean }) => void) => {
      const idx = themeListeners.indexOf(fn)
      if (idx >= 0) themeListeners.splice(idx, 1)
    })

    vi.stubGlobal('window', {
      matchMedia: () => ({
        matches: false,
        addEventListener: addMql,
        removeEventListener: removeMql
      }),
      addEventListener: (type: string, fn: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn)
      }
    })

    const web = createWebHost()
    await web.window.setUnsaved(true)
    await web.window.setUnsaved(true)
    expect(listeners.get('beforeunload')?.size).toBe(1)

    const fakeEvent = { preventDefault: vi.fn(), returnValue: 'initial' }
    const handler = Array.from(listeners.get('beforeunload')!)[0]
    handler(fakeEvent as unknown as Event)
    expect(fakeEvent.preventDefault).toHaveBeenCalledOnce()
    expect(fakeEvent.returnValue).toBe('')

    await web.window.setUnsaved(false)
    expect(listeners.get('beforeunload')?.size).toBe(0)

    const seen: boolean[] = []
    const unsub = web.window.onSystemTheme(({ dark }) => seen.push(dark))
    for (const fn of themeListeners) fn({ matches: true })
    expect(seen).toEqual([true])
    unsub()
    expect(removeMql).toHaveBeenCalledOnce()
    expect(themeListeners).toHaveLength(0)
  })

  it('files 支持文本/二进制读取、大小超限拦截与 Blob 下载', async () => {
    const createdInputs: Array<{
      type: string
      accept: string
      files?: Array<{ name: string; size: number; text: () => Promise<string>; arrayBuffer: () => Promise<ArrayBuffer> }>
      onchange?: () => void
      oncancel?: () => void
      click: () => void
    }> = []
    const createdAnchors: Array<{ href: string; download: string; click: ReturnType<typeof vi.fn> }> = []

    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        if (tag === 'input') {
          const input = {
            type: '',
            accept: '',
            click: vi.fn()
          }
          createdInputs.push(input)
          return input
        }
        const anchor = { href: '', download: '', click: vi.fn() }
        createdAnchors.push(anchor)
        return anchor
      }
    })
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-1')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)

    const web = createWebHost()

    const textPromise = web.files.openFile({ filters: [{ name: 'CSV', extensions: ['csv'] }] })
    const textInput = createdInputs[0]
    expect(textInput.accept).toBe('.csv')
    textInput.files = [
      {
        name: 'keys.csv',
        size: 5,
        text: async () => 'k1,k2',
        arrayBuffer: async () => new TextEncoder().encode('k1,k2').buffer
      }
    ]
    textInput.onchange?.()
    await expect(textPromise).resolves.toEqual({
      canceled: false,
      name: 'keys.csv',
      size: 5,
      text: 'k1,k2'
    })

    const binPromise = web.files.openFile({ binary: true, maxBytes: 1024 })
    const binInput = createdInputs[1]
    binInput.files = [
      {
        name: 'a.bin',
        size: 3,
        text: async () => 'abc',
        arrayBuffer: async () => new Uint8Array([65, 66, 67]).buffer
      }
    ]
    binInput.onchange?.()
    await expect(binPromise).resolves.toEqual({
      canceled: false,
      name: 'a.bin',
      size: 3,
      base64: 'QUJD'
    })

    const bigPromise = web.files.openFile({ maxBytes: 1024 * 1024 })
    const bigInput = createdInputs[2]
    bigInput.files = [
      {
        name: 'huge.bin',
        size: 2 * 1024 * 1024,
        text: async () => '',
        arrayBuffer: async () => new ArrayBuffer(0)
      }
    ]
    bigInput.onchange?.()
    const bigRes = await bigPromise
    expect(bigRes.canceled).toBe(false)
    expect(bigRes.error).toContain('超过上限')

    const saveRes = await web.files.saveFile({ defaultName: 'out.txt', content: 'hello' })
    expect(saveRes).toEqual({ canceled: false, path: 'out.txt' })
    expect(createObjectURL).toHaveBeenCalledOnce()
    expect(createdAnchors[0].download).toBe('out.txt')
    expect(createdAnchors[0].click).toHaveBeenCalledOnce()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-1')
  })
})

describe('desktopHost 与 getHost 自动检测', () => {
  it('根据 window.traaHost 自动切换桌面与 Web 宿主并透传桥接方法', async () => {
    vi.stubGlobal('window', {})
    expect(getHost().isDesktop).toBe(false)

    const unsubTheme = vi.fn()
    const unsubClose = vi.fn()
    const mockBridge: TraaHostApi = {
      getStartupInfo: vi.fn().mockResolvedValue({
        platform: 'win32',
        version: '0.3.0',
        startupServerUrl: 'http://127.0.0.1:8080',
        systemDark: false
      }),
      getPreferences: vi.fn().mockResolvedValue({
        servers: [],
        theme: 'system',
        sidebarCollapsed: false
      }),
      savePreferences: vi.fn(async (next) => next),
      canStoreCredentials: vi.fn().mockResolvedValue(true),
      getSavedCredentials: vi.fn().mockResolvedValue({ username: 'root', password: 'secret' }),
      saveCredentials: vi.fn().mockResolvedValue(true),
      deleteCredentials: vi.fn().mockResolvedValue(undefined),
      listSavedCredentialUrls: vi.fn().mockResolvedValue(['http://127.0.0.1:8080::root']),
      httpRequest: vi.fn().mockResolvedValue({ ok: true, status: 200, body: '{}' }),
      windowControl: vi.fn().mockResolvedValue({ maximized: true }),
      setWindowMode: vi.fn().mockResolvedValue(undefined),
      setUnsaved: vi.fn().mockResolvedValue(undefined),
      openFile: vi.fn().mockResolvedValue({ canceled: true }),
      saveFile: vi.fn().mockResolvedValue({ canceled: false, path: 'C:/out.txt' }),
      onSystemTheme: vi.fn().mockReturnValue(unsubTheme),
      onConfirmClose: vi.fn().mockReturnValue(unsubClose)
    }

    vi.stubGlobal('window', { traaHost: mockBridge })
    const detected = getHost()
    expect(detected.isDesktop).toBe(true)
    expect(getHost()).toBe(detected)

    const desktop = createDesktopHost(mockBridge)
    expect((await desktop.getStartupInfo()).platform).toBe('win32')
    expect(await desktop.credentials.canStore()).toBe(true)
    expect(await desktop.credentials.listKeys()).toEqual(['http://127.0.0.1:8080::root'])
    expect(await desktop.window.control('toggle-maximize')).toEqual({ maximized: true })
    expect(desktop.window.onSystemTheme(() => undefined)).toBe(unsubTheme)
    expect(desktop.window.onConfirmClose(() => undefined)).toBe(unsubClose)
  })
})
