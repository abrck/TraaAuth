import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Copy, Plus } from 'lucide-react'
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  ScrollArea,
  Separator,
  Skeleton,
  useTraa
} from '@traa/ui'
import {
  formatLicenseExpiry,
  formatSeatSpec,
  formatUnixTime,
  LICENSE_STATUS_META,
  USER_STATUS_META,
  type OwnedLicenseDetail,
  type UserSummary
} from '../lib/format'
import { ErrorAlert } from './FormFields'

export function UserDetailDrawer({
  user,
  refreshKey,
  onClose,
  onEdit,
  onToggleBan,
  onDelete,
  onIssueForUser
}: {
  user: UserSummary | null
  refreshKey: number
  onClose: () => void
  onEdit: (user: UserSummary) => void
  onToggleBan: (user: UserSummary) => void
  onDelete: (user: UserSummary) => void
  onIssueForUser: (user: UserSummary) => void
}) {
  const traa = useTraa()
  const [summary, setSummary] = useState<UserSummary | null>(null)
  const [licenses, setLicenses] = useState<OwnedLicenseDetail[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)

  const loadDetail = useCallback(async (targetId: string) => {
    const seq = ++seqRef.current
    setLoading(true)
    setError(null)
    try {
      const res = await traa.invoke<{ item?: UserSummary; licenses?: OwnedLicenseDetail[] }>(
        'user_detail',
        { id: targetId }
      )
      if (seq !== seqRef.current) return
      setSummary(res.item || null)
      setLicenses(Array.isArray(res.licenses) ? res.licenses : [])
    } catch (err) {
      if (seq !== seqRef.current) return
      setError(err instanceof Error ? err.message : '加载用户详情失败')
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!user) {
      setSummary(null)
      setLicenses([])
      setError(null)
      return
    }
    setSummary(user)
    void loadDetail(user.id)
  }, [user, refreshKey, loadDetail])

  const current = summary || user

  return (
    <Dialog open={Boolean(user)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>{current?.username}</DialogTitle>
          {current && <DialogDescription className="font-mono text-xs">{current.id}</DialogDescription>}
        </DialogHeader>

        {current && (
          <ScrollArea className="-mx-1 min-h-0 flex-1 px-1">
            <div className="flex flex-col gap-4 py-1 text-xs">
              <div className="divide-y">
                <div className="flex items-center justify-between gap-4 py-2.5">
                  <span className="shrink-0 text-muted-foreground">状态</span>
                  <Badge variant={USER_STATUS_META[current.status]?.variant || 'outline'}>
                    {USER_STATUS_META[current.status]?.label || current.status}
                  </Badge>
                </div>
                {[
                  ['在线会话', String(current.sessions ?? 0)],
                  ['创建时间', formatUnixTime(current.created)],
                  ['最近登录', current.last_login ? formatUnixTime(current.last_login) : '—'],
                  ['最近 IP', current.last_ip || '—'],
                  ...(current.note ? [['备注', current.note]] : [])
                ].map(([k, v]) => (
                  <div key={k} className="flex items-start justify-between gap-4 py-2.5">
                    <span className="shrink-0 text-muted-foreground">{k}</span>
                    <span className="break-all text-right font-mono tabular-nums">{v}</span>
                  </div>
                ))}
              </div>

              <Separator />

              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-muted-foreground">
                    可用授权（{licenses.length}）
                  </span>
                  <Button size="xs" variant="outline" onClick={() => onIssueForUser(current)}>
                    <Plus data-icon="inline-start" />
                    发卡
                  </Button>
                </div>

                {error && <ErrorAlert message={error} onRetry={() => void loadDetail(current.id)} />}

                {loading && licenses.length === 0 && (
                  <div className="flex flex-col gap-2">
                    <Skeleton className="h-10 w-full rounded-md" />
                    <Skeleton className="h-10 w-full rounded-md" />
                  </div>
                )}

                {!loading && !error && licenses.length === 0 && (
                  <div className="py-4 text-center text-muted-foreground">暂无归属卡密</div>
                )}

                {licenses.length > 0 && (
                  <div className="divide-y rounded-lg border">
                    {licenses.map((lic) => {
                      const st = LICENSE_STATUS_META[lic.status] || {
                        label: lic.status,
                        variant: 'outline' as const
                      }
                      return (
                        <div
                          key={lic.id}
                          onClick={() => {
                            onClose()
                            void traa.navigate('licenses', { search: lic.id })
                          }}
                          className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 transition-colors hover:bg-muted/40"
                        >
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-mono font-medium">
                                {lic.key}
                              </span>
                              <Badge variant={st.variant} className="text-[10px]">
                                {st.label}
                              </Badge>
                              {lic.access_role === 'member' && (
                                <Badge variant="secondary" className="text-[10px]">
                                  共享
                                </Badge>
                              )}
                            </div>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {lic.card_type_name ? `${lic.card_type_name} · ` : ''}
                              {formatSeatSpec(lic)} · {formatLicenseExpiry(lic)}
                            </span>
                          </div>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label="复制卡密"
                            onClick={async (e) => {
                              e.stopPropagation()
                              if (await traa.copy(lic.key)) void traa.toast('已复制', 'success')
                            }}
                          >
                            <Copy />
                          </Button>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              <Separator />

              <div className="flex flex-wrap gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    onClose()
                    onEdit(current)
                  }}
                >
                  编辑
                </Button>
                <Button
                  size="xs"
                  variant={current.status === 'banned' ? 'outline' : 'destructive'}
                  onClick={() => {
                    onClose()
                    onToggleBan(current)
                  }}
                >
                  {current.status === 'banned' ? '解封' : '封禁'}
                </Button>
                <Button
                  size="xs"
                  variant="destructive"
                  onClick={() => {
                    onClose()
                    onDelete(current)
                  }}
                >
                  删除
                </Button>
              </div>
            </div>
          </ScrollArea>
        )}
      </DialogContent>
    </Dialog>
  )
}
