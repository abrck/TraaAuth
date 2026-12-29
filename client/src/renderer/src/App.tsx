import React, { useEffect, useState } from 'react'
import { Toaster } from 'sonner'
import { TitleBar } from '@/components/layout/TitleBar'
import { WorkspaceShell } from '@/components/layout/WorkspaceShell'
import { CommandPalette } from '@/components/layout/CommandPalette'
import { ReauthModal } from '@/components/layout/ReauthModal'
import { ConfirmDialog } from '@/components/ui/Overlay'
import { Spinner } from '@/components/ui/Primitives'
import { LoginPage } from '@/pages/LoginPage'
import { selectEffectiveDark, useAppStore } from '@/store/useAppStore'

export function App() {
  const {
    initialized,
    connected,
    dirtyCount,
    bootstrap,
    setSystemDark,
    disconnect
  } = useAppStore()
  const dark = useAppStore(selectEffectiveDark)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)

  useEffect(() => {
    void bootstrap()
  }, [bootstrap])

  useEffect(() => {
    return window.traaHost?.onSystemTheme((s) => setSystemDark(s.dark))
  }, [setSystemDark])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])

  const requestDisconnect = () => {
    if (dirtyCount > 0) {
      setConfirmDisconnect(true)
    } else {
      disconnect()
    }
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-bg text-fg">
      <TitleBar onRequestDisconnect={requestDisconnect} />

      {!initialized ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner label="正在初始化工作台…" />
        </div>
      ) : connected ? (
        <WorkspaceShell />
      ) : (
        <LoginPage />
      )}

      <CommandPalette onRequestDisconnect={requestDisconnect} />
      <ReauthModal />

      <ConfirmDialog
        open={confirmDisconnect}
        onClose={() => setConfirmDisconnect(false)}
        onConfirm={() => {
          setConfirmDisconnect(false)
          disconnect()
        }}
        title="存在未保存的修改"
        description={`当前有 ${dirtyCount} 个文件草稿尚未保存，断开连接将丢弃这些未保存的改动，确认继续？`}
        confirmLabel="仍然断开"
        danger
      />

      <Toaster
        position="bottom-right"
        theme={dark ? 'dark' : 'light'}
        richColors
        toastOptions={{
          style: { fontSize: '13px' }
        }}
      />
    </div>
  )
}
