import { useAppStore } from '@/store/useAppStore'

export function TitleBar() {
  const isWebMode = useAppStore((s) => s.isWebMode)
  if (isWebMode) return null

  return <header className="app-drag h-11 shrink-0 select-none" />
}
