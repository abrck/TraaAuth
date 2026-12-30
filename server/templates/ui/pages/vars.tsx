// @title 环境变量
// @icon sliders
// @order 50
// @perm settings

import React, { useCallback, useEffect, useState } from 'react'
import { Globe, Lock, Pencil, Plus, Shield, Sliders, Trash2 } from 'lucide-react'
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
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
  FieldTitle,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Switch,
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
  { label: string; description: string; variant: 'secondary' | 'outline' | 'default' }
> = {
  internal: {
    label: '仅服务端脚本',
    description: '仅软件 Lua 源码可通过 ctx.var() 读取，SDK 永远不可读',
    variant: 'secondary'
  },
  auth: {
    label: '登录后可读',
    description: '软件 Lua 源码与已通过授权登录的 SDK 可读',
    variant: 'default'
  },
  public: {
    label: '公开可读',
    description: '软件 Lua 源码与登录前/后的 SDK 均可读取',
    variant: 'outline'
  }
}

function ScopeIcon({ scope }: { scope: VarScope }) {
  if (scope === 'public') return <Globe className="size-3" />
  if (scope === 'auth') return <Lock className="size-3" />
  return <Shield className="size-3" />
}

export default function VarsPage() {
  const traa = useTraa()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [vars, setVars] = useState<EnvVarItem[]>([])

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

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 pb-12">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          软件 Lua 源码可通过 <code className="font-mono">ctx.var(&quot;KEY&quot;)</code>{' '}
          读取全部已启用变量；客户端 SDK 仅可按权限读取（最多 100 项）。
        </p>
        <Button size="sm" onClick={openCreate}>
          <Plus data-icon="inline-start" />
          新建变量
        </Button>
      </div>

      {error && <ErrorAlert message={error} onRetry={() => void load()} />}

      {loading && vars.length === 0 ? (
        <TableSkeleton rows={3} />
      ) : vars.length === 0 ? (
        <Empty className="border py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Sliders />
            </EmptyMedia>
            <EmptyTitle>暂无环境变量</EmptyTitle>
            <EmptyDescription>
              为当前软件配置脚本密钥、远程开关或业务参数，并按权限控制 SDK 读取范围
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" variant="outline" onClick={openCreate}>
              <Plus data-icon="inline-start" />
              新建变量
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader className="bg-muted/30">
              <TableRow className="hover:bg-transparent">
                <TableHead>变量名</TableHead>
                <TableHead>读取权限</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>变量值</TableHead>
                <TableHead>备注</TableHead>
                <TableHead>更新时间</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {vars.map((v) => {
                const scopeMeta = SCOPE_META[v.scope] || SCOPE_META.internal
                return (
                  <TableRow key={v.key}>
                    <TableCell className="font-mono text-xs font-medium">{v.key}</TableCell>
                    <TableCell>
                      <Badge variant={scopeMeta.variant} className="gap-1">
                        <ScopeIcon scope={v.scope} />
                        {scopeMeta.label}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Switch
                          aria-label={`启停变量 ${v.key}`}
                          checked={v.enabled}
                          disabled={togglingKey === v.key}
                          onCheckedChange={async (checked) => {
                            setTogglingKey(v.key)
                            try {
                              await traa.invoke('vars_toggle', {
                                key: v.key,
                                enabled: Boolean(checked)
                              })
                              void traa.toast(
                                checked ? `已启用变量 ${v.key}` : `已停用变量 ${v.key}`,
                                'success'
                              )
                              await load()
                            } catch (err) {
                              void traa.toast(
                                err instanceof Error ? err.message : '操作失败',
                                'error'
                              )
                            } finally {
                              setTogglingKey(null)
                            }
                          }}
                        />
                        <Badge variant={v.enabled ? 'default' : 'secondary'}>
                          {v.enabled ? '启用' : '停用'}
                        </Badge>
                      </div>
                    </TableCell>
                    <TableCell className="max-w-[200px] truncate font-mono text-xs text-muted-foreground">
                      {v.value}
                    </TableCell>
                    <TableCell className="max-w-[140px] truncate text-xs text-muted-foreground">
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
                  placeholder="例如：API_ENDPOINT"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="ev-value">变量值</FieldLabel>
                <Textarea
                  id="ev-value"
                  rows={4}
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
                      <SelectItem value="internal">仅服务端脚本（SDK 不可读）</SelectItem>
                      <SelectItem value="auth">登录后可读（脚本 + 已登录 SDK）</SelectItem>
                      <SelectItem value="public">公开可读（脚本 + 任意 SDK）</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <FieldDescription>{SCOPE_META[varScope].description}</FieldDescription>
              </Field>
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldTitle>启用该变量</FieldTitle>
                  <FieldDescription>停用后脚本与 SDK 均无法读取该变量</FieldDescription>
                </FieldContent>
                <Switch checked={varEnabled} onCheckedChange={(v) => setVarEnabled(Boolean(v))} />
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
