import { Info, Server, SlidersHorizontal, User } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SidebarDialogLayout, type SidebarDialogNavItem } from './DialogPrimitives'
import { AboutTab, AccountTab, GeneralTab } from './settings/GeneralAndAccountTabs'
import { ServersTab } from './settings/ServersTab'
import { useAppStore, type SettingsTabId } from '@/store/useAppStore'

export function SettingsDialog({ onRequestDisconnect }: { onRequestDisconnect: () => void }) {
  const {
    isWebMode,
    settingsDialogOpen,
    settingsTab,
    openSettings,
    closeSettings
  } = useAppStore(
    useShallow((s) => ({
      isWebMode: s.isWebMode,
      settingsDialogOpen: s.settingsDialogOpen,
      settingsTab: s.settingsTab,
      openSettings: s.openSettings,
      closeSettings: s.closeSettings
    }))
  )

  const navItems: Array<SidebarDialogNavItem<SettingsTabId>> = [
    { id: 'general', label: '通用', icon: <SlidersHorizontal data-icon="inline-start" /> },
    { id: 'account', label: '我的账户', icon: <User data-icon="inline-start" /> },
    ...(!isWebMode
      ? [{ id: 'servers' as const, label: '服务器账户', icon: <Server data-icon="inline-start" /> }]
      : []),
    { id: 'about', label: '关于', icon: <Info data-icon="inline-start" /> }
  ]

  const effectiveTab = navItems.some((n) => n.id === settingsTab) ? settingsTab : 'general'

  return (
    <SidebarDialogLayout
      open={settingsDialogOpen}
      onClose={closeSettings}
      title="设置"
      description="偏好设置与账户管理"
      sidebarHeader={<div className="px-2.5 pb-2.5 text-sm font-semibold text-foreground">设置</div>}
      navItems={navItems}
      activeId={effectiveTab}
      onSelect={openSettings}
      contentClassName="h-[500px] max-w-[680px] sm:max-w-[680px]"
    >
      <ScrollArea className="min-h-0 min-w-0 flex-1">
        <div className="p-6">
          {effectiveTab === 'general' && <GeneralTab />}
          {effectiveTab === 'account' && (
            <AccountTab onRequestDisconnect={onRequestDisconnect} />
          )}
          {effectiveTab === 'servers' && !isWebMode && <ServersTab />}
          {effectiveTab === 'about' && <AboutTab />}
        </div>
      </ScrollArea>
    </SidebarDialogLayout>
  )
}
