// @title 绑定设备
// @icon cpu
// @order 40
// @perm sessions

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Cpu, Search, Unlink } from 'lucide-react'
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Skeleton,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useTraa
} from '@traa/ui'
import { formatUnixTime, maskSecret } from '../lib/format'

interface DeviceRecord {
  device: string
  online: boolean
  key?: string
  license: string
  ip?: string
  uses?: number
  touched?: number
  unbind_effect?: string
}

export default function DevicesPage() {
  const traa = useTraa()
  const licenseFilter = traa.filters.license || ''
  const query = traa.filters.q || ''

  const [items, setItems] = useState<DeviceRecord[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unbindTarget, setUnbindTarget] = useState<DeviceRecord | null>(null)
  const seqRef = useRef(0)

  const load = useCallback(
    async (after?: string | null, append = false) => {
      const seq = ++seqRef.current
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const input: Record<string, unknown> = {}
        if (licenseFilter.trim()) input.license = licenseFilter.trim()
        if (after) input.after = after
        const res = await traa.invoke<{ items?: DeviceRecord[]; after?: string }>('devices', input)
        if (seq !== seqRef.current) return
        const rows = Array.isArray(res.items) ? res.items : []
        setItems((prev) => (append ? [...prev, ...rows] : rows))
        setCursor(res.after || null)
      } catch (err) {
        if (seq !== seqRef.current) return
        setError(err instanceof Error ? err.message : '加载设备失败')
      } finally {
        if (seq === seqRef.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [licenseFilter]
  )

  useEffect(() => {
    const t = window.setTimeout(() => void load(null, false), 150)
    return () => window.clearTimeout(t)
  }, [load])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (d) =>
        d.device.toLowerCase().includes(q) ||
        (d.ip || '').toLowerCase().includes(q) ||
        (d.key || '').toLowerCase().includes(q)
    )
  }, [items, query])

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="w-56">
          <InputGroupAddon align="inline-start">
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            value={query}
            onChange={(e) => traa.setFilter('q', e.target.value)}
            placeholder="设备或 IP"
          />
        </InputGroup>
        <Input
          value={licenseFilter}
          onChange={(e) => traa.setFilter('license', e.target.value)}
          placeholder="卡密 ID"
          className="w-56 font-mono text-xs"
        />
      </div>

      {error ? (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>{error}</span>
            <Button variant="outline" size="xs" onClick={() => void load(null, false)}>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      ) : loading && items.length === 0 ? (
        <div className="flex flex-col gap-2 rounded-lg border p-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <Empty className="py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Cpu />
            </EmptyMedia>
            <EmptyTitle>暂无绑定设备</EmptyTitle>
            <EmptyDescription>卡密首次激活校验设备后将在此列出</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : filtered.length === 0 ? (
        <Empty className="py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Search />
            </EmptyMedia>
            <EmptyTitle>无匹配设备</EmptyTitle>
            <EmptyDescription>调整筛选条件后重试</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" size="xs" onClick={() => traa.setFilter('q', '')}>
              清空筛选
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="overflow-hidden rounded-lg border">
            <Table>
              <TableHeader className="bg-muted/30">
                <TableRow className="hover:bg-transparent">
                  <TableHead>设备</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>关联卡密</TableHead>
                  <TableHead>最近 IP</TableHead>
                  <TableHead>使用次数</TableHead>
                  <TableHead>最近使用</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((d) => (
                  <TableRow key={`${d.license}-${d.device}`}>
                    <TableCell className="font-mono text-xs">{d.device}</TableCell>
                    <TableCell>
                      <Badge variant={d.online ? 'default' : 'outline'}>
                        {d.online ? '在线' : '离线'}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono">
                      <Button
                        variant="link"
                        size="xs"
                        className="h-auto p-0 font-mono text-foreground"
                        onClick={() => void traa.navigate('licenses', { search: d.license })}
                      >
                        {maskSecret(d.key)}
                      </Button>
                    </TableCell>
                    <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                      {d.ip || '—'}
                    </TableCell>
                    <TableCell className="font-mono text-xs tabular-nums">{d.uses ?? 0}</TableCell>
                    <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
                      {formatUnixTime(d.touched)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="xs"
                        variant="ghost"
                        className="text-destructive hover:text-destructive"
                        onClick={() => setUnbindTarget(d)}
                      >
                        <Unlink data-icon="inline-start" />
                        解绑
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {cursor && (
            <div className="flex justify-center pt-1">
              <Button
                variant="outline"
                size="xs"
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

      <AlertDialog
        open={Boolean(unbindTarget)}
        onOpenChange={(o) => !o && setUnbindTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>解绑设备</AlertDialogTitle>
            <AlertDialogDescription>
              解绑 {unbindTarget?.device} 并结束其会话？
              {unbindTarget?.unbind_effect ? `（${unbindTarget.unbind_effect}）` : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={async () => {
                if (!unbindTarget) return
                try {
                  await traa.invoke('unbind', {
                    ids: [unbindTarget.license],
                    device: unbindTarget.device
                  })
                  void traa.toast('已解绑', 'success')
                  setUnbindTarget(null)
                  await load(null, false)
                } catch (err) {
                  void traa.toast(err instanceof Error ? err.message : '解绑失败', 'error')
                }
              }}
            >
              解绑
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
