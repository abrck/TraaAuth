import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Activity,
  AlertCircle,
  ChevronRight,
  Database,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Trash2
} from 'lucide-react'
import { cn } from 'cn'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle
} from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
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
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  ApiError,
  createAdmin,
  deleteAdmin,
  listAdmins,
  manageCall,
  updateAdmin
} from '@/lib/api'
import { formatLogMillis } from '@/lib/format'
import { useLatestRequest } from '@/lib/useLatestRequest'
import { useAppStore } from '@/store/useAppStore'
import type {
  AdminUser,
  DatabaseSpace,
  MemberPermissions,
  PermissionCapability,
  ServerLogItem
} from '@shared/types'

const CAPABILITY_ITEMS: Array<{ key: PermissionCapability; label: string; desc: string }> = [
  { key: 'licenses', label: '卡密管理', desc: '生成、导入、续期、冻结、封禁、删除卡密' },
  { key: 'sessions', label: '会话与设备', desc: '查看在线会话、绑定设备、解绑与终端调用' },
  { key: 'settings', label: '软件设置', desc: '修改软件选项、启停与查看 SDK 接入' },
  { key: 'resources', label: '资源与数据', desc: '编辑页面/源码/资源、业务数据与运行诊断' },
  { key: 'software_manage', label: '创建与删除软件', desc: '新增或永久删除软件项目' }
]

const DEFAULT_PERMS: MemberPermissions = {
  all_apps: true,
  app_ids: [],
  licenses: true,
  sessions: true,
  settings: false,
  resources: false,
  software_manage: false
}

function summarizePermissions(user: AdminUser): string {
  if (user.role === 'owner') return '全部软件 · 完整权限'
  const p = user.permissions || DEFAULT_PERMS
  const scope = p.all_apps ? '全部软件' : `${p.app_ids.length} 款指定软件`
  const caps = CAPABILITY_ITEMS.filter((c) => p[c.key]).map((c) => c.label)
  return `${scope} · ${caps.length > 0 ? caps.join(' / ') : '仅概览只读'}`
}

