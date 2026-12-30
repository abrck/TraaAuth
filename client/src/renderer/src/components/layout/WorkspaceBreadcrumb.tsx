import { Check } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbSeparator
} from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { renderPageIcon } from '@/components/layout/PageIcon'
import { buildSoftwareNavItems } from '@/lib/sandbox'
import { useAppStore } from '@/store/useAppStore'
import type { SoftwarePageMeta, SoftwareSummary } from '@shared/types'

export function WorkspaceBreadcrumb({
  activeSoftware,
  sortedApps,
  activeVisiblePages,
  activeContextLabel,
  canUseResources
}: {
  activeSoftware: SoftwareSummary
  sortedApps: SoftwareSummary[]
  activeVisiblePages: SoftwarePageMeta[]
  activeContextLabel: string
  canUseResources: boolean
}) {
  const { softwarePage, enterSoftware, setSoftwarePage, runWithDraftGuard } = useAppStore()

  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Breadcrumb>
        <BreadcrumbList className="flex-nowrap gap-1">
          <BreadcrumbItem>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label={`切换软件，当前：${activeSoftware.name}`}
                  className="-ml-2 max-w-[180px] font-normal text-muted-foreground hover:text-foreground"
                >
                  <span className="truncate">{activeSoftware.name}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-52">
                <DropdownMenuGroup>
                  {sortedApps.map((sw) => {
                    const current = sw.id === activeSoftware.id
                    return (
                      <DropdownMenuItem
                        key={sw.id}
                        onSelect={() => {
                          if (current) return
                          runWithDraftGuard(`切换到 ${sw.name}`, () =>
                            enterSoftware(sw.id, softwarePage)
                          )
                        }}
                      >
                        <span className="truncate">{sw.name}</span>
                        {!sw.enabled && (
                          <span className="ml-1 text-[10px] text-muted-foreground">已停用</span>
                        )}
                        {current && <Check className="ml-auto shrink-0" />}
                      </DropdownMenuItem>
                    )
                  })}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </BreadcrumbItem>

          {activeContextLabel && (
            <>
              <BreadcrumbSeparator>/</BreadcrumbSeparator>
              <BreadcrumbItem>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`切换页面，当前：${activeContextLabel}`}
                      className="max-w-[200px] px-2 font-medium tracking-tight text-foreground"
                    >
                      <span className="truncate">{activeContextLabel}</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-48">
                    <DropdownMenuGroup>
                      {buildSoftwareNavItems(activeVisiblePages, canUseResources).map((item) => {
                        const current = softwarePage === item.id
                        return (
                          <DropdownMenuItem
                            key={item.id}
                            onSelect={() => {
                              if (current) return
                              runWithDraftGuard(
                                `切换到 ${activeSoftware.name} · ${item.label}`,
                                () => setSoftwarePage(item.id)
                              )
                            }}
                          >
                            {renderPageIcon(item.icon)}
                            <span className="truncate">{item.label}</span>
                            {current && <Check className="ml-auto shrink-0" />}
                          </DropdownMenuItem>
                        )
                      })}
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </BreadcrumbItem>
            </>
          )}
        </BreadcrumbList>
      </Breadcrumb>

      {!activeSoftware.enabled && <Badge variant="secondary">已停用</Badge>}
    </div>
  )
}
