// @title 环境变量
// @icon sliders
// @order 50
// @perm settings

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Copy,
  Download,
  Eye,
  EyeOff,
  Globe,
  Lock,
  Pencil,
  Plus,
  Search,
  Shield,
  Sliders,
  Trash2
} from 'lucide-react'
import {
  Badge,
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  useTraa
} from '@traa/ui'
import { formatUnixTime } from '../lib/format'
import { ConfirmActionDialog, ErrorAlert, TableSkeleton } from '../components/FormFields'

type VarScope = 'internal' | 'auth' | 'public'

interface EnvVarItem {
  key: string
  value: string
  scope: VarScope
  enabled: boolean
  note: string
  updated: number
}

const SCOPE_META: Record<
  VarScope,
  { label: string; variant: 'secondary' | 'outline' | 'default' }
> = {
  internal: { label: '仅服务端脚本', variant: 'secondary' },
  auth: { label: '登录后可读', variant: 'default' },
  public: { label: '公开可读', variant: 'outline' }
}

function ScopeIcon({ scope }: { scope: VarScope }) {
  if (scope === 'public') return <Globe className="size-3" />
  if (scope === 'auth') return <Lock className="size-3" />
  return <Shield className="size-3" />
}

function formatDotEnvValue(val: string): string {
  if (/[\s#"'\r\n]/.test(val)) {
    return `"${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`
  }
  return val
}

export default function VarsPage() {
  const traa = useTraa()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [vars, setVars] = useState<EnvVarItem[]>([])
  const [search, setSearch] = useState('')
  const [scopeFilter, setScopeFilter] = useState<string>('all')
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(new Set())

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [varKey, setVarKey] = useState('')
  const [varValue, setVarValue] = useState('')
  const [varScope, setVarScope] = useState<VarScope>('internal')
  const [varEnabled, setVarEnabled] = useState(true)
  const [varNote, setVarNote] = useState('')
  const [varError, setVarError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const [togglingKey, setTogglingKey] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<EnvVarItem | null>(null)
  const [deleting, setDeleting] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await traa.invoke<{ items?: EnvVarItem[] }>('vars_list', {})
      setVars(Array.isArray(res.items) ? res.items : [])
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载环境变量失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const filteredVars = useMemo(() => {
    const q = search.trim().toLowerCase()
    return vars.filter((v) => {
      if (scopeFilter !== 'all' && v.scope !== scopeFilter) return false
      if (!q) return true
      return v.key.toLowerCase().includes(q) || (v.note || '').toLowerCase().includes(q)
    })
  }, [vars, search, scopeFilter])

  const toggleReveal = (key: string) => {
    setRevealedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const openCreate = () => {
    setEditingKey(null)
    setVarKey('')
    setVarValue('')
    setVarScope('internal')
    setVarEnabled(true)
    setVarNote('')
    setVarError(null)
    setDialogOpen(true)
  }

  const openEdit = (item: EnvVarItem) => {
    setEditingKey(item.key)
    setVarKey(item.key)
    setVarValue(item.value)
    setVarScope(item.scope)
    setVarEnabled(item.enabled)
    setVarNote(item.note)
    setVarError(null)
    setDialogOpen(true)
  }

  const saveVar = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!varKey.trim()) {
      setVarError('请填写变量名')
      return
    }
    setSaving(true)
    setVarError(null)
    try {
      await traa.invoke('vars_set', {
        key: varKey.trim(),
        value: varValue,
        scope: varScope,
        enabled: varEnabled,
        note: varNote.trim()
      })
      setDialogOpen(false)
      void traa.toast('环境变量已保存', 'success')
      await load()
    } catch (err) {
      setVarError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const exportDotEnv = async () => {
    if (filteredVars.length === 0) return
    const content =
      filteredVars.map((v) => `${v.key}=${formatDotEnvValue(v.value)}`).join('\n') + '\n'
    const saved = await traa.saveFile(`${traa.software?.name || 'software'}.env`, content)
    if (!saved.canceled && !saved.error) {
      void traa.toast(`已导出 ${filteredVars.length} 项变量`, 'success')
    } else if (saved.error) {
      void traa.toast(saved.error, 'error')
    }
  }

  const toggleVarEnabled = async (v: EnvVarItem) => {
    const nextEnabled = !v.enabled
    setTogglingKey(v.key)
    try {
      await traa.invoke('vars_toggle', {
        key: v.key,
        enabled: nextEnabled
      })
      void traa.toast(nextEnabled ? `已启用 ${v.key}` : `已停用 ${v.key}`, 'success')
      await load()
    } catch (err) {
      void traa.toast(err instanceof Error ? err.message : '操作失败', 'error')
    } finally {
      setTogglingKey(null)
    }
  }

  const hasFilters = Boolean(search.trim() || scopeFilter !== 'all')

  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="w-60">
            <InputGroupAddon align="inline-start">
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索变量名或备注"
            />
          </InputGroup>
          <Select value={scopeFilter} onValueChange={setScopeFilter}>
            <SelectTrigger className="w-36" aria-label="权限筛选">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectGroup>
                <SelectItem value="all">全部权限</SelectItem>
                <SelectItem value="internal">仅服务端脚本</SelectItem>
                <SelectItem value="auth">登录后可读</SelectItem>
                <SelectItem value="public">公开可读</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={filteredVars.length === 0}
            onClick={() => void exportDotEnv()}
          >
            <Download data-icon="inline-start" />
            导出
          </Button>
          <Button size="sm" onClick={openCreate}>
            <Plus data-icon="inline-start" />
            新建变量
          </Button>
        </div>
      </div>

      {error && <ErrorAlert message={error} onRetry={() => void load()} />}

      {loading && vars.length === 0 ? (
        <TableSkeleton rows={4} />
      ) : vars.length === 0 ? (
        <Empty className="rounded-lg border py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Sliders />
            </EmptyMedia>
            <EmptyTitle>暂无环境变量</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" onClick={openCreate}>
              <Plus data-icon="inline-start" />
              新建变量
            </Button>
          </EmptyContent>
        </Empty>
      ) : filteredVars.length === 0 ? (
        <Empty className="rounded-lg border py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Search />
            </EmptyMedia>
            <EmptyTitle>无匹配变量</EmptyTitle>
          </EmptyHeader>
          {hasFilters && (
            <EmptyContent>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setSearch('')
                  setScopeFilter('all')
                }}
              >
                清空筛选
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader className="bg-muted/30">
              <TableRow className="hover:bg-transparent">
                <TableHead>变量名</TableHead>
                <TableHead>权限</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>变量值</TableHead>
                <TableHead>备注</TableHead>
                <TableHead>更新时间</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredVars.map((v) => {
                const scopeMeta = SCOPE_META[v.scope] || SCOPE_META.internal
                const revealed = revealedKeys.has(v.key)
                return (
                  <ContextMenu key={v.key}>
                    <ContextMenuTrigger asChild>
                      <TableRow className="group">
                        <TableCell className="font-mono text-xs font-medium">{v.key}</TableCell>
                        <TableCell>
                          <Badge variant={scopeMeta.variant} className="gap-1">
                            <ScopeIcon scope={v.scope} />
                            {scopeMeta.label}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant={v.enabled ? 'outline' : 'secondary'}>
                            {v.enabled ? '启用' : '已停用'}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <span className="max-w-[240px] truncate font-mono text-xs text-muted-foreground">
                              {revealed ? v.value || '（空）' : '••••••••'}
                            </span>
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={revealed ? '隐藏值' : '显示值'}
                              className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                              onClick={() => toggleReveal(v.key)}
                            >
                              {revealed ? <EyeOff /> : <Eye />}
                            </Button>
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label="复制值"
                              className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                              onClick={async () => {
                                if (await traa.copy(v.value)) {
                                  void traa.toast(`已复制 ${v.key}`, 'success')
                                }
                              }}
                            >
                              <Copy />
                            </Button>
                          </div>
                        </TableCell>
                        <TableCell className="max-w-[160px] truncate text-xs text-muted-foreground">
                          {v.note || '—'}
                        </TableCell>
                        <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
                          {formatUnixTime(v.updated)}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex items-center gap-1">
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={`编辑 ${v.key}`}
                              onClick={() => openEdit(v)}
                            >
                              <Pencil />
                            </Button>
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              className="text-destructive hover:text-destructive"
                              aria-label={`删除 ${v.key}`}
                              onClick={() => setDeleteTarget(v)}
                            >
                              <Trash2 />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="w-40">
                      <ContextMenuGroup>
                        <ContextMenuItem onSelect={() => openEdit(v)}>编辑变量</ContextMenuItem>
                        <ContextMenuItem onSelect={() => toggleReveal(v.key)}>
                          {revealed ? '隐藏值' : '显示值'}
                        </ContextMenuItem>
                        <ContextMenuItem
                          onSelect={async () => {
                            if (await traa.copy(v.value)) {
                              void traa.toast(`已复制 ${v.key}`, 'success')
                            }
                          }}
                        >
                          复制值
                        </ContextMenuItem>
                      </ContextMenuGroup>
                      <ContextMenuSeparator />
                      <ContextMenuGroup>
                        <ContextMenuItem
                          disabled={togglingKey === v.key}
                          onSelect={() => void toggleVarEnabled(v)}
                        >
                          {v.enabled ? '停用变量' : '启用变量'}
                        </ContextMenuItem>
                        <ContextMenuItem variant="destructive" onSelect={() => setDeleteTarget(v)}>
                          删除变量
                        </ContextMenuItem>
                      </ContextMenuGroup>
                    </ContextMenuContent>
                  </ContextMenu>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>{editingKey ? `编辑变量 · ${editingKey}` : '新建环境变量'}</DialogTitle>
          </DialogHeader>
          <form onSubmit={saveVar} className="flex flex-col gap-4">
            <FieldGroup className="gap-3.5">
              <Field>
                <FieldLabel htmlFor="ev-key">变量名</FieldLabel>
                <Input
                  id="ev-key"
                  disabled={Boolean(editingKey)}
                  autoFocus={!editingKey}
                  className="font-mono text-xs"
                  value={varKey}
                  onChange={(e) => {
                    setVarKey(e.target.value)
                    setVarError(null)
                  }}
                  placeholder="API_ENDPOINT"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="ev-value">变量值</FieldLabel>
                <Textarea
                  id="ev-value"
                  rows={3}
                  className="font-mono text-xs"
                  value={varValue}
                  onChange={(e) => setVarValue(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="ev-scope">读取权限</FieldLabel>
                <Select value={varScope} onValueChange={(v) => setVarScope(v as VarScope)}>
                  <SelectTrigger id="ev-scope" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectGroup>
                      <SelectItem value="internal">仅服务端脚本</SelectItem>
                      <SelectItem value="auth">登录后可读</SelectItem>
                      <SelectItem value="public">公开可读</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="ev-note">备注（可选）</FieldLabel>
                <Input
                  id="ev-note"
                  value={varNote}
                  onChange={(e) => setVarNote(e.target.value)}
                />
              </Field>
              {varError && <FieldError>{varError}</FieldError>}
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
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

      <ConfirmActionDialog
        open={Boolean(deleteTarget)}
        title={`删除环境变量「${deleteTarget?.key || ''}」`}
        description="删除后，软件 Lua 脚本与客户端 SDK 将立即无法读取该变量，此操作无法撤销。"
        confirmLabel="删除"
        danger
        busy={deleting}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return
          setDeleting(true)
          try {
            await traa.invoke('vars_delete', { key: deleteTarget.key })
            void traa.toast('已删除变量', 'success')
            setDeleteTarget(null)
            await load()
          } catch (err) {
            void traa.toast(err instanceof Error ? err.message : '删除失败', 'error')
          } finally {
            setDeleting(false)
          }
        }}
      />
    </div>
  )
}
