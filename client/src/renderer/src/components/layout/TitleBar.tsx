import React, { useEffect, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Command,
  LogOut,
  Minus,
  Monitor,
  Moon,
  Search,
  Square,
  Sun,
  X
} from 'lucide-react'
import { BrandLogo, cn } from '@/components/ui/Primitives'
import { useAppStore } from '@/store/useAppStore'
import type { ThemePreference } from '@shared/types'

export function TitleBar({ onRequestDisconnect }: { onRequestDisconnect: () => void }) {
  const {
    platform,
    connected,
    brand,
    apps,
    activeSoftwareId,
    preferences,
    updatePreferences,
    exitSoftware,
    enterSoftware,
    setCommandPaletteOpen
  } = useAppStore()

  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    if (!window.traaHost) return
    return window.traaHost.onWindowState((s) => setMaximized(s.maximized))
  }, [])

  const activeSoftware = apps.find((a) => a.id === activeSoftwareId)

  const cycleTheme = () => {
    const order: ThemePreference[] = ['system', 'light', 'dark']
    const next = order[(order.indexOf(preferences.theme) + 1) % order.length]
    void updatePreferences({ theme: next })
  }

  const themeIcon =
    preferences.theme === 'dark' ? (
      <Moon className="h-3.5 w-3.5" />
    ) : preferences.theme === 'light' ? (
      <Sun className="h-3.5 w-3.5" />
    ) : (
      <Monitor className="h-3.5 w-3.5" />
    )

  const themeLabel =
    preferences.theme === 'dark'
      ? '深色主题'
      : preferences.theme === 'light'
        ? '浅色主题'
        : '跟随系统'

  const isMac = platform === 'darwin'

  return (
    <header className="app-drag relative z-30 flex h-10 shrink-0 items-center justify-between border-b border-border bg-sidebar/90 px-3 select-none">
      {/* 左侧品牌与面包屑 */}
      <div className={cn('app-no-drag flex items-center gap-1.5 min-w-0', isMac && 'pl-16')}>
        <button
          type="button"
          onClick={() => connected && exitSoftware('software')}
          className={cn(
            'flex items-center gap-2 rounded-md px-1.5 py-1 text-[13px] font-semibold text-fg transition-colors',
            connected && 'hover:bg-surface-hover cursor-pointer'
          )}
        >
          <BrandLogo className="h-4 w-4 text-brand shrink-0" />
          <span className="truncate max-w-[140px]">{connected ? brand : 'TraaAuth'}</span>
        </button>

        {connected && activeSoftware && (
          <>
            <ChevronRight className="h-3.5 w-3.5 text-muted shrink-0" />
            <div className="relative">
              <button
                type="button"
                onClick={() => setSwitcherOpen((v) => !v)}
                className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] font-medium text-fg hover:bg-surface-hover transition-colors cursor-pointer"
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    activeSoftware.enabled ? 'bg-success' : 'bg-muted'
                  )}
                />
                <span className="max-w-[180px] truncate">{activeSoftware.name}</span>
                <ChevronDown className="h-3.5 w-3.5 text-muted" />
              </button>

              {switcherOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setSwitcherOpen(false)}
                  />
                  <div className="absolute left-0 top-full z-50 mt-1.5 w-64 rounded-xl border border-border-strong bg-elevated p-1.5 shadow-xl">
                    <div className="px-2 py-1 text-[11px] font-medium text-muted">切换软件</div>
                    <div className="max-h-64 overflow-y-auto">
                      {apps.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setSwitcherOpen(false)
                            if (item.id !== activeSoftwareId) {
                              enterSoftware(item.id)
                            }
                          }}
                          className={cn(
                            'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer',
                            item.id === activeSoftwareId
                              ? 'bg-brand-soft text-brand font-medium'
                              : 'text-fg hover:bg-surface-hover'
                          )}
                        >
                          <span className="truncate">{item.name}</span>
                          <span
                            className={cn(
                              'h-1.5 w-1.5 rounded-full shrink-0 ml-2',
                              item.enabled ? 'bg-success' : 'bg-muted'
                            )}
                          />
                        </button>
                      ))}
                    </div>
                    <div className="mt-1 border-t border-border pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setSwitcherOpen(false)
                          exitSoftware('software')
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-muted hover:bg-surface-hover hover:text-fg cursor-pointer"
                      >
                        返回管理软件
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {/* 中间命令面板触发条 */}
      {connected && (
        <div className="app-no-drag hidden md:flex items-center">
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            className="flex h-7 w-72 items-center justify-between rounded-lg border border-border bg-bg/75 px-2.5 text-xs text-muted hover:border-border-strong hover:text-fg transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5 truncate">
              <Search className="h-3.5 w-3.5" />
              <span>搜索页面、软件或操作…</span>
            </span>
            <kbd className="inline-flex items-center gap-0.5 rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px]">
              <Command className="h-2.5 w-2.5" />K
            </kbd>
          </button>
        </div>
      )}

      {/* 右侧快捷控制与窗口控制 */}
      <div className="app-no-drag flex items-center gap-1">
        <button
          type="button"
          onClick={cycleTheme}
          title={`切换主题（当前：${themeLabel}）`}
          aria-label={`切换主题，当前${themeLabel}`}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-fg transition-colors cursor-pointer"
        >
          {themeIcon}
        </button>

        {connected && (
          <button
            type="button"
            onClick={onRequestDisconnect}
            title="断开当前服务器连接"
            aria-label="断开连接"
            className="flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted hover:bg-surface-hover hover:text-fg transition-colors cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">断开</span>
          </button>
        )}

        {!isMac && (
          <div className="ml-1 flex items-center border-l border-border pl-1">
            <button
              type="button"
              onClick={() => void window.traaHost?.windowControl('minimize')}
              aria-label="最小化窗口"
              className="flex h-7 w-8 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-fg cursor-pointer"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void window.traaHost?.windowControl('toggle-maximize')}
              aria-label={maximized ? '还原窗口' : '最大化窗口'}
              className="flex h-7 w-8 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-fg cursor-pointer"
            >
              <Square className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => void window.traaHost?.windowControl('close')}
              aria-label="关闭窗口"
              className="flex h-7 w-8 items-center justify-center rounded-md text-muted hover:bg-danger hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  )
}
