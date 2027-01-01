import React, { useEffect, useState } from 'react'
import { toast } from 'sonner'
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
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { deleteSoftware, getApiErrorMessage } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store/useAppStore'
import type { SoftwareSummary } from '@shared/types'

export function useLazyMount(open: boolean): boolean {
  const [mounted, setMounted] = useState(open)
  useEffect(() => {
    if (open) setMounted(true)
  }, [open])
  return mounted || open
}

export function DeleteSoftwareAlertDialog({
  software,
  onClose
}: {
  software: SoftwareSummary | null
  onClose: () => void
}) {
  const getCallOptions = useAppStore((s) => s.getCallOptions)
  const removeAppSummary = useAppStore((s) => s.removeAppSummary)
  const [deleting, setDeleting] = useState(false)

  return (
    <AlertDialog open={Boolean(software)} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除软件</AlertDialogTitle>
          <AlertDialogDescription>
            删除「{software?.name}」及其全部业务数据，此操作无法撤销。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={deleting}
            onClick={async () => {
              if (!software) return
              setDeleting(true)
              try {
                await deleteSoftware(getCallOptions(), software)
                removeAppSummary(software.id)
                toast.success(`已删除「${software.name}」`)
                onClose()
              } catch (err) {
                toast.error(getApiErrorMessage(err, '删除失败'))
              } finally {
                setDeleting(false)
              }
            }}
          >
            {deleting && <Spinner data-icon="inline-start" />}
            删除
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export interface SidebarDialogNavItem<T extends string> {
  id: T
  label: string
  icon: React.ReactNode
}

export function SidebarDialogLayout<T extends string>({
  open,
  onClose,
  title,
  description,
  sidebarHeader,
  navItems,
  activeId,
  onSelect,
  contentClassName,
  children
}: {
  open: boolean
  onClose: () => void
  title: string
  description: string
  sidebarHeader: React.ReactNode
  navItems: Array<SidebarDialogNavItem<T>>
  activeId: T
  onSelect: (id: T) => void
  contentClassName?: string
  children: React.ReactNode
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className={cn(
          'flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0',
          contentClassName
        )}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">{description}</DialogDescription>

        {open && (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            <nav className="flex w-44 shrink-0 flex-col border-r bg-sidebar/60 p-3">
              {sidebarHeader}
              <div className="flex flex-col gap-1 overflow-y-auto">
                {navItems.map((item) => {
                  const active = activeId === item.id
                  return (
                    <Button
                      key={item.id}
                      type="button"
                      variant={active ? 'secondary' : 'ghost'}
                      size="sm"
                      onClick={() => onSelect(item.id)}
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

            {children}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
