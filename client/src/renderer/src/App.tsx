import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { Toaster } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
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
import { getHost } from '@/host'
import { LoginPage } from '@/pages/LoginPage'
import { selectEffectiveDark, useAppStore } from '@/store/useAppStore'

const WorkspaceShell = lazy(() =>
  import('@/components/layout/WorkspaceShell').then((m) => ({
    default: m.WorkspaceShell
  }))
)
const ReauthModal = lazy(() =>
  import('@/components/layout/ReauthModal').then((m) => ({
    default: m.ReauthModal
  }))
)

export function App() {
  const {
    initialized,
    isWebMode,
    connected,
    reauthOpen,
    dirtyCount,
    pendingGuardedAction,
    bootstrap,
    setSystemDark,
    disconnect,
    runWithDraftGuard,
    confirmGuardedAction,
    cancelGuardedAction
  } = useAppStore(
    useShallow((s) => ({
      initialized: s.initialized,
      isWebMode: s.isWebMode,
      connected: s.connected,
      reauthOpen: s.reauthOpen,
      dirtyCount: s.dirtyCount,
      pendingGuardedAction: s.pendingGuardedAction,
      bootstrap: s.bootstrap,
      setSystemDark: s.setSystemDark,
      disconnect: s.disconnect,
      runWithDraftGuard: s.runWithDraftGuard,
      confirmGuardedAction: s.confirmGuardedAction,
      cancelGuardedAction: s.cancelGuardedAction
    }))
  )
  const dark = useAppStore(selectEffectiveDark)
  const [confirmCloseWindow, setConfirmCloseWindow] = useState(false)
  const [reauthMounted, setReauthMounted] = useState(reauthOpen)
  const prevConnectedRef = useRef<boolean | null>(null)

  useEffect(() => {
    if (reauthOpen) setReauthMounted(true)
  }, [reauthOpen])

  useEffect(() => {
    void bootstrap()
  }, [bootstrap])

  useEffect(() => {
    return getHost().window.onSystemTheme((s) => setSystemDark(s.dark))
  }, [setSystemDark])

  useEffect(() => {
    return getHost().window.onConfirmClose(() => {
      setConfirmCloseWindow(true)
    })
  }, [])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  }, [dark])

  useEffect(() => {
    void getHost().window.setUnsaved(dirtyCount > 0)
  }, [dirtyCount])

  useEffect(() => {
    if (!initialized || isWebMode) return
    if (prevConnectedRef.current === connected) return
    prevConnectedRef.current = connected
    void getHost().window.setMode(connected ? 'workspace' : 'login')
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
          <Suspense
            fallback={
              <>
                <TitleBar />
                <div className="flex flex-1 items-center justify-center">
                  <Spinner className="size-6 text-muted-foreground" />
                </div>
              </>
            }
          >
            <WorkspaceShell onRequestDisconnect={requestDisconnect} />
          </Suspense>
        ) : (
          <>
            <TitleBar />
            <LoginPage />
          </>
        )}

        {(reauthMounted || reauthOpen) && (
          <Suspense fallback={null}>
            <ReauthModal />
          </Suspense>
        )}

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
                  void getHost().window.control('force-close')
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
