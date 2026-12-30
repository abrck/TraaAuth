import React from 'react'
import { Activity, Info, Server, Shield, SlidersHorizontal, User } from 'lucide-react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { AboutTab, AccountTab, GeneralTab } from './settings/GeneralAndAccountTabs'
import { LogsTab } from './settings/LogsTab'
import { MembersTab } from './settings/MembersTab'
import { ServersTab } from './settings/ServersTab'
import { isOwnerUser, useAppStore, type SettingsTabId } from '@/store/useAppStore'

export function SettingsDialog({ onRequestDisconnect }: { onRequestDisconnect: () => void }) {
  const {
    isWebMode,
    currentUser,
    settingsDialogOpen,
    settingsTab,
    openSettings,
    closeSettings
  } = useAppStore()

  const owner = isOwnerUser(currentUser)

  const navItems: Array<{ id: SettingsTabId; label: string; icon: React.ReactNode }> = [
    { id: 'general', label: '通用', icon: <SlidersHorizontal data-icon="inline-start" /> },
    { id: 'account', label: '我的账户', icon: <User data-icon="inline-start" /> },
    ...(owner
      ? [{ id: 'members' as const, label: '成员与权限', icon: <Shield data-icon="inline-start" /> }]
      : []),
    ...(!isWebMode
      ? [{ id: 'servers' as const, label: '服务器账户', icon: <Server data-icon="inline-start" /> }]
      : []),
    ...(owner
      ? [{ id: 'logs' as const, label: '运行日志', icon: <Activity data-icon="inline-start" /> }]
      : []),
    { id: 'about', label: '关于', icon: <Info data-icon="inline-start" /> }
  ]

  const effectiveTab = navItems.some((n) => n.id === settingsTab) ? settingsTab : 'general'
  const isFullHeightTab = effectiveTab === 'logs'

  return (
    <Dialog
      open={settingsDialogOpen}
      onOpenChange={(open) => {
        if (!open) closeSettings()
      }}
    >
      <DialogContent className="flex h-[600px] max-h-[85vh] max-w-[860px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[860px]">
        <DialogTitle className="sr-only">设置</DialogTitle>
        <DialogDescription className="sr-only">系统设置、权限管理与诊断工具</DialogDescription>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <nav className="flex w-48 shrink-0 flex-col border-r bg-sidebar/60 p-3">
            <div className="px-2.5 pb-2.5 text-sm font-semibold text-foreground">设置</div>
            <div className="flex flex-col gap-1 overflow-y-auto">
              {navItems.map((item) => {
                const active = effectiveTab === item.id
                return (
                  <Button
                    key={item.id}
                    type="button"
                    variant={active ? 'secondary' : 'ghost'}
                    size="sm"
                    onClick={() => openSettings(item.id)}
                    className={cn(
                      'w-full justify-start',
                      active ? 'font-medium' : 'font-normal text-muted-foreground'
                    )}
                  >
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </Button>
                )
              })}
            </div>
          </nav>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {isFullHeightTab ? (
              <div className="flex min-h-0 flex-1 flex-col p-6">
                {effectiveTab === 'logs' && <LogsTab />}
              </div>
            ) : (
              <ScrollArea className="min-h-0 flex-1">
                <div className="p-6">
                  {effectiveTab === 'general' && <GeneralTab />}
                  {effectiveTab === 'account' && (
                    <AccountTab onRequestDisconnect={onRequestDisconnect} />
                  )}
                  {effectiveTab === 'members' && owner && <MembersTab />}
                  {effectiveTab === 'servers' && !isWebMode && <ServersTab />}
                  {effectiveTab === 'about' && <AboutTab />}
                </div>
              </ScrollArea>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