export function MembersTab() {
  const { getCallOptions, currentUser, apps } = useAppStore()
  const [items, setItems] = useState<AdminUser[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<AdminUser | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState<'admin' | 'owner'>('admin')
  const [perms, setPerms] = useState<MemberPermissions>(DEFAULT_PERMS)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null)
  const guard = useLatestRequest()

  const load = useCallback(async () => {
    const seq = guard.nextToken()
    setLoading(true)
    setError(null)
    try {
      const list = await listAdmins(getCallOptions())
      if (!guard.isLatest(seq)) return
      setItems(list)
    } catch (err) {
      if (!guard.isLatest(seq)) return
      setError(err instanceof ApiError ? err.message : '加载成员列表失败')
    } finally {
      if (guard.isLatest(seq)) setLoading(false)
    }
  }, [getCallOptions, guard])

  useEffect(() => {
    void load()
  }, [load])

  const openCreate = () => {
    setEditing(null)
    setUsername('')
    setPassword('')
    setRole('admin')
    setPerms({ ...DEFAULT_PERMS, app_ids: [] })
    setFormError(null)
    setFormOpen(true)
  }

  const openEdit = (u: AdminUser) => {
    setEditing(u)
    setUsername(u.username)
    setPassword('')
    setRole(u.role)
    setPerms({
      ...DEFAULT_PERMS,
      ...(u.permissions || {}),
      app_ids: [...(u.permissions?.app_ids || [])]
    })
    setFormError(null)
    setFormOpen(true)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editing && (!username.trim() || !password)) {
      setFormError('请填写账号和密码')
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      if (editing) {
        await updateAdmin(getCallOptions(), {
          id: editing.id,
          role,
          permissions: role === 'owner' ? undefined : perms,
          ...(password ? { password } : {})
        })
        toast.success('成员权限已更新')
      } else {
        await createAdmin(getCallOptions(), {
          username: username.trim(),
          password,
          role,
          permissions: role === 'owner' ? undefined : perms
        })
        toast.success('已创建成员')
      }
      setFormOpen(false)
      await load()
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-semibold">成员与权限</h2>
          <p className="text-xs text-muted-foreground">管理成员账号、软件访问范围与功能权限</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button variant="ghost" size="icon-xs" aria-label="刷新" onClick={() => void load()}>
            <RefreshCw className={cn(loading && 'animate-spin')} />
          </Button>
          <Button size="xs" onClick={openCreate}>
            <Plus data-icon="inline-start" />
            新建成员
          </Button>
        </div>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : loading && items.length === 0 ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : (
        <ItemGroup className="gap-2">
          {items.map((u) => {
            const isSelf = u.id === currentUser?.id
            return (
              <Item key={u.id} variant="outline" size="sm">
                <ItemMedia variant="icon">
                  <Shield className="text-muted-foreground" />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle className="w-full">
                    <span className="truncate">{u.username}</span>
                    <Badge variant={u.role === 'owner' ? 'default' : 'secondary'}>
                      {u.role === 'owner' ? '超级管理员' : '成员'}
                    </Badge>
                    {isSelf && <Badge variant="outline">当前</Badge>}
                  </ItemTitle>
                  <ItemDescription className="truncate text-xs">
                    {summarizePermissions(u)}
                  </ItemDescription>
                </ItemContent>

                <ItemActions className="shrink-0 gap-2">
                  {!isSelf && (
                    <Switch
                      aria-label={`启停 ${u.username}`}
                      checked={u.enabled}
                      onCheckedChange={async (checked) => {
                        try {
                          await updateAdmin(getCallOptions(), {
                            id: u.id,
                            enabled: Boolean(checked)
                          })
                          toast.success(checked ? '已启用' : '已停用')
                          await load()
                        } catch (err) {
                          toast.error(err instanceof ApiError ? err.message : '更新失败')
                        }
                      }}
                    />
                  )}
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`编辑 ${u.username}`}
                    onClick={() => openEdit(u)}
                  >
                    <Pencil />
                  </Button>
                  {!isSelf && (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      className="text-destructive hover:text-destructive"
                      aria-label={`删除 ${u.username}`}
                      onClick={() => setDeleteTarget(u)}
                    >
                      <Trash2 />
                    </Button>
                  )}
                </ItemActions>
              </Item>
            )
          })}
        </ItemGroup>
      )}

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>{editing ? `编辑成员 · ${editing.username}` : '新建成员'}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="flex flex-col gap-5">
            <FieldGroup className="gap-4">
              {!editing && (
                <Field>
                  <FieldLabel htmlFor="member-username">账号</FieldLabel>
                  <Input
                    id="member-username"
                    autoFocus
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value)
                      setFormError(null)
                    }}
                  />
                </Field>
              )}

              <div className="grid grid-cols-2 gap-3">
                <Field>
                  <FieldLabel htmlFor="member-password">
                    {editing ? '重置密码（留空不改）' : '密码'}
                  </FieldLabel>
                  <Input
                    id="member-password"
                    type="password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value)
                      setFormError(null)
                    }}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="member-role">角色</FieldLabel>
                  <Select value={role} onValueChange={(v) => setRole(v as 'admin' | 'owner')}>
                    <SelectTrigger id="member-role" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectGroup>
                        <SelectItem value="admin">成员 / 代理</SelectItem>
                        <SelectItem value="owner">超级管理员</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              </div>

              {role !== 'owner' && (
                <>
                  <Separator />
                  <FieldSet className="gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <FieldLegend variant="label" className="mb-0">
                        软件访问范围
                      </FieldLegend>
                      <ToggleGroup
                        type="single"
                        size="sm"
                        variant="outline"
                        value={perms.all_apps ? 'all' : 'selected'}
                        onValueChange={(v) => {
                          if (v === 'all' || v === 'selected') {
                            setPerms((p) => ({ ...p, all_apps: v === 'all' }))
                          }
                        }}
                      >
                        <ToggleGroupItem value="all" className="text-xs">
                          全部软件
                        </ToggleGroupItem>
                        <ToggleGroupItem value="selected" className="text-xs">
                          指定软件
                        </ToggleGroupItem>
                      </ToggleGroup>
                    </div>

                    {!perms.all_apps && (
                      <ScrollArea className="max-h-28 rounded-2xl border">
                        <FieldGroup className="gap-2 p-3">
                          {apps.length === 0 ? (
                            <p className="text-xs text-muted-foreground">当前暂无软件</p>
                          ) : (
                            apps.map((sw) => {
                              const checked = perms.app_ids.includes(sw.id)
                              const cid = `member-app-${sw.id}`
                              return (
                                <Field key={sw.id} orientation="horizontal" className="gap-2">
                                  <Checkbox
                                    id={cid}
                                    checked={checked}
                                    onCheckedChange={(v) =>
                                      setPerms((p) => ({
                                        ...p,
                                        app_ids: v
                                          ? [...p.app_ids, sw.id]
                                          : p.app_ids.filter((id) => id !== sw.id)
                                      }))
                                    }
                                  />
                                  <FieldLabel
                                    htmlFor={cid}
                                    className="truncate font-normal text-xs"
                                  >
                                    {sw.name}
                                  </FieldLabel>
                                </Field>
                              )
                            })
                          )}
                        </FieldGroup>
                      </ScrollArea>
                    )}
                  </FieldSet>

                  <FieldSet className="gap-2">
                    <FieldLegend variant="label" className="mb-0">
                      功能权限
                    </FieldLegend>
                    <FieldGroup className="gap-2">
                      {CAPABILITY_ITEMS.map((cap) => {
                        const sid = `member-cap-${cap.key}`
                        return (
                          <FieldLabel key={cap.key} htmlFor={sid}>
                            <Field orientation="horizontal">
                              <FieldContent>
                                <FieldTitle className="text-xs">{cap.label}</FieldTitle>
                                <FieldDescription className="text-xs">{cap.desc}</FieldDescription>
                              </FieldContent>
                              <Switch
                                id={sid}
                                aria-label={cap.label}
                                checked={perms[cap.key]}
                                onCheckedChange={(v) =>
                                  setPerms((p) => ({ ...p, [cap.key]: Boolean(v) }))
                                }
                              />
                            </Field>
                          </FieldLabel>
                        )
                      })}
                    </FieldGroup>
                  </FieldSet>
                </>
              )}

              {formError && <FieldError>{formError}</FieldError>}
            </FieldGroup>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setFormOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={saving}>
                {saving && <Spinner data-icon="inline-start" />}
                保存
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除成员</AlertDialogTitle>
            <AlertDialogDescription>
              删除成员「{deleteTarget?.username}」？其会话将立即失效。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={async () => {
                if (!deleteTarget) return
                try {
                  await deleteAdmin(getCallOptions(), deleteTarget.id)
                  toast.success('已删除成员')
                  setDeleteTarget(null)
                  await load()
                } catch (err) {
                  toast.error(err instanceof ApiError ? err.message : '删除失败')
                }
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

export function LogsTab() {
  const { getCallOptions } = useAppStore()
  const [items, setItems] = useState<ServerLogItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [levelFilter, setLevelFilter] = useState('all')
  const guard = useLatestRequest()

  const load = useCallback(async () => {
    const seq = guard.nextToken()
    setLoading(true)
    setError(null)
    try {
      const data = await manageCall<{ items?: ServerLogItem[] }>(
        { ...getCallOptions(), scope: 'server' },
        { op: 'server_logs' }
      )
      if (!guard.isLatest(seq)) return
      const rows = Array.isArray(data.items) ? data.items : []
      setItems([...rows].reverse())
    } catch (err) {
      if (!guard.isLatest(seq)) return
      setError(err instanceof ApiError ? err.message : '加载日志失败')
    } finally {
      if (guard.isLatest(seq)) setLoading(false)
    }
  }, [getCallOptions, guard])

  useEffect(() => {
    void load()
  }, [load])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter((row) => {
      if (levelFilter !== 'all' && row.level !== levelFilter) return false
      if (!q) return true
      return (
        row.message.toLowerCase().includes(q) ||
        row.source.toLowerCase().includes(q) ||
        row.level.toLowerCase().includes(q)
      )
    })
  }, [items, query, levelFilter])

  const levelBadgeVariant = (level: string): 'destructive' | 'secondary' | 'outline' => {
    if (level.includes('错')) return 'destructive'
    if (level.includes('警')) return 'secondary'
    return 'outline'
  }

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="w-48">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选来源或内容…"
              className="text-xs"
            />
          </InputGroup>
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={levelFilter}
            onValueChange={(v) => v && setLevelFilter(v)}
          >
            <ToggleGroupItem value="all" className="text-xs">
              全部
            </ToggleGroupItem>
            <ToggleGroupItem value="信息" className="text-xs">
              信息
            </ToggleGroupItem>
            <ToggleGroupItem value="警告" className="text-xs">
              警告
            </ToggleGroupItem>
            <ToggleGroupItem value="错误" className="text-xs">
              错误
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="刷新"
          disabled={loading}
          onClick={() => void load()}
        >
          <RefreshCw className={cn(loading && 'animate-spin')} />
        </Button>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : loading && items.length === 0 ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-8 w-full" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Activity />
            </EmptyMedia>
            <EmptyTitle>暂无匹配日志</EmptyTitle>
            <EmptyDescription>尝试清空搜索关键词或切换日志级别</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ScrollArea className="min-h-0 flex-1 rounded-2xl border">
          <div className="flex flex-col divide-y font-mono text-xs">
            {filtered.map((row, idx) => (
              <div
                key={row.id ?? idx}
                className="flex items-start gap-3 px-3.5 py-2.5 hover:bg-muted/30"
              >
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {formatLogMillis(row.time)}
                </span>
                <Badge variant={levelBadgeVariant(row.level)} className="shrink-0">
                  {row.source}
                </Badge>
                <span className="min-w-0 flex-1 break-all font-sans text-foreground">
                  {row.message}
                </span>
              </div>
            ))}
          </div>
        </ScrollArea>
      )}
    </div>
  )
}

