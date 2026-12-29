import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AppWindow,
  Code2,
  Cpu,
  Database,
  FileText,
  Globe,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Moon,
  Search,
  Server,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  TriangleAlert,
  Users
} from 'lucide-react'
import { useAppStore } from '@/store/useAppStore'
import { cn } from '@/components/ui/Primitives'

interface CommandItem {
  id: string
  group: string
  title: string
  subtitle?: string
  icon: React.ReactNode
  run: () => void
}

export function CommandPalette({ onRequestDisconnect }: { onRequestDisconnect: () => void }) {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    connected,
    apps,
    activeSoftwareId,
    customPagesBySoftware,
    enterSoftware,
    exitSoftware,
    setMainPage,
    setSoftwarePage,
    updatePreferences
  } = useAppStore()

  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        if (!connected) return
        e.preventDefault()
        setCommandPaletteOpen(!commandPaletteOpen)
      }
    }
    window.addEventListener('keydown', onGlobalKey)
    return () => window.removeEventListener('keydown', onGlobalKey)
  }, [connected, commandPaletteOpen, setCommandPaletteOpen])

  useEffect(() => {
    if (commandPaletteOpen) {
      setQuery('')
      setSelectedIndex(0)
      setTimeout(() => inputRef.current?.focus(), 10)
    }
  }, [commandPaletteOpen])

  const items = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = []
    if (activeSoftwareId) {
      const swPages: Array<{ id: Parameters<typeof setSoftwarePage>[0]; label: string; icon: React.ReactNode }> = [
        { id: 'overview', label: '概览', icon: <LayoutDashboard className="h-4 w-4" /> },
        { id: 'licenses', label: '卡密管理', icon: <KeyRound className="h-4 w-4" /> },
        { id: 'sessions', label: '在线会话', icon: <Users className="h-4 w-4" /> },
        { id: 'devices', label: '绑定设备', icon: <Cpu className="h-4 w-4" /> },
        { id: 'audit', label: '操作记录', icon: <FileText className="h-4 w-4" /> },
        { id: 'integration', label: '终端接入', icon: <Globe className="h-4 w-4" /> },
        { id: 'settings', label: '软件设置', icon: <Settings className="h-4 w-4" /> },
        { id: 'resources', label: '资源与代码工作台', icon: <Code2 className="h-4 w-4" /> },
        { id: 'data', label: '业务数据', icon: <Database className="h-4 w-4" /> },
        { id: 'modules', label: '业务模块测试台', icon: <Terminal className="h-4 w-4" /> },
        { id: 'diagnostics', label: '运行诊断', icon: <TriangleAlert className="h-4 w-4" /> }
      ]
      for (const p of swPages) {
        list.push({
          id: `sw-page-${p.id}`,
          group: '当前软件',
          title: p.label,
          icon: p.icon,
          run: () => setSoftwarePage(p.id)
        })
      }
      const customs = customPagesBySoftware[activeSoftwareId] || []
      for (const cp of customs) {
        list.push({
          id: `cp-${cp.id}`,
          group: '自定义页面',
          title: cp.title,
          subtitle: cp.path,
          icon: <Sparkles className="h-4 w-4 text-brand" />,
          run: () => setSoftwarePage(cp.id as `custom:${string}`)
        })
      }
    }

    for (const app of apps) {
      list.push({
        id: `enter-${app.id}`,
        group: '切换软件',
        title: app.name,
        subtitle: app.id,
        icon: <AppWindow className="h-4 w-4" />,
        run: () => enterSoftware(app.id)
      })
    }

    list.push(
      {
        id: 'main-software',
        group: '主工作台',
        title: '管理软件',
        icon: <LayoutDashboard className="h-4 w-4" />,
        run: () => exitSoftware('software')
      },
      {
        id: 'main-servers',
        group: '主工作台',
        title: '管理服务器',
        icon: <Server className="h-4 w-4" />,
        run: () => setMainPage('servers')
      },
      {
        id: 'main-logs',
        group: '主工作台',
        title: '运行日志',
        icon: <Activity className="h-4 w-4" />,
        run: () => setMainPage('logs')
      },
      {
        id: 'main-schema',
        group: '主工作台',
        title: '数据库结构',
        icon: <Database className="h-4 w-4" />,
        run: () => setMainPage('schema')
      },
      {
        id: 'main-workbench',
        group: '主工作台',
        title: '工作台资源',
        icon: <Code2 className="h-4 w-4" />,
        run: () => setMainPage('workbench-resources')
      },
      {
        id: 'theme-light',
        group: '偏好与操作',
        title: '切换到浅色主题',
        icon: <Sun className="h-4 w-4" />,
        run: () => void updatePreferences({ theme: 'light' })
      },
      {
        id: 'theme-dark',
        group: '偏好与操作',
        title: '切换到深色主题',
        icon: <Moon className="h-4 w-4" />,
        run: () => void updatePreferences({ theme: 'dark' })
      },
      {
        id: 'disconnect',
        group: '偏好与操作',
        title: '断开当前服务器连接',
        icon: <LogOut className="h-4 w-4" />,
        run: onRequestDisconnect
      }
    )

    return list
  }, [
    activeSoftwareId,
    apps,
    customPagesBySoftware,
    enterSoftware,
    exitSoftware,
    setMainPage,
    setSoftwarePage,
    updatePreferences,
    onRequestDisconnect
  ])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        (item.subtitle && item.subtitle.toLowerCase().includes(q))
    )
  }, [items, query])

  if (!commandPaletteOpen) return null

  const execute = (item: CommandItem) => {
    setCommandPaletteOpen(false)
    item.run()
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 pt-[14vh] px-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setCommandPaletteOpen(false)
      }}
    >
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-border-strong bg-elevated shadow-2xl">
        <div className="flex items-center gap-2.5 border-b border-border px-4 py-3">
          <Search className="h-4 w-4 text-muted shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setSelectedIndex(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setCommandPaletteOpen(false)
              } else if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSelectedIndex((i) => Math.min(i + 1, Math.max(filtered.length - 1, 0)))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSelectedIndex((i) => Math.max(i - 1, 0))
              } else if (e.key === 'Enter' && filtered[selectedIndex]) {
                e.preventDefault()
                execute(filtered[selectedIndex])
              }
            }}
            placeholder="输入页面名称、软件名称或快捷操作…"
            className="flex-1 bg-transparent text-sm text-fg placeholder:text-muted focus:outline-none"
          />
          <kbd className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted">未找到匹配的页面或操作</div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={() => execute(item)}
                className={cn(
                  'flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-[13px] transition-colors cursor-pointer',
                  idx === selectedIndex
                    ? 'bg-brand-soft text-fg'
                    : 'text-fg-secondary hover:bg-surface-hover'
                )}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className={cn('shrink-0', idx === selectedIndex ? 'text-brand' : 'text-muted')}>
                    {item.icon}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate font-medium">{item.title}</div>
                    {item.subtitle && (
                      <div className="truncate font-mono text-[11px] text-muted">
                        {item.subtitle}
                      </div>
                    )}
                  </div>
                </div>
                <span className="shrink-0 text-[11px] text-muted">{item.group}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
