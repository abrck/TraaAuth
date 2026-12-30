import { ChevronLeft, ChevronRight } from 'lucide-react'
import { toast } from 'sonner'
import logoUrl from '@assets/traaauth.svg'
import { Button } from '@/components/ui/button'
import {
  Menubar,
  MenubarContent,
  MenubarGroup,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarShortcut,
  MenubarTrigger
} from '@/components/ui/menubar'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { getHost } from '@/host'
import { cn } from '@/lib/utils'
import { isOwnerUser, useAppStore } from '@/store/useAppStore'

export function WorkspaceHeader({
  canManageSoftware,
  canGoBack,
  canGoForward,
  onCreateSoftware,
  onRequestDisconnect
}: {
  canManageSoftware: boolean
  canGoBack: boolean
  canGoForward: boolean
  onCreateSoftware: () => void
  onRequestDisconnect: () => void
}) {
  const {
    isWebMode,
    platform,
    currentUser,
    preferences,
    refreshApps,
    navigateBack,
    navigateForward,
    updatePreferences,
    openSettings,
    runWithDraftGuard
  } = useAppStore()

  const owner = isOwnerUser(currentUser)
  const isMac = !isWebMode && platform === 'darwin'
  const showWinOverlayGap = !isWebMode && !isMac

  return (
    <header
      className={cn(
        !isWebMode && 'app-drag',
        'flex h-11 w-full shrink-0 items-center gap-1.5 bg-sidebar px-3 select-none',
        showWinOverlayGap && 'pr-[148px]'
      )}
    >
      <div className={cn('app-no-drag flex min-w-0 items-center gap-1', isMac && 'pl-16')}>
        <img src={logoUrl} alt="TraaAuth" className="mr-1 size-[18px] shrink-0" />
        <SidebarTrigger />
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          disabled={!canGoBack}
          aria-label="后退"
          title="后退 (Alt+←)"
          onClick={() => runWithDraftGuard('后退', navigateBack)}
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          disabled={!canGoForward}
          aria-label="前进"
          title="前进 (Alt+→)"
          onClick={() => runWithDraftGuard('前进', navigateForward)}
        >
          <ChevronRight />
        </Button>

        <Menubar className="ml-0.5 h-auto gap-0.5 border-none bg-transparent p-0 shadow-none">
          <MenubarMenu>
            <MenubarTrigger className="h-7 rounded-md px-2 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-accent-foreground">
              文件
            </MenubarTrigger>
            <MenubarContent>
              <MenubarGroup>
                {canManageSoftware && (
                  <MenubarItem onSelect={onCreateSoftware}>新建软件</MenubarItem>
                )}
                <MenubarItem
                  onSelect={() => void refreshApps().catch((e) => toast.error(e.message))}
                >
                  刷新软件列表
                </MenubarItem>
              </MenubarGroup>
              <MenubarSeparator />
              <MenubarGroup>
                <MenubarItem onSelect={() => openSettings('general')}>
                  设置
                  <MenubarShortcut>Ctrl+,</MenubarShortcut>
                </MenubarItem>
              </MenubarGroup>
              <MenubarSeparator />
              <MenubarGroup>
                <MenubarItem onSelect={onRequestDisconnect}>退出登录</MenubarItem>
                {!isWebMode && (
                  <MenubarItem onSelect={() => void getHost().window.control('close')}>
                    关闭窗口
                    <MenubarShortcut>Alt+F4</MenubarShortcut>
                  </MenubarItem>
                )}
              </MenubarGroup>
            </MenubarContent>
          </MenubarMenu>

          <MenubarMenu>
            <MenubarTrigger className="h-7 rounded-md px-2 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-accent-foreground">
              视图
            </MenubarTrigger>
            <MenubarContent>
              <MenubarGroup>
                <MenubarItem
                  onSelect={() =>
                    void updatePreferences({ sidebarCollapsed: !preferences.sidebarCollapsed })
                  }
                >
                  {preferences.sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
                  <MenubarShortcut>Ctrl+B</MenubarShortcut>
                </MenubarItem>
              </MenubarGroup>
              <MenubarSeparator />
              <MenubarGroup>
                <MenubarItem
                  disabled={!canGoBack}
                  onSelect={() => runWithDraftGuard('后退', navigateBack)}
                >
                  后退
                  <MenubarShortcut>Alt+←</MenubarShortcut>
                </MenubarItem>
                <MenubarItem
                  disabled={!canGoForward}
                  onSelect={() => runWithDraftGuard('前进', navigateForward)}
                >
                  前进
                  <MenubarShortcut>Alt+→</MenubarShortcut>
                </MenubarItem>
              </MenubarGroup>
              <MenubarSeparator />
              <MenubarGroup>
                <MenubarItem
                  onSelect={() => runWithDraftGuard('重新加载', () => window.location.reload())}
                >
                  重新加载界面
                </MenubarItem>
              </MenubarGroup>
            </MenubarContent>
          </MenubarMenu>

          <MenubarMenu>
            <MenubarTrigger className="h-7 rounded-md px-2 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-accent-foreground">
              帮助
            </MenubarTrigger>
            <MenubarContent>
              <MenubarGroup>
                {owner && (
                  <MenubarItem onSelect={() => openSettings('logs')}>运行日志</MenubarItem>
                )}
              </MenubarGroup>
              <MenubarSeparator />
              <MenubarGroup>
                <MenubarItem onSelect={() => openSettings('about')}>关于 TraaAuth</MenubarItem>
              </MenubarGroup>
            </MenubarContent>
          </MenubarMenu>
        </Menubar>
      </div>
    </header>
  )
}