export function SchemaTab() {
  const { getCallOptions } = useAppStore()
  const [spaces, setSpaces] = useState<DatabaseSpace[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [selectedName, setSelectedName] = useState<string | null>(null)
  const [showSystem, setShowSystem] = useState(false)
  const guard = useLatestRequest()

  const load = useCallback(async () => {
    const seq = guard.nextToken()
    setLoading(true)
    setError(null)
    try {
      const data = await manageCall<DatabaseSpace[]>(
        { ...getCallOptions(), scope: 'server' },
        { op: 'database_schema' }
      )
      if (!guard.isLatest(seq)) return
      const list = Array.isArray(data) ? data : []
      setSpaces(list)
      setSelectedName((curr) => {
        if (curr && list.some((s) => s.name === curr)) return curr
        return list.find((s) => !s.system)?.name || list[0]?.name || null
      })
    } catch (err) {
      if (!guard.isLatest(seq)) return
      setError(err instanceof ApiError ? err.message : '加载数据库结构失败')
    } finally {
      if (guard.isLatest(seq)) setLoading(false)
    }
  }, [getCallOptions, guard])

  useEffect(() => {
    void load()
  }, [load])

  const q = query.trim().toLowerCase()
  const appSpaces = useMemo(
    () => spaces.filter((s) => !s.system && (!q || s.name.toLowerCase().includes(q))),
    [spaces, q]
  )
  const sysSpaces = useMemo(
    () => spaces.filter((s) => s.system && (!q || s.name.toLowerCase().includes(q))),
    [spaces, q]
  )

  const activeSpace = useMemo(
    () => spaces.find((s) => s.name === selectedName) || null,
    [spaces, selectedName]
  )

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertCircle />
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    )
  }

  return (
    <div className="flex h-full min-h-0 overflow-hidden rounded-2xl border">
      <div className="flex w-48 shrink-0 flex-col border-r bg-muted/15">
        <div className="flex items-center gap-1 p-2">
          <InputGroup className="h-7 flex-1">
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选表…"
              className="text-xs"
            />
          </InputGroup>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="刷新"
            disabled={loading}
            onClick={() => void load()}
          >
            <RefreshCw className={cn(loading && 'animate-spin')} />
          </Button>
        </div>
        <Separator />
        <ScrollArea className="min-h-0 flex-1">
          {loading && spaces.length === 0 ? (
            <div className="flex flex-col gap-1.5 p-2">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-7 w-full" />
              ))}
            </div>
          ) : (
            <div className="flex flex-col gap-3 p-1.5">
              <div className="flex flex-col gap-0.5">
                <div className="px-2 pb-1 text-xs font-medium text-muted-foreground">
                  应用表 ({appSpaces.length})
                </div>
                {appSpaces.map((sp) => (
                  <Button
                    key={sp.name}
                    type="button"
                    variant={selectedName === sp.name ? 'secondary' : 'ghost'}
                    size="xs"
                    onClick={() => setSelectedName(sp.name)}
                    className={cn(
                      'h-7 w-full justify-start font-mono',
                      selectedName === sp.name ? 'font-medium' : 'font-normal text-muted-foreground'
                    )}
                  >
                    <Database data-icon="inline-start" />
                    <span className="truncate">{sp.name}</span>
                  </Button>
                ))}
              </div>

              {sysSpaces.length > 0 && (
                <Collapsible open={showSystem || Boolean(q)} onOpenChange={setShowSystem}>
                  <CollapsibleTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="w-full justify-start font-medium text-muted-foreground"
                    >
                      <ChevronRight
                        data-icon="inline-start"
                        className={cn(
                          'transition-transform',
                          (showSystem || Boolean(q)) && 'rotate-90'
                        )}
                      />
                      <span>系统表 ({sysSpaces.length})</span>
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="flex flex-col gap-0.5 pt-0.5">
                    {sysSpaces.map((sp) => (
                      <Button
                        key={sp.name}
                        type="button"
                        variant={selectedName === sp.name ? 'secondary' : 'ghost'}
                        size="xs"
                        onClick={() => setSelectedName(sp.name)}
                        className={cn(
                          'h-7 w-full justify-start font-mono',
                          selectedName === sp.name
                            ? 'font-medium'
                            : 'font-normal text-muted-foreground'
                        )}
                      >
                        <span className="truncate">{sp.name}</span>
                      </Button>
                    ))}
                  </CollapsibleContent>
                </Collapsible>
              )}
            </div>
          )}
        </ScrollArea>
      </div>

      <ScrollArea className="min-h-0 min-w-0 flex-1">
        {!activeSpace ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Database />
              </EmptyMedia>
              <EmptyTitle>未选择数据表</EmptyTitle>
              <EmptyDescription>从左侧选择任意表查看字段定义与索引结构</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="flex flex-col gap-5 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="font-mono text-sm font-semibold">{activeSpace.name}</h3>
                <Badge variant={activeSpace.system ? 'secondary' : 'outline'}>
                  {activeSpace.system ? '系统表' : '应用表'}
                </Badge>
              </div>
              <span className="text-xs tabular-nums text-muted-foreground">
                {activeSpace.fields.length} 字段 · {activeSpace.indexes.length} 索引
              </span>
            </div>

            <div className="flex flex-col gap-2">
              <div className="text-xs font-medium text-muted-foreground">字段定义</div>
              <div className="overflow-hidden rounded-xl border">
                <Table>
                  <TableHeader className="bg-muted/30">
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="w-12">#</TableHead>
                      <TableHead>名称</TableHead>
                      <TableHead>类型</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {activeSpace.fields.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={3} className="text-center text-xs text-muted-foreground">
                          无显式字段定义
                        </TableCell>
                      </TableRow>
                    ) : (
                      activeSpace.fields.map((f, idx) => (
                        <TableRow key={f.name}>
                          <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                            {idx + 1}
                          </TableCell>
                          <TableCell className="font-mono text-xs font-medium">{f.name}</TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground">
                            {f.type}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="text-xs font-medium text-muted-foreground">索引</div>
              <div className="overflow-hidden rounded-xl border">
                <Table>
                  <TableHeader className="bg-muted/30">
                    <TableRow className="hover:bg-transparent">
                      <TableHead>名称</TableHead>
                      <TableHead>类型</TableHead>
                      <TableHead>属性</TableHead>
                      <TableHead>列</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {activeSpace.indexes.map((idx) => (
                      <TableRow key={idx.name}>
                        <TableCell className="font-mono text-xs font-medium">
                          <span className="inline-flex items-center gap-1.5">
                            {idx.primary && <KeyRound className="size-3.5 text-muted-foreground" />}
                            {idx.name}
                          </span>
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {idx.type}
                        </TableCell>
                        <TableCell className="text-xs">
                          <div className="flex items-center gap-1">
                            {idx.primary && <Badge variant="secondary">主键</Badge>}
                            {idx.unique && <Badge variant="outline">唯一</Badge>}
                            {!idx.primary && !idx.unique && (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {(idx.parts || [])
                            .map(
                              (p) =>
                                `${activeSpace.fields[p.field - 1]?.name || `#${p.field}`}${p.path ? p.path : ''}:${p.type}`
                            )
                            .join(', ') || '—'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          </div>
        )}
      </ScrollArea>
    </div>
  )
}
