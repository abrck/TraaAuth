import React, { useCallback, useEffect, useState } from 'react'
import { AlertCircle, MoreHorizontal, Plus, Shield } from 'lucide-react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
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
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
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
import { createAdmin, deleteAdmin, getApiErrorMessage, listAdmins, updateAdmin } from '@/lib/api'
import { useLatestRequest } from '@/lib/useLatestRequest'
import { useAppStore } from '@/store/useAppStore'
import type { AdminUser, MemberPermissions, PermissionCapability } from '@shared/types'

const CAPABILITY_ITEMS: Array<{ key: PermissionCapability; label: string }> = [
  { key: 'licenses', label: '卡密管理' },
  { key: 'sessions', label: '会话与设备' },
  { key: 'settings', label: '软件设置' },
  { key: 'resources', label: '资源管理' },
  { key: 'software_manage', label: '创建与删除软件' }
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

export function MembersPage({ refreshKey = 0 }: { refreshKey?: number }) {
  const { getCallOptions, currentUser, apps } = useAppStore(
    useShallow((s) => ({
      getCallOptions: s.getCallOptions,
      currentUser: s.currentUser,
      apps: s.apps
    }))
  )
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
  const [togglingId, setTogglingId] = useState<string | null>(null)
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
      setError(getApiErrorMessage(err, '加载成员列表失败'))
    } finally {
      if (guard.isLatest(seq)) setLoading(false)
    }
  }, [getCallOptions, guard])

  useEffect(() => {
    void load()
  }, [load, refreshKey])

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
        await updateAdmin(getCallOptions(), editing.username, {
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
      setFormError(getApiErrorMessage(err, '保存失败'))
    } finally {
      setSaving(false)
    }
  }

  const handleToggleEnabled = async (u: AdminUser) => {
    setTogglingId(u.id)
    try {
      await updateAdmin(getCallOptions(), u.username, {
        enabled: !u.enabled
      })
      toast.success(!u.enabled ? '已启用' : '已停用')
      await load()
    } catch (err) {
      toast.error(getApiErrorMessage(err, '更新失败'))
    } finally {
      setTogglingId(null)
    }
  }

  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          共 {items.length} 名成员
        </span>
        <Button size="sm" onClick={openCreate}>
          <Plus data-icon="inline-start" />
          新建成员
        </Button>
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : loading && items.length === 0 ? (
        <div className="flex flex-col gap-2 rounded-lg border p-3">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader className="bg-muted/30">
              <TableRow className="hover:bg-transparent">
                <TableHead>成员</TableHead>
                <TableHead>角色</TableHead>
                <TableHead>权限范围</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((u) => {
                const isSelf = u.id === currentUser?.id
                return (
                  <ContextMenu key={u.id}>
                    <ContextMenuTrigger asChild>
                      <TableRow>
                        <TableCell>
                          <div className="flex items-center gap-2 font-mono text-xs font-medium">
                            <Shield className="size-3.5 text-muted-foreground" />
                            <span>{u.username}</span>
                            {isSelf && <Badge variant="outline">当前</Badge>}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant={u.role === 'owner' ? 'default' : 'secondary'}>
                            {u.role === 'owner' ? '超级管理员' : '成员'}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {summarizePermissions(u)}
                        </TableCell>
                        <TableCell>
                          <Badge variant={u.enabled ? 'outline' : 'secondary'}>
                            {u.enabled ? '启用' : '已停用'}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={`操作 ${u.username}`}
                              >
                                <MoreHorizontal />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-40">
                              <DropdownMenuGroup>
                                <DropdownMenuItem onSelect={() => openEdit(u)}>
                                  编辑成员
                                </DropdownMenuItem>
                              </DropdownMenuGroup>
                              {!isSelf && (
                                <>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuGroup>
                                    <DropdownMenuItem
                                      disabled={togglingId === u.id}
                                      onSelect={() => void handleToggleEnabled(u)}
                                    >
                                      {u.enabled ? '停用成员' : '启用成员'}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      variant="destructive"
                                      onSelect={() => setDeleteTarget(u)}
                                    >
                                      删除成员
                                    </DropdownMenuItem>
                                  </DropdownMenuGroup>
                                </>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      </TableRow>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="w-40">
                      <ContextMenuGroup>
                        <ContextMenuItem onSelect={() => openEdit(u)}>编辑成员</ContextMenuItem>
                      </ContextMenuGroup>
                      {!isSelf && (
                        <>
                          <ContextMenuSeparator />
                          <ContextMenuGroup>
                            <ContextMenuItem
                              disabled={togglingId === u.id}
                              onSelect={() => void handleToggleEnabled(u)}
                            >
                              {u.enabled ? '停用成员' : '启用成员'}
                            </ContextMenuItem>
                            <ContextMenuItem
                              variant="destructive"
                              onSelect={() => setDeleteTarget(u)}
                            >
                              删除成员
                            </ContextMenuItem>
                          </ContextMenuGroup>
                        </>
                      )}
                    </ContextMenuContent>
                  </ContextMenu>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>{editing ? `编辑成员 · ${editing.username}` : '新建成员'}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col gap-4">
            <ScrollArea className="-mx-1 min-h-0 flex-1 px-1">
              <div className="flex flex-col gap-4 py-1">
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
                          <SelectItem value="admin">普通成员</SelectItem>
                          <SelectItem value="owner">超级管理员</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>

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
                          <ScrollArea className="max-h-36 rounded-lg border">
                            <FieldGroup className="gap-2 p-3">
                              {apps.length === 0 ? (
                                <p className="text-xs text-muted-foreground">当前暂无软件</p>
                              ) : (
                                apps.map((sw) => {
                                  const cid = `member-app-${sw.id}`
                                  return (
                                    <Field key={sw.id} orientation="horizontal" className="gap-2">
                                      <Checkbox
                                        id={cid}
                                        checked={perms.app_ids.includes(sw.id)}
                                        onCheckedChange={(v) =>
                                          setPerms((p) => ({
                                            ...p,
                                            app_ids: v
                                              ? [...p.app_ids, sw.id]
                                              : p.app_ids.filter((id) => id !== sw.id)
                                          }))
                                        }
                                      />
                                      <FieldLabel htmlFor={cid} className="truncate text-xs font-normal">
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
                        <div className="divide-y rounded-lg border">
                          {CAPABILITY_ITEMS.map((cap) => {
                            const sid = `member-cap-${cap.key}`
                            return (
                              <label
                                key={cap.key}
                                htmlFor={sid}
                                className="flex cursor-pointer items-center justify-between px-3 py-2 text-xs"
                              >
                                <span>{cap.label}</span>
                                <Switch
                                  id={sid}
                                  aria-label={cap.label}
                                  checked={perms[cap.key]}
                                  onCheckedChange={(v) =>
                                    setPerms((p) => ({ ...p, [cap.key]: Boolean(v) }))
                                  }
                                />
                              </label>
                            )
                          })}
                        </div>
                      </FieldSet>
                    </>
                  )}

                  {formError && <FieldError>{formError}</FieldError>}
                </FieldGroup>
              </div>
            </ScrollArea>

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
                  await deleteAdmin(getCallOptions(), deleteTarget.username)
                  toast.success('已删除成员')
                  setDeleteTarget(null)
                  await load()
                } catch (err) {
                  toast.error(getApiErrorMessage(err, '删除失败'))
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
