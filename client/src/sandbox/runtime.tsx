import './sandbox.css'
import React, { createContext, useContext, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import * as Recharts from 'recharts'
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Ban,
  BarChart3,
  Bell,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Code2,
  Copy,
  Cpu,
  Database,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileCode2,
  FileSearch,
  FileText,
  FileUp,
  Filter,
  Folder,
  FolderCode,
  Globe,
  Hash,
  Info,
  KeyRound,
  Layers,
  LayoutDashboard,
  Link2,
  List,
  Lock,
  MoreHorizontal,
  Package,
  Pencil,
  Play,
  PlugZap,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  Server,
  Settings,
  Shield,
  Sliders,
  Snowflake,
  Sparkles,
  Sun,
  Tag,
  Terminal,
  Trash2,
  TrendingUp,
  TriangleAlert,
  Unlink,
  Unlock,
  Upload,
  User,
  Users,
  Wrench,
  X,
  Zap
} from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from '@/components/ui/alert-dialog'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator
} from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle
} from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle
} from '@/components/ui/empty'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  FieldTitle
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
  InputGroupTextarea
} from '@/components/ui/input-group'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemHeader,
  ItemMedia,
  ItemSeparator,
  ItemTitle
} from '@/components/ui/item'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'

interface SoftwareState {
  id: string
  name: string
  enabled: boolean
  revision: number
  created?: number
  updated?: number
  settings: Record<string, unknown>
}

interface PermissionsState {
  canDeleteSoftware: boolean
  canEditSettings: boolean
  canManageLicenses: boolean
  canManageSessions: boolean
  canManageResources: boolean
}

interface TraaBridgeApi {
  software: SoftwareState | null
  permissions: PermissionsState
  filters: Record<string, string>
  serverUrl: string
  managementPort?: number
  invoke: <T = Record<string, unknown>>(action: string, input?: Record<string, unknown>) => Promise<T>
  run: (input?: string) => Promise<unknown>
  readResource: (path: string) => Promise<{ path: string; text?: string; source?: string; size?: number }>
  getSoftware: () => Promise<SoftwareState>
  editSoftware: (name: string, settings: Record<string, unknown>) => Promise<SoftwareState>
  toggleEnabled: (enabled: boolean) => Promise<SoftwareState>
  deleteSoftware: () => Promise<unknown>
  signingKey: () => Promise<{ public_key?: string }>
  saveFile: (defaultName: string, content: string, base64?: boolean) => Promise<{ canceled: boolean; error?: string }>
  openFile: (opts?: {
    binary?: boolean
    maxBytes?: number
    filters?: Array<{ name: string; extensions: string[] }>
  }) => Promise<{ canceled: boolean; name?: string; text?: string; base64?: string; error?: string }>
  toast: (message: string, tone?: 'info' | 'success' | 'error' | 'warning') => Promise<boolean>
  navigate: (page: string, filters?: Record<string, string>) => Promise<boolean>
  setFilter: (key: string, value: string) => void
  openSource: (path: string, line?: number) => Promise<boolean>
  copy: (text: string) => Promise<boolean>
  onThemeChange: (fn: (dark: boolean) => void) => () => void
  onSoftwareChange: (fn: (sw: SoftwareState) => void) => () => void
}

declare global {
  interface Window {
    __TRAA_CHANNEL__?: string
    __TRAA_DARK__?: boolean
    __TRAA_REGISTRY__?: Record<string, (require: (id: string) => unknown, module: { exports: Record<string, unknown> }, exports: Record<string, unknown>) => void>
    __TRAA_CSS__?: Record<string, string>
    __TRAA_JSON__?: Record<string, unknown>
    __TRAA_MOUNT_ENTRY__?: (entry: string, mountId: number) => void
    React?: typeof React
    traa?: TraaBridgeApi
  }
}

const CHANNEL = window.__TRAA_CHANNEL__ || 'traa-sandbox'
let rpcSeq = 0
const pendingRpc = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
const themeListeners = new Set<(dark: boolean) => void>()
const softwareListeners = new Set<(sw: SoftwareState) => void>()
const contextListeners = new Set<() => void>()

let currentSoftware: SoftwareState | null = null
let currentPermissions: PermissionsState = {
  canDeleteSoftware: false,
  canEditSettings: false,
  canManageLicenses: false,
  canManageSessions: false,
  canManageResources: false
}
let currentFilters: Record<string, string> = {}
let currentServerUrl = ''
let currentManagementPort: number | undefined

