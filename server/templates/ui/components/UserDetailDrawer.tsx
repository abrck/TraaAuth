import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Copy, ExternalLink, KeyRound, Plus, Snowflake, Sun, Unlink } from 'lucide-react'
import {
  Badge,
  Button,
  ScrollArea,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Skeleton,
  useTraa
} from '@traa/ui'
import {
  formatDeviceLimit,
  formatLicenseExpiry,
  formatUnixTime,
  LICENSE_STATUS_META,
  maskSecret,
  USER_STATUS_META,
  type OwnedLicenseDetail,
  type UserSummary
} from '../lib/format'
import { ConfirmActionDialog, ErrorAlert } from './FormFields'

interface LicenseQuickConfirm {
  action: 'unbind' | 'freeze'
  title: string
  description: string
  licenseId: string
}

export function UserDetailDrawer({
  user,
  refreshKey,
  onClose,
  onEdit,
  onToggleBan,
  onDelete,
  onIssueForUser,
  onChanged
}: {
  user: UserSummary | null
  refreshKey: number
  onClose: () => void
  onEdit: (user: UserSummary) => void
  onToggleBan: (user: UserSummary) => void
  onDelete: (user: UserSummary) => void
  onIssueForUser: (user: UserSummary) => void
  onChanged: () => void
}) {
  const traa = useTraa()
  const [summary, setSummary] = useState<UserSummary | null>(null)
  const [licenses, setLicenses] = useState<OwnedLicenseDetail[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmSpec, setConfirmSpec] = useState<LicenseQuickConfirm | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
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

  const runLicenseAction = async (action: 'unbind' | 'freeze' | 'thaw', licenseId: string, msg: string) => {
    setActionBusy(true)
    try {
      await traa.invoke(action, { ids: [licenseId] })
      void traa.toast(msg, 'success')
      setConfirmSpec(null)
      if (current) await loadDetail(current.id)
      onChanged()
    } catch (err) {
      void traa.toast(err instanceof Error ? err.message : '操作失败', 'error')
    } finally {
      setActionBusy(false)
    }
  }

  return (
    <>
      <Sheet open={Boolean(user)} onOpenChange={(o) => !o && onClose()}>
        <SheetContent className="sm:max-w-[500px]">
          <SheetHeader>
            <SheetTitle>用户详情 · {current?.username}</SheetTitle>
            {current && (
              <SheetDescription className="font-mono text-xs">{current.id}</SheetDescription>
            )}
          </SheetHeader>

          {current && (
            <ScrollArea className="min-h-0 flex-1">
              <div className="flex flex-col gap-4 px-4 pb-6">
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="flex flex-col gap-1 rounded-md border p-2.5">
                    <span className="text-muted-foreground">账号状态</span>
                    <div>
                      <Badge variant={USER_STATUS_META[current.status]?.variant || 'outline'}>
                        {USER_STATUS_META[current.status]?.label || current.status}
                      </Badge>
                    </div>
                  </div>
                  {[
                    [
                      '归属卡密',
                      `${current.active_license_count ?? 0} 可用 / 共 ${current.license_count ?? 0} 张`
                    ],
                    ['在线会话', String(current.sessions ?? 0)],
                    ['创建时间', formatUnixTime(current.created)],
                    ['最近登录', current.last_login ? formatUnixTime(current.last_login) : '—'],
                    ['最近 IP', current.last_ip || '—'],
                    ['备注', current.note || '—']
                  ].map(([k, v]) => (
                    <div key={k} className="flex flex-col gap-0.5 rounded-md border p-2.5">
                      <span className="text-muted-foreground">{k}</span>
                      <span className="break-all font-medium">{v}</span>
                    </div>
                  ))}
                </div>

                <Separator />

                <div className="flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium">
                      <KeyRound className="size-3.5 text-muted-foreground" />
                      <span>名下归属卡密（{licenses.length}）</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => onIssueForUser(current)}
                      >
                        <Plus data-icon="inline-start" />
                        给用户发卡
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          onClose()
                          void traa.navigate('licenses', { owner: current.username })
                        }}
                      >
                        <ExternalLink data-icon="inline-start" />
                        卡密页查看
                      </Button>
                    </div>
                  </div>

                  {error && (
                    <ErrorAlert message={error} onRetry={() => void loadDetail(current.id)} />
                  )}

                  {loading && licenses.length === 0 && (
                    <div className="flex flex-col gap-2">
                      <Skeleton className="h-20 w-full rounded-md" />
                      <Skeleton className="h-20 w-full rounded-md" />
                    </div>
                  )}

                  {!loading && !error && licenses.length === 0 && (
                    <div className="rounded-md border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
                      该账号名下暂无归属卡密
                    </div>
                  )}

                  {licenses.length > 0 && (
                    <div className="flex flex-col gap-2">
                      {licenses.map((lic) => {
                        const st = LICENSE_STATUS_META[lic.status] || {
                          label: lic.status,
                          variant: 'outline' as const
                        }
                        return (
                          <div
                            key={lic.id}
                            className="flex flex-col gap-2 rounded-md border p-3 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate font-mono font-medium">
                                  {maskSecret(lic.key)}
                                </span>
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  aria-label="复制卡密"
                                  onClick={async () => {
                                    if (await traa.copy(lic.key)) {
                                      void traa.toast('已复制卡密', 'success')
                                    }
                                  }}
                                >
                                  <Copy />
                                </Button>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <Badge variant={st.variant}>{st.label}</Badge>
                                {lic.card_type_name && (
                                  <Badge variant="secondary" className="text-[11px]">
                                    {lic.card_type_name}
                                  </Badge>
                                )}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
                              <span>到期：{formatLicenseExpiry(lic)}</span>
                              <span>
                                设备：
                                {lic.max_devices === 0
                                  ? '不限'
                                  : `${lic.bound ?? 0}/${formatDeviceLimit(lic.max_devices)}`}
                              </span>
                              <span>在线：{lic.sessions ?? 0}</span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => {
                                  onClose()
                                  void traa.navigate('licenses', { search: lic.id })
                                }}
                              >
                                查看卡密
                              </Button>
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={actionBusy}
                                onClick={() =>
                                  setConfirmSpec({
                                    action: 'unbind',
                                    title: '解绑卡密设备',
                                    description: `解除卡密 ${maskSecret(lic.key)} 的全部绑定设备并断开其在线会话？`,
                                    licenseId: lic.id
                                  })
                                }
                              >
                                <Unlink data-icon="inline-start" />
                                解绑
                              </Button>
                              {lic.status === 'frozen' ? (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  disabled={actionBusy}
                                  onClick={() => void runLicenseAction('thaw', lic.id, '已解冻卡密')}
                                >
                                  <Sun data-icon="inline-start" />
                                  解冻
                                </Button>
                              ) : (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  disabled={actionBusy}
                                  onClick={() =>
                                    setConfirmSpec({
                                      action: 'freeze',
                                      title: '冻结卡密',
                                      description: `冻结卡密 ${maskSecret(lic.key)}？冻结期间不可登录。`,
                                      licenseId: lic.id
                                    })
                                  }
                                >
                                  <Snowflake data-icon="inline-start" />
                                  冻结
                                </Button>
                              )}
                            </div>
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
                    编辑账号
                  </Button>
                  <Button
                    size="xs"
                    variant={current.status === 'banned' ? 'outline' : 'destructive'}
                    onClick={() => {
                      onClose()
                      onToggleBan(current)
                    }}
                  >
                    {current.status === 'banned' ? '解封账号' : '封禁账号'}
                  </Button>
                  <Button
                    size="xs"
                    variant="destructive"
                    onClick={() => {
                      onClose()
                      onDelete(current)
                    }}
                  >
                    删除账号
                  </Button>
                </div>
              </div>
            </ScrollArea>
          )}
        </SheetContent>
      </Sheet>

      <ConfirmActionDialog
        open={Boolean(confirmSpec)}
        title={confirmSpec?.title || '确认操作'}
        description={confirmSpec?.description || ''}
        confirmLabel="确认"
        danger={confirmSpec?.action === 'unbind'}
        busy={actionBusy}
        onClose={() => setConfirmSpec(null)}
        onConfirm={() => {
          if (!confirmSpec) return
          const msg = confirmSpec.action === 'unbind' ? '已解绑卡密设备' : '已冻结卡密'
          void runLicenseAction(confirmSpec.action, confirmSpec.licenseId, msg)
        }}
      />
    </>
  )
}
