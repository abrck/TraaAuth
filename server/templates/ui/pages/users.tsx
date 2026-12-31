// @title 用户管理
// @icon user
// @order 25
// @perm licenses

import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Ban,
  Check,
  Edit3,
  KeyRound,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
  User
} from 'lucide-react'
import {
  Badge,
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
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
  useTraa
} from '@traa/ui'
import {
  formatUnixTime,
  formatUserBestExpiry,
  getBestLicenseStatusMeta,
  USER_STATUS_META,
  type CardTypeRecord,
  type UserSummary
} from '../lib/format'
import { ConfirmActionDialog, ErrorAlert, TableSkeleton } from '../components/FormFields'
import { UserDetailDrawer } from '../components/UserDetailDrawer'
import { CreateUserDialog, DeleteUserDialog, EditUserDialog } from '../components/UserDialogs'
import { IssueForUserDialog } from '../components/UserIssueDialog'

export default function UsersPage() {
  const traa = useTraa()
  const search = traa.filters.search || ''
  const statusFilter = traa.filters.status || ''

  const [items, setItems] = useState<UserSummary[]>([])
  const [cardTypes, setCardTypes] = useState<CardTypeRecord[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [detail, setDetail] = useState<UserSummary | null>(null)
  const [detailRefreshKey, setDetailRefreshKey] = useState(0)
  const [createOpen, setCreateOpen] = useState(false)
  const [editTarget, setEditTarget] = useState<UserSummary | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<UserSummary | null>(null)
  const [issueTarget, setIssueTarget] = useState<UserSummary | null>(null)
  const [banTarget, setBanTarget] = useState<UserSummary | null>(null)
  const [banBusy, setBanBusy] = useState(false)
  const seqRef = useRef(0)

  const load = useCallback(
    async (nextCursor?: string | null, append = false) => {
      const seq = ++seqRef.current
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const input: Record<string, unknown> = {}
        if (search.trim()) input.search = search.trim()
        if (statusFilter) input.status = statusFilter
        if (nextCursor) input.after = nextCursor
        const res = await traa.invoke<{ items?: UserSummary[]; after?: string }>('users', input)
        if (seq !== seqRef.current) return
        const rows = Array.isArray(res.items) ? res.items : []
        setItems((prev) => (append ? [...prev, ...rows] : rows))
        setCursor(res.after || null)
      } catch (err) {
        if (seq !== seqRef.current) return
        setError(err instanceof Error ? err.message : '加载用户失败')
      } finally {
        if (seq === seqRef.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [search, statusFilter]
  )

  useEffect(() => {
    void traa
      .invoke<{ items?: CardTypeRecord[] }>('card_types', {})
      .then((res) => setCardTypes(Array.isArray(res.items) ? res.items : []))
      .catch(() => {})
  }, [])

  useEffect(() => {
    const t = window.setTimeout(() => void load(null, false), 150)
    return () => window.clearTimeout(t)
  }, [load])

  const handleToggleBan = async (u: UserSummary) => {
    if (u.status === 'banned') {
      try {
        await traa.invoke('user_unban', { id: u.id })
        void traa.toast('已解封用户', 'success')
        await load(null, false)
        setDetailRefreshKey((n) => n + 1)
      } catch (err) {
        void traa.toast(err instanceof Error ? err.message : '操作失败', 'error')
      }
      return
    }
    setBanTarget(u)
  }

  const hasFilters = Boolean(search.trim() || statusFilter)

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
              onChange={(e) => traa.setFilter('search', e.target.value)}
              placeholder="搜索用户名或备注"
            />
          </InputGroup>
          <Select
            value={statusFilter || 'all'}
            onValueChange={(v) => traa.setFilter('status', v === 'all' ? '' : v)}
          >
            <SelectTrigger className="w-32" aria-label="账号状态">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectGroup>
                <SelectItem value="all">全部状态</SelectItem>
                {Object.entries(USER_STATUS_META).map(([key, meta]) => (
                  <SelectItem key={key} value={key}>
                    {meta.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>

        <Button size="sm" onClick={() => setCreateOpen(true)}>
          <Plus data-icon="inline-start" />
          新建用户
        </Button>
      </div>

      {error && <ErrorAlert message={error} onRetry={() => void load(null, false)} />}
      {!error && loading && items.length === 0 && <TableSkeleton rows={5} />}
      {!error && !loading && items.length === 0 && (
        <Empty className="rounded-lg border py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <User />
            </EmptyMedia>
            <EmptyTitle>{hasFilters ? '无匹配用户' : '还没有用户'}</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            {hasFilters ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  traa.setFilter('search', '')
                  traa.setFilter('status', '')
                }}
              >
                清空筛选
              </Button>
            ) : (
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <Plus data-icon="inline-start" />
                新建用户
              </Button>
            )}
          </EmptyContent>
        </Empty>
      )}
      {!error && items.length > 0 && (
        <div className="flex flex-col gap-3">
          <div className="overflow-hidden rounded-lg border">
            <Table>
              <TableHeader className="bg-muted/30">
                <TableRow className="hover:bg-transparent">
                  <TableHead>用户名</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>授权</TableHead>
                  <TableHead>到期时间</TableHead>
                  <TableHead>在线</TableHead>
                  <TableHead>最近登录</TableHead>
                  <TableHead>备注</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((u) => {
                  const st = USER_STATUS_META[u.status] || {
                    label: u.status,
                    variant: 'outline' as const
                  }
                  const bestMeta = getBestLicenseStatusMeta(u.best_status)
                  return (
                    <TableRow key={u.id} onClick={() => setDetail(u)} className="cursor-pointer">
                      <TableCell className="font-mono text-xs font-medium text-foreground">
                        {u.username}
                      </TableCell>
                      <TableCell>
                        <Badge variant={st.variant}>{st.label}</Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs tabular-nums text-muted-foreground">
                            {u.active_license_count ?? 0}/{u.license_count ?? 0}
                          </span>
                          <Badge variant={bestMeta.variant} className="text-[11px]">
                            {bestMeta.label}
                          </Badge>
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums">
                        {formatUserBestExpiry(u)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums">
                        <span
                          className={cn(
                            u.online || Boolean(u.sessions)
                              ? 'font-medium text-foreground'
                              : 'text-muted-foreground'
                          )}
                        >
                          {u.sessions ?? 0}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
                        {u.last_login ? formatUnixTime(u.last_login) : '—'}
                      </TableCell>
                      <TableCell className="max-w-[160px] truncate text-xs text-muted-foreground">
                        {u.note || '—'}
                      </TableCell>
                      <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-1">
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => setIssueTarget(u)}
                          >
                            <Plus data-icon="inline-start" />
                            发卡
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon-xs" aria-label="更多操作">
                                <MoreHorizontal />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-36">
                              <DropdownMenuGroup>
                                <DropdownMenuItem onSelect={() => setDetail(u)}>
                                  查看详情
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onSelect={() => void traa.navigate('licenses', { owner: u.username })}
                                >
                                  <KeyRound />
                                  名下卡密
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => setEditTarget(u)}>
                                  <Edit3 />
                                  编辑账号
                                </DropdownMenuItem>
                              </DropdownMenuGroup>
                              <DropdownMenuSeparator />
                              <DropdownMenuGroup>
                                <DropdownMenuItem
                                  variant={u.status === 'banned' ? undefined : 'destructive'}
                                  onSelect={() => void handleToggleBan(u)}
                                >
                                  {u.status === 'banned' ? <Check /> : <Ban />}
                                  {u.status === 'banned' ? '解封' : '封禁'}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  variant="destructive"
                                  onSelect={() => setDeleteTarget(u)}
                                >
                                  <Trash2 />
                                  删除
                                </DropdownMenuItem>
                              </DropdownMenuGroup>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>

          {cursor && (
            <div className="flex justify-center">
              <Button
                variant="outline"
                size="sm"
                disabled={loadingMore}
                onClick={() => void load(cursor, true)}
              >
                {loadingMore && <Spinner data-icon="inline-start" />}
                加载更多
              </Button>
            </div>
          )}
        </div>
      )}

      <CreateUserDialog
        open={createOpen}
        cardTypes={cardTypes}
        onClose={() => setCreateOpen(false)}
        onCreated={() => void load(null, false)}
      />

      <EditUserDialog
        user={editTarget}
        onClose={() => setEditTarget(null)}
        onSaved={() => {
          void load(null, false)
          setDetailRefreshKey((n) => n + 1)
        }}
      />

      <DeleteUserDialog
        user={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={() => {
          if (detail && deleteTarget && detail.id === deleteTarget.id) setDetail(null)
          void load(null, false)
        }}
      />

      <IssueForUserDialog
        user={issueTarget}
        cardTypes={cardTypes}
        onClose={() => setIssueTarget(null)}
        onIssued={() => {
          void load(null, false)
          setDetailRefreshKey((n) => n + 1)
        }}
      />

      <UserDetailDrawer
        user={detail}
        refreshKey={detailRefreshKey}
        onClose={() => setDetail(null)}
        onEdit={setEditTarget}
        onToggleBan={(u) => void handleToggleBan(u)}
        onDelete={setDeleteTarget}
        onIssueForUser={setIssueTarget}
      />

      <ConfirmActionDialog
        open={Boolean(banTarget)}
        title="封禁账号"
        description={`封禁用户「${banTarget?.username || ''}」并断开其在线会话？`}
        confirmLabel="封禁"
        danger
        busy={banBusy}
        onClose={() => setBanTarget(null)}
        onConfirm={async () => {
          if (!banTarget) return
          setBanBusy(true)
          try {
            await traa.invoke('user_ban', { id: banTarget.id })
            void traa.toast('已封禁用户', 'success')
            setBanTarget(null)
            await load(null, false)
            setDetailRefreshKey((n) => n + 1)
          } catch (err) {
            void traa.toast(err instanceof Error ? err.message : '操作失败', 'error')
          } finally {
            setBanBusy(false)
          }
        }}
      />
    </div>
  )
}
