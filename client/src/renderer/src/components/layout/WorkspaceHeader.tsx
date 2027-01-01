import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import logoUrl from '@assets/traaauth.svg'
import { Button } from '@/components/ui/button'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store/useAppStore'

export function WorkspaceHeader({
  canGoBack,
  canGoForward
}: {
  canGoBack: boolean
  canGoForward: boolean
}) {
  const { isWebMode, platform, navigateBack, navigateForward, runWithDraftGuard } = useAppStore(
    useShallow((s) => ({
      isWebMode: s.isWebMode,
      platform: s.platform,
      navigateBack: s.navigateBack,
      navigateForward: s.navigateForward,
      runWithDraftGuard: s.runWithDraftGuard
    }))
  )

  const isMac = !isWebMode && platform === 'darwin'
  const showWinOverlayGap = !isWebMode && !isMac

  return (
    <header
      className={cn(
        !isWebMode && 'app-drag',
        'flex h-11 w-full shrink-0 items-center bg-sidebar px-3 select-none',
        showWinOverlayGap && 'pr-[148px]'
      )}
    >
      <div className={cn('app-no-drag flex items-center gap-1', isMac && 'pl-16')}>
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
      </div>
    </header>
  )
}
