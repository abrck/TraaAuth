import { useEffect, useRef, useState } from 'react'
import { Toaster } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Spinner } from '@/components/ui/spinner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { TitleBar } from '@/components/layout/TitleBar'
import { WorkspaceShell } from '@/components/layout/WorkspaceShell'
import { CommandPalette } from '@/components/layout/CommandPalette'
import { ReauthModal } from '@/components/layout/ReauthModal'
import { LoginPage } from '@/pages/LoginPage'
import { selectEffectiveDark, useAppStore } from '@/store/useAppStore'

export function App() {
  const {
    initialized,
    isWebMode,
    connected,
    dirtyCount,
    pendingGuardedAction,
    bootstrap,
    setSystemDark,
    disconnect,
    runWithDraftGuard,
    confirmGuardedAction,
    cancelGuardedAction
  } = useAppStore()
  const dark = useAppStore(selectEffectiveDark)
  const [confirmCloseWindow, setConfirmCloseWindow] = useState(false)
  const prevConnectedRef = useRef<boolean | null>(null)

  useEffect(() => {
    void bootstrap()
  }, [bootstrap])

  useEffect(() => {
    if (window.traaHost) {
      return window.traaHost.onSystemTheme((s) => setSystemDark(s.dark))
    }
    if (typeof window !== 'undefined' && window.matchMedia) {
      const mql = window.matchMedia('(prefers-color-scheme: dark)')
      const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    }
    return undefined
  }, [setSystemDark])

  useEffect(() => {
    return window.traaHost?.onConfirmClose(() => {
      setConfirmCloseWindow(true)
    })
  }, [])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  }, [dark])

  useEffect(() => {
    void window.traaHost?.setUnsaved(dirtyCount > 0)
  }, [dirtyCount])

  useEffect(() => {
    if (!initialized || isWebMode) return
    if (prevConnectedRef.current === connected) return
    prevConnectedRef.current = connected
    void window.traaHost?.setWindowMode(connected ? 'workspace' : 'login')
  }, [initialized, isWebMode, connected])

  const requestDisconnect = () => {
    runWithDraftGuard('退出登录', disconnect)
  }

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex h-full w-full flex-col overflow-hidden bg-background text-foreground">
        {!initialized ? (
          <>
            <TitleBar />
            <div className="flex flex-1 items-center justify-center">
              <Spinner className="size-6 text-muted-foreground" />
            </div>
          </>
        ) : connected ? (
          <WorkspaceShell onRequestDisconnect={requestDisconnect} />
        ) : (
          <>
            <TitleBar />
            <LoginPage />
          </>
        )}

        <CommandPalette onRequestDisconnect={requestDisconnect} />
        <ReauthModal />

        <AlertDialog
          open={Boolean(pendingGuardedAction)}
          onOpenChange={(open) => {
            if (!open) cancelGuardedAction()
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>有未保存的草稿</AlertDialogTitle>
              <AlertDialogDescription>
                当前有 {dirtyCount} 个文件未保存，继续{pendingGuardedAction?.label || '切换'}会丢弃未保存的改动。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={confirmGuardedAction}>
                放弃并继续
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={confirmCloseWindow} onOpenChange={setConfirmCloseWindow}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>有未保存的草稿</AlertDialogTitle>
              <AlertDialogDescription>
                当前有 {dirtyCount} 个文件未保存，关闭窗口会丢弃未保存的改动。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  setConfirmCloseWindow(false)
                  void window.traaHost?.windowControl('force-close')
                }}
              >
                仍然关闭
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <Toaster position="bottom-right" theme={dark ? 'dark' : 'light'} richColors />
      </div>
    </TooltipProvider>
  )
}
