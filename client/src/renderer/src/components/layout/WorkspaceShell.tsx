import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react'
import {
  Activity,
  ArrowLeft,
  Code2,
  Cpu,
  Database,
  FileText,
  FolderCode,
  Globe,
  KeyRound,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Server,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  TriangleAlert,
  Users
} from 'lucide-react'
import { Spinner, cn } from '@/components/ui/Primitives'
import { SoftwareListPage } from '@/pages/main/SoftwareListPage'
import {
  DatabaseSchemaPage,
  PreferencesPage,
  ServerLogsPage,
  ServersPage
} from '@/pages/main/ServerPages'
import { OverviewPage } from '@/pages/software/OverviewPage'
import { LicensesPage } from '@/pages/software/LicensesPage'
import {
  AuditPage,
  DevicesPage,
  SessionsPage
} from '@/pages/software/SessionsDevicesAuditPages'
import {
  IntegrationPage,
  SettingsPage
} from '@/pages/software/IntegrationSettingsPages'
import {
  DataPage,
  DiagnosticsPage,
  ModulesPage
} from '@/pages/software/DeveloperPages'
import { CustomPageView } from '@/pages/software/CustomPageView'
import { fetchRuntimeConfig, readResourceFile } from '@/lib/api'
import { discoverCustomPagePaths, parseCustomPageMeta } from '@/lib/customPages'
import {
  useAppStore,
  type MainPageId,
  type SoftwarePageId
} from '@/store/useAppStore'

const ResourceWorkspacePage = lazy(() =>
  import('@/pages/software/ResourceWorkspacePage').then((m) => ({
    default: m.ResourceWorkspacePage
  }))
)

interface NavItem<T extends string> {
  id: T
  label: string
  icon: React.ReactNode
  badge?: string
}