function notifyContext() {
  contextListeners.forEach((fn) => fn())
}

function callHost<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const id = ++rpcSeq
  return new Promise<T>((resolve, reject) => {
    pendingRpc.set(id, {
      resolve: (v) => resolve(v as T),
      reject
    })
    parent.postMessage({ channel: CHANNEL, type: 'rpc-request', id, method, params }, '*')
  })
}

const traaApi: TraaBridgeApi = {
  get software() {
    return currentSoftware
  },
  get permissions() {
    return currentPermissions
  },
  get filters() {
    return currentFilters
  },
  get serverUrl() {
    return currentServerUrl
  },
  get managementPort() {
    return currentManagementPort
  },
  invoke: (action, input = {}) => callHost('invoke', { action, input }),
  run: (input = '') => callHost('run', { input }),
  readResource: (path) => callHost('read_resource', { path }),
  getSoftware: () => callHost('get_software', {}),
  editSoftware: async (name, settings) => {
    const updated = await callHost<SoftwareState>('edit_software', { name, settings })
    currentSoftware = updated
    softwareListeners.forEach((fn) => fn(updated))
    notifyContext()
    return updated
  },
  toggleEnabled: async (enabled) => {
    const updated = await callHost<SoftwareState>('toggle_enabled', { enabled })
    currentSoftware = updated
    softwareListeners.forEach((fn) => fn(updated))
    notifyContext()
    return updated
  },
  deleteSoftware: () => callHost('delete_software', {}),
  signingKey: () => callHost('signing_key', {}),
  saveFile: (defaultName, content, base64 = false) =>
    callHost('save_file', { defaultName, content, base64 }),
  openFile: (opts = {}) => callHost('open_file', opts),
  toast: (message, tone = 'info') => callHost('toast', { message, tone }),
  navigate: (page, filters = {}) => callHost('navigate', { page, filters }),
  setFilter: (key, value) => {
    currentFilters = { ...currentFilters, [key]: value }
    notifyContext()
    void callHost('set_filter', { key, value }).catch(() => undefined)
  },
  openSource: (path, line) => callHost('open_source', { path, line }),
  copy: (text) => callHost('copy', { text }),
  onThemeChange: (fn) => {
    themeListeners.add(fn)
    return () => themeListeners.delete(fn)
  },
  onSoftwareChange: (fn) => {
    softwareListeners.add(fn)
    return () => softwareListeners.delete(fn)
  }
}

window.traa = traaApi
window.React = React
Object.assign(window, {
  useState: React.useState,
  useEffect: React.useEffect,
  useMemo: React.useMemo,
  useCallback: React.useCallback,
  useRef: React.useRef
})

const TraaContext = createContext<TraaBridgeApi>(traaApi)

function useTraa(): TraaBridgeApi {
  const [, setTick] = useState(0)
  useEffect(() => {
    const onUpdate = () => setTick((t) => t + 1)
    contextListeners.add(onUpdate)
    return () => {
      contextListeners.delete(onUpdate)
    }
  }, [])
  return useContext(TraaContext)
}

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Ban,
  BarChart3,
  Bell,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Code2,
  Copy,
  Cpu,
  Database,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileCode2,
  FileSearch,
  FileText,
  FileUp,
  Filter,
  Folder,
  FolderCode,
  Globe,
  Hash,
  Info,
  KeyRound,
  Layers,
  LayoutDashboard,
  Link2,
  List,
  Lock,
  MoreHorizontal,
  Package,
  Pencil,
  Play,
  PlugZap,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  Server,
  Settings,
  Shield,
  Sliders,
  Snowflake,
  Sparkles,
  Sun,
  Tag,
  Terminal,
  Trash2,
  TrendingUp,
  TriangleAlert,
  Unlink,
  Unlock,
  Upload,
  User,
  Users,
  Wrench,
  X,
  Zap
}

const lucideProxy = new Proxy(ICONS, {
  get(target, prop: string) {
    if (prop === '__esModule') return true
    if (prop in target) return target[prop]
    return Sparkles
  }
})

const traaUiModule = {
  __esModule: true,
  cn,
  useTraa,
  traa: traaApi,
  Alert,
  AlertDescription,
  AlertTitle,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Avatar,
  AvatarFallback,
  AvatarImage,
  Badge,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  FieldTitle,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
  InputGroupTextarea,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemHeader,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
  Label,
  Progress,
  ScrollArea,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  Skeleton,
  Spinner,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  ToggleGroup,
  ToggleGroupItem
}

