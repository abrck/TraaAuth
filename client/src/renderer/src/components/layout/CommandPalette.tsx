import { useEffect } from 'react'
import {
  Activity,
  AppWindow,
  Cpu,
  Database,
  FileCode2,
  FileText,
  FolderCode,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Server,
  Settings,
  Shield,
  Sparkles,
  TriangleAlert,
  Users
} from 'lucide-react'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator
} from '@/components/ui/command'
import {
  canSeeSoftwarePage,
  hasPermission,
  isOwnerUser,
  useAppStore
} from '@/store/useAppStore'
import { buildSoftwareNavItems } from '@/lib/softwarePages'

export function renderPageIcon(iconName?: string) {
  switch ((iconName || '').toLowerCase()) {
    case 'layout-dashboard':
      return <LayoutDashboard />
    case 'key-round':
      return <KeyRound />
    case 'users':
      return <Users />
    case 'cpu':
      return <Cpu />
    case 'file-text':
      return <FileText />
    case 'settings':
      return <Settings />
    case 'sparkles':
      return <Sparkles />
    case 'activity':
      return <Activity />
    case 'database':
      return <Database />
    case 'folder-code':
      return <FolderCode />
    case 'triangle-alert':
      return <TriangleAlert />
    case 'shield':
      return <Shield />
    default:
      return <FileCode2 />
  }
}

export function CommandPalette({ onRequestDisconnect }: { onRequestDisconnect: () => void }) {
  const {
    isWebMode,
    currentUser,
    commandPaletteOpen,
    setCommandPaletteOpen,
    connected,
    apps,
    activeSoftwareId,
    softwarePagesBySoftware,
    enterSoftware,
    setSoftwarePage,
    openSettings,
    runWithDraftGuard
  } = useAppStore()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        if (!connected) return
        e.preventDefault()
        setCommandPaletteOpen(!commandPaletteOpen)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [connected, commandPaletteOpen, setCommandPaletteOpen])

  const run = (label: string, fn: () => void) => {
    setCommandPaletteOpen(false)
    runWithDraftGuard(label, fn)
  }

  const owner = isOwnerUser(currentUser)
  const canResources = hasPermission(currentUser, 'resources')
  const pages = activeSoftwareId
    ? (softwarePagesBySoftware[activeSoftwareId] || []).filter((p) =>
        canSeeSoftwarePage(currentUser, p.perm)
      )
    : []

  const navItems = activeSoftwareId ? buildSoftwareNavItems(pages, canResources) : []

  return (
    <CommandDialog
      open={commandPaletteOpen}
      onOpenChange={setCommandPaletteOpen}
      title="命令面板"
      description="搜索软件、页面或设置"
    >
      <CommandInput placeholder="搜索软件、页面或设置…" />
      <CommandList>
        <CommandEmpty>无匹配项</CommandEmpty>

        {activeSoftwareId && navItems.length > 0 && (
          <CommandGroup heading="当前软件">
            {navItems.map((item) => (
              <CommandItem
                key={item.id}
                value={
                  item.page
                    ? `${item.label} ${item.page.slug} ${item.page.path}`
                    : `${item.label} ${item.id}`
                }
                onSelect={() => run(item.label, () => setSoftwarePage(item.id))}
              >
                {renderPageIcon(item.icon)}
                <span>{item.label}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}

        {apps.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="切换软件">
              {apps.map((app) => (
                <CommandItem
                  key={app.id}
                  value={`${app.name} ${app.id}`}
                  onSelect={() => run(app.name, () => enterSoftware(app.id))}
                >
                  <AppWindow />
                  <span>{app.name}</span>
                  <span className="ml-auto font-mono text-xs text-muted-foreground">
                    {app.id.slice(0, 8)}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        <CommandSeparator />
        <CommandGroup heading="设置与系统">
          <CommandItem
            onSelect={() => {
              setCommandPaletteOpen(false)
              openSettings('general')
            }}
          >
            <Settings />
            <span>打开设置</span>
          </CommandItem>
          {owner && (
            <>
              <CommandItem
                onSelect={() => {
                  setCommandPaletteOpen(false)
                  openSettings('members')
                }}
              >
                <Shield />
                <span>成员与权限</span>
              </CommandItem>
              <CommandItem
                onSelect={() => {
                  setCommandPaletteOpen(false)
                  openSettings('logs')
                }}
              >
                <Activity />
                <span>运行日志</span>
              </CommandItem>
              <CommandItem
                onSelect={() => {
                  setCommandPaletteOpen(false)
                  openSettings('schema')
                }}
              >
                <Database />
                <span>数据库结构</span>
              </CommandItem>
            </>
          )}
          {!isWebMode && (
            <CommandItem
              onSelect={() => {
                setCommandPaletteOpen(false)
                openSettings('servers')
              }}
            >
              <Server />
              <span>服务器账户</span>
            </CommandItem>
          )}
          <CommandItem
            onSelect={() => {
              setCommandPaletteOpen(false)
              onRequestDisconnect()
            }}
          >
            <LogOut />
            <span>退出登录</span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  )
}