export function WorkspaceShell() {
  const {
    apps,
    activeSoftwareId,
    mainPage,
    softwarePage,
    preferences,
    customPagesBySoftware,
    customPageRevision,
    getCallOptions,
    setMainPage,
    setSoftwarePage,
    exitSoftware,
    setCustomPages,
    updatePreferences
  } = useAppStore()

  const activeSoftware = useMemo(
    () => apps.find((a) => a.id === activeSoftwareId) || null,
    [apps, activeSoftwareId]
  )

  // 记录用户选择临时跳过自定义覆盖的内置页面
  const [bypassReplacePages, setBypassReplacePages] = useState<Set<string>>(new Set())

  useEffect(() => {
    setBypassReplacePages(new Set())
  }, [activeSoftwareId])

  // 进入软件工作区时自动扫描该软件 ui/pages/ 下的沙箱自定义页面
  useEffect(() => {
    if (!activeSoftware) return
    let cancelled = false
    const scan = async () => {
      try {
        const snap = await fetchRuntimeConfig(getCallOptions(), activeSoftware.id, {
          index_only: true
        })
        const paths = discoverCustomPagePaths(activeSoftware.id, snap.entries || [])
        const metas = await Promise.all(
          paths.map(async (p) => {
            try {
              const res = await readResourceFile(getCallOptions(), activeSoftware.id, p)
              return parseCustomPageMeta(p, res.text || '')
            } catch {
              return parseCustomPageMeta(p, '')
            }
          })
        )
        if (!cancelled) {
          setCustomPages(activeSoftware.id, metas)
        }
      } catch {
        // 忽略后台发现失败，不影响内置页面正常打开
      }
    }
    void scan()
    return () => {
      cancelled = true
    }
  }, [activeSoftware?.id, customPageRevision, getCallOptions, setCustomPages])

  const customPages = activeSoftware ? customPagesBySoftware[activeSoftware.id] || [] : []
  const collapsed = preferences.sidebarCollapsed

  const mainNavGroups: Array<{ title: string; items: Array<NavItem<MainPageId>> }> = [
    {
      title: '工作台',
      items: [
        { id: 'software', label: '管理软件', icon: <LayoutDashboard className="h-4 w-4" /> },
        { id: 'servers', label: '管理服务器', icon: <Server className="h-4 w-4" /> }
      ]
    },
    {
      title: '系统',
      items: [
        { id: 'logs', label: '运行日志', icon: <Activity className="h-4 w-4" /> },
        { id: 'schema', label: '数据库结构', icon: <Database className="h-4 w-4" /> },
        { id: 'workbench-resources', label: '工作台资源', icon: <FolderCode className="h-4 w-4" /> },
        { id: 'preferences', label: '偏好设置', icon: <SlidersHorizontal className="h-4 w-4" /> }
      ]
    }
  ]

  const softwareNavGroups: Array<{ title: string; items: Array<NavItem<SoftwarePageId>> }> = [
    {
      title: '运营',
      items: [
        { id: 'overview', label: '概览', icon: <LayoutDashboard className="h-4 w-4" /> },
        { id: 'licenses', label: '卡密管理', icon: <KeyRound className="h-4 w-4" /> },
        { id: 'sessions', label: '在线会话', icon: <Users className="h-4 w-4" /> },
        { id: 'devices', label: '绑定设备', icon: <Cpu className="h-4 w-4" /> },
        { id: 'audit', label: '操作记录', icon: <FileText className="h-4 w-4" /> }
      ]
    },
    {
      title: '接入与配置',
      items: [
        { id: 'integration', label: '终端接入', icon: <Globe className="h-4 w-4" /> },
        { id: 'settings', label: '软件设置', icon: <Settings className="h-4 w-4" /> }
      ]
    },
    {
      title: '开发',
      items: [
        { id: 'resources', label: '资源与代码', icon: <Code2 className="h-4 w-4" /> },
        { id: 'data', label: '业务数据', icon: <Database className="h-4 w-4" /> },
        { id: 'modules', label: '业务模块', icon: <Terminal className="h-4 w-4" /> },
        { id: 'diagnostics', label: '运行诊断', icon: <TriangleAlert className="h-4 w-4" /> }
      ]
    }
  ]

  const standaloneCustomPages = customPages.filter((cp) => !cp.replace)
  const replacedPageMap = useMemo(() => {
    const map = new Map<string, (typeof customPages)[number]>()
    for (const cp of customPages) {
      if (cp.replace) map.set(cp.replace, cp)
    }
    return map
  }, [customPages])

  const renderSoftwareContent = () => {
    if (!activeSoftware) return null

    if (softwarePage.startsWith('custom:')) {
      const target = customPages.find((p) => p.id === softwarePage)
      if (!target) {
        return <OverviewPage app={activeSoftware} />
      }
      return <CustomPageView app={activeSoftware} pageMeta={target} />
    }

    const overrideCustom = replacedPageMap.get(softwarePage)
    if (overrideCustom && !bypassReplacePages.has(softwarePage)) {
      return (
        <CustomPageView
          app={activeSoftware}
          pageMeta={overrideCustom}
          onFallbackBuiltin={() =>
            setBypassReplacePages((prev) => new Set([...prev, softwarePage]))
          }
        />
      )
    }

    switch (softwarePage) {
      case 'overview':
        return <OverviewPage app={activeSoftware} />
      case 'licenses':
        return <LicensesPage app={activeSoftware} />
      case 'sessions':
        return <SessionsPage app={activeSoftware} />
      case 'devices':
        return <DevicesPage app={activeSoftware} />
      case 'audit':
        return <AuditPage app={activeSoftware} />
      case 'integration':
        return <IntegrationPage app={activeSoftware} />
      case 'settings':
        return <SettingsPage app={activeSoftware} />
      case 'resources':
        return (
          <Suspense fallback={<Spinner label="加载代码工作台…" />}>
            <ResourceWorkspacePage
              scope={activeSoftware.id}
              app={activeSoftware}
              title={`${activeSoftware.name} · 资源与代码`}
            />
          </Suspense>
        )
      case 'data':
        return <DataPage app={activeSoftware} />
      case 'modules':
        return <ModulesPage app={activeSoftware} />
      case 'diagnostics':
        return <DiagnosticsPage app={activeSoftware} />
      default:
        return <OverviewPage app={activeSoftware} />
    }
  }

  const renderMainContent = () => {
    switch (mainPage) {
      case 'software':
        return <SoftwareListPage />
      case 'servers':
        return <ServersPage />
      case 'logs':
        return <ServerLogsPage />
      case 'schema':
        return <DatabaseSchemaPage />
      case 'workbench-resources':
        return (
          <Suspense fallback={<Spinner label="加载工作台资源…" />}>
            <ResourceWorkspacePage scope="workbench" title="主工作台资源" />
          </Suspense>
        )
      case 'preferences':
        return <PreferencesPage />
      default:
        return <SoftwareListPage />
    }
  }

  const isFullHeightPage =
    (activeSoftware && (softwarePage === 'resources' || softwarePage.startsWith('custom:'))) ||
    (!activeSoftware && mainPage === 'workbench-resources')

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden bg-bg">
      {/* 精致左侧导航栏 */}
      <aside
        className={cn(
          'flex shrink-0 flex-col border-r border-border bg-sidebar transition-all duration-150 select-none',
          collapsed ? 'w-14' : 'w-56'
        )}
      >
        <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-5">
          {activeSoftware && (
            <button
              type="button"
              onClick={() => exitSoftware('software')}
              title="返回管理软件"
              className={cn(
                'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted hover:bg-surface-hover hover:text-fg transition-colors cursor-pointer',
                collapsed && 'justify-center px-0'
              )}
            >
              <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
              {!collapsed && <span className="truncate">返回管理软件</span>}
            </button>
          )}

          {activeSoftware ? (
            <>
              {softwareNavGroups.map((group) => (
                <div key={group.title}>
                  {!collapsed && (
                    <div className="mb-1.5 px-2.5 text-[11px] font-medium text-muted">
                      {group.title}
                    </div>
                  )}
                  <div className="space-y-0.5">
                    {group.items.map((item) => {
                      const active = softwarePage === item.id
                      const hasCustomOverride = replacedPageMap.has(item.id)
                      return (
                        <button
                          key={item.id}
                          type="button"
                          title={collapsed ? item.label : undefined}
                          onClick={() => {
                            setBypassReplacePages((prev) => {
                              const next = new Set(prev)
                              next.delete(item.id)
                              return next
                            })
                            setSoftwarePage(item.id)
                          }}
                          className={cn(
                            'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[13px] transition-colors cursor-pointer',
                            collapsed && 'justify-center px-0',
                            active
                              ? 'bg-brand-soft text-brand font-medium'
                              : 'text-fg-secondary hover:bg-surface-hover hover:text-fg'
                          )}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <span className="shrink-0">{item.icon}</span>
                            {!collapsed && <span className="truncate">{item.label}</span>}
                          </span>
                          {!collapsed && hasCustomOverride && (
                            <Sparkles className="h-3 w-3 shrink-0 text-brand" />
                          )}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}

              {/* 自定义页面分组（方案 1） */}
              <div>
                {!collapsed && (
                  <div className="mb-1.5 flex items-center justify-between px-2.5">
                    <span className="text-[11px] font-medium text-muted">自定义页面</span>
                    <button
                      type="button"
                      title="在资源工作台新建自定义页面"
                      aria-label="新建自定义页面"
                      onClick={() => setSoftwarePage('resources')}
                      className="rounded p-0.5 text-muted hover:bg-surface-hover hover:text-brand cursor-pointer"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                )}
                <div className="space-y-0.5">
                  {standaloneCustomPages.map((cp) => {
                    const active = softwarePage === cp.id
                    return (
                      <button
                        key={cp.id}
                        type="button"
                        title={collapsed ? cp.title : undefined}
                        onClick={() => setSoftwarePage(cp.id as SoftwarePageId)}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] transition-colors cursor-pointer',
                          collapsed && 'justify-center px-0',
                          active
                            ? 'bg-brand-soft text-brand font-medium'
                            : 'text-fg-secondary hover:bg-surface-hover hover:text-fg'
                        )}
                      >
                        <Sparkles className="h-4 w-4 shrink-0 text-brand" />
                        {!collapsed && <span className="truncate">{cp.title}</span>}
                      </button>
                    )
                  })}
                  {standaloneCustomPages.length === 0 && !collapsed && (
                    <button
                      type="button"
                      onClick={() => setSoftwarePage('resources')}
                      className="flex w-full items-center gap-2 rounded-lg border border-dashed border-border px-2.5 py-2 text-xs text-muted hover:border-brand/40 hover:text-brand transition-colors cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>新建自定义页面</span>
                    </button>
                  )}
                </div>
              </div>
            </>
          ) : (
            mainNavGroups.map((group) => (
              <div key={group.title}>
                {!collapsed && (
                  <div className="mb-1.5 px-2.5 text-[11px] font-medium text-muted">
                    {group.title}
                  </div>
                )}
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const active = mainPage === item.id
                    return (
                      <button
                        key={item.id}
                        type="button"
                        title={collapsed ? item.label : undefined}
                        onClick={() => setMainPage(item.id)}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] transition-colors cursor-pointer',
                          collapsed && 'justify-center px-0',
                          active
                            ? 'bg-brand-soft text-brand font-medium'
                            : 'text-fg-secondary hover:bg-surface-hover hover:text-fg'
                        )}
                      >
                        <span className="shrink-0">{item.icon}</span>
                        {!collapsed && <span className="truncate">{item.label}</span>}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* 底部折叠控制 */}
        <div className="border-t border-border p-2">
          <button
            type="button"
            onClick={() => void updatePreferences({ sidebarCollapsed: !collapsed })}
            aria-label={collapsed ? '展开侧栏' : '折叠侧栏'}
            className={cn(
              'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-muted hover:bg-surface-hover hover:text-fg transition-colors cursor-pointer',
              collapsed && 'justify-center px-0'
            )}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <>
                <PanelLeftClose className="h-4 w-4" />
                <span>收起侧栏</span>
              </>
            )}
          </button>
        </div>
      </aside>

      {/* 主内容画布 */}
      <main
        className={cn(
          'flex-1 min-w-0 min-h-0',
          isFullHeightPage ? 'p-4 overflow-hidden' : 'overflow-y-auto px-6 py-6'
        )}
      >
        {activeSoftware ? renderSoftwareContent() : renderMainContent()}
      </main>
    </div>
  )
}