const BUILTIN_MODULES: Record<string, unknown> = {
  react: { ...React, default: React, __esModule: true },
  '@traa/ui': traaUiModule,
  'lucide-react': lucideProxy,
  recharts: { ...Recharts, __esModule: true }
}

function normalizePosix(fromFile: string, rel: string): string {
  const parts = fromFile.split('/').slice(0, -1)
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 0) parts.pop()
    } else {
      parts.push(seg)
    }
  }
  return parts.join('/')
}

function createModuleLoader() {
  const registry = window.__TRAA_REGISTRY__ || {}
  const cssMap = window.__TRAA_CSS__ || {}
  const jsonMap = window.__TRAA_JSON__ || {}
  const cache = new Map<string, { exports: unknown }>()
  const appliedCss = new Set<string>()

  const resolveKey = (fromFile: string, specifier: string): string | null => {
    const base = specifier.startsWith('.')
      ? normalizePosix(fromFile, specifier)
      : specifier.replace(/^\/+/, '')
    const candidates = [
      base,
      `${base}.tsx`,
      `${base}.ts`,
      `${base}.jsx`,
      `${base}.js`,
      `${base}.json`,
      `${base}.css`,
      `${base}/index.tsx`,
      `${base}/index.ts`,
      `${base}/index.jsx`,
      `${base}/index.js`
    ]
    for (const c of candidates) {
      if (c in registry || c in cssMap || c in jsonMap) return c
    }
    return null
  }

  const reqFrom = (fromFile: string) => (specifier: string): unknown => {
    if (specifier in BUILTIN_MODULES) {
      return BUILTIN_MODULES[specifier]
    }
    const resolved = resolveKey(fromFile, specifier)
    if (!resolved) {
      throw new Error(`找不到模块 "${specifier}"（从 ${fromFile} 导入）`)
    }
    if (resolved in cssMap) {
      if (!appliedCss.has(resolved)) {
        appliedCss.add(resolved)
        const style = document.createElement('style')
        style.setAttribute('data-traa-user-css', resolved)
        style.textContent = cssMap[resolved]
        document.head.appendChild(style)
      }
      return {}
    }
    if (resolved in jsonMap) {
      return jsonMap[resolved]
    }
    const hit = cache.get(resolved)
    if (hit) return hit.exports
    const mod: { exports: Record<string, unknown> } = { exports: {} }
    cache.set(resolved, mod)
    const factory = registry[resolved]
    factory(reqFrom(resolved), mod, mod.exports)
    return mod.exports
  }

  return reqFrom
}

class SandboxErrorBoundary extends React.Component<
  { entry: string; onError: (msg: string) => void; children: React.ReactNode },
  { error: string | null }
> {
  state: { error: string | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error: error?.message || String(error) }
  }

  componentDidCatch(error: Error) {
    this.props.onError(error?.message || String(error))
  }

  render() {
    if (this.state.error) {
      return (
        <div className="p-6">
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertTitle>页面渲染异常</AlertTitle>
            <AlertDescription className="mt-1 flex flex-col gap-2">
              <pre className="whitespace-pre-wrap font-mono text-xs">{this.state.error}</pre>
              {traaApi.permissions.canManageResources && (
                <div>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void traaApi.openSource(this.props.entry)}
                  >
                    <Code2 data-icon="inline-start" />
                    编辑源码
                  </Button>
                </div>
              )}
            </AlertDescription>
          </Alert>
        </div>
      )
    }
    return this.props.children
  }
}

let root: Root | null = null

function clearUserStyles() {
  document.querySelectorAll('style[data-traa-user-css]').forEach((el) => el.remove())
}

function mountEntry(entry: string, mountId: number) {
  clearUserStyles()
  const container = document.getElementById('sandbox-root')
  if (!container) return
  if (!root) {
    root = createRoot(container)
  }

  try {
    const reqFrom = createModuleLoader()
    const mod = reqFrom(entry)(entry) as Record<string, unknown>
    const PageComp = (mod?.default || mod) as React.ComponentType | undefined
    if (typeof PageComp !== 'function') {
      throw new Error(`页面 ${entry} 必须使用 export default function Page() 导出 React 组件`)
    }
    parent.postMessage({ channel: CHANNEL, type: 'runtime-clear' }, '*')
    root.render(
      <TraaContext.Provider value={traaApi}>
        <SandboxErrorBoundary
          key={`${entry}:${mountId}`}
          entry={entry}
          onError={(message) =>
            parent.postMessage({ channel: CHANNEL, type: 'runtime-error', message }, '*')
          }
        >
          <ScrollArea className="h-full w-full [&>[data-slot=scroll-area-viewport]>div]:!block">
            <div className="min-h-full px-6 py-5">
              <PageComp />
            </div>
          </ScrollArea>
        </SandboxErrorBoundary>
      </TraaContext.Provider>
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    parent.postMessage({ channel: CHANNEL, type: 'runtime-error', message }, '*')
    root.render(
      <div className="p-6">
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>页面加载失败</AlertTitle>
          <AlertDescription className="mt-1 flex flex-col gap-2">
            <pre className="whitespace-pre-wrap font-mono text-xs">{message}</pre>
            {traaApi.permissions.canManageResources && (
              <div>
                <Button size="xs" variant="outline" onClick={() => void traaApi.openSource(entry)}>
                  <Code2 data-icon="inline-start" />
                  编辑源码
                </Button>
              </div>
            )}
          </AlertDescription>
        </Alert>
      </div>
    )
  }
}

window.__TRAA_MOUNT_ENTRY__ = mountEntry

function applyDark(dark: boolean) {
  document.documentElement.classList.toggle('dark', Boolean(dark))
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
}

applyDark(Boolean(window.__TRAA_DARK__))

window.addEventListener('message', (ev) => {
  const msg = ev.data
  if (!msg || msg.channel !== CHANNEL) return

  if (msg.type === 'rpc-response') {
    const entry = pendingRpc.get(msg.id)
    if (!entry) return
    pendingRpc.delete(msg.id)
    if (msg.error) entry.reject(new Error(String(msg.error)))
    else entry.resolve(msg.result)
    return
  }

  if (msg.type === 'theme-update') {
    applyDark(Boolean(msg.dark))
    themeListeners.forEach((fn) => fn(Boolean(msg.dark)))
    return
  }

  if (msg.type === 'context-update') {
    if (msg.software) {
      currentSoftware = msg.software
      softwareListeners.forEach((fn) => fn(msg.software))
    }
    if (msg.permissions) currentPermissions = msg.permissions
    if (msg.filters) currentFilters = msg.filters
    if (typeof msg.serverUrl === 'string') currentServerUrl = msg.serverUrl
    if (msg.managementPort !== undefined) currentManagementPort = msg.managementPort
    notifyContext()
    return
  }

  if (msg.type === 'mount-bundle') {
    if (msg.software) currentSoftware = msg.software
    if (msg.permissions) currentPermissions = msg.permissions
    currentFilters = msg.filters || {}
    if (typeof msg.serverUrl === 'string') currentServerUrl = msg.serverUrl
    currentManagementPort = msg.managementPort
    if (typeof msg.dark === 'boolean') applyDark(msg.dark)

    // 通过 <script> 标签执行编译后的页面模块表（仅需 unsafe-inline，无需 unsafe-eval）
    const script = document.createElement('script')
    script.textContent = String(msg.code || '')
    document.head.appendChild(script)
    script.remove()
    return
  }
})

// 将全局工作台快捷键转发回宿主（Ctrl+K、Ctrl+,、Alt+←/→）；文本输入框内不拦截导航快捷键
window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement | null
  const editable = Boolean(
    target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
  )
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    parent.postMessage({ channel: CHANNEL, type: 'shortcut', shortcut: 'command-palette' }, '*')
  } else if ((e.metaKey || e.ctrlKey) && e.key === ',') {
    e.preventDefault()
    parent.postMessage({ channel: CHANNEL, type: 'shortcut', shortcut: 'settings' }, '*')
  } else if (!editable && e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowLeft') {
    e.preventDefault()
    parent.postMessage({ channel: CHANNEL, type: 'shortcut', shortcut: 'back' }, '*')
  } else if (!editable && e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowRight') {
    e.preventDefault()
    parent.postMessage({ channel: CHANNEL, type: 'shortcut', shortcut: 'forward' }, '*')
  }
})

window.addEventListener('error', (ev) => {
  parent.postMessage(
    {
      channel: CHANNEL,
      type: 'runtime-error',
      message: ev.message || '页面运行异常'
    },
    '*'
  )
})

window.addEventListener('unhandledrejection', (ev) => {
  const reason = ev.reason
  parent.postMessage(
    {
      channel: CHANNEL,
      type: 'runtime-error',
      message: (reason && reason.message) || String(reason || '未处理的异步异常')
    },
    '*'
  )
})

parent.postMessage({ channel: CHANNEL, type: 'sandbox-ready' }, '*')
