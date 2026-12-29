// @title 操作记录
// @icon file-text
// @order 220
// @perm licenses_or_sessions

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, FileText, Search } from 'lucide-react'
import {
  Alert,
  AlertDescription,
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

interface AuditRecord {
  serial?: number
  time: number
  action: string
  key?: string
  license?: string
  device?: string
  session_id?: string
  ip?: string
}

export default function AuditPage() {
  const traa = useTraa()
  const licenseFilter = traa.filters.license || ''
  const query = traa.filters.q || ''

  const [items, setItems] = useState<AuditRecord[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)

  const load = useCallback(
    async (after?: string | null, append = false) => {
      const seq = ++seqRef.current
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const input: Record<string, unknown> = { mode: 'audit' }
        if (licenseFilter.trim()) input.license = licenseFilter.trim()
        if (after) input.after = after
        const res = await traa.invoke<{ items?: AuditRecord[]; after?: string }>('activity', input)
        if (seq !== seqRef.current) return
        const rows = Array.isArray(res.items) ? res.items : []
        setItems((prev) => (append ? [...prev, ...rows] : rows))
        setCursor(res.after || null)
      } catch (err) {
        if (seq !== seqRef.current) return
        setError(err instanceof Error ? err.message : '加载操作记录失败')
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
      (r) =>
        r.action.toLowerCase().includes(q) ||
        (r.device || '').toLowerCase().includes(q) ||
        (r.ip || '').toLowerCase().includes(q) ||
        (r.key || '').toLowerCase().includes(q)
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
            placeholder="操作、设备或 IP"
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
              <FileText />
            </EmptyMedia>
            <EmptyTitle>暂无操作记录</EmptyTitle>
            <EmptyDescription>终端授权与管理操作审计将在此留存</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : filtered.length === 0 ? (
        <Empty className="py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Search />
            </EmptyMedia>
            <EmptyTitle>无匹配记录</EmptyTitle>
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
                  <TableHead>时间</TableHead>
                  <TableHead>操作</TableHead>
                  <TableHead>关联卡密</TableHead>
                  <TableHead>设备</TableHead>
                  <TableHead>来源 IP</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((row, idx) => (
                  <TableRow key={row.serial ?? idx}>
                    <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
                      {formatUnixTime(row.time, true)}
                    </TableCell>
                    <TableCell className="text-sm font-medium">{row.action}</TableCell>
                    <TableCell className="font-mono">
                      {row.license ? (
                        <Button
                          variant="link"
                          size="xs"
                          className="h-auto p-0 font-mono text-foreground"
                          onClick={() => void traa.navigate('licenses', { search: row.license! })}
                        >
                          {maskSecret(row.key)}
                        </Button>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {row.device || '—'}
                    </TableCell>
                    <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                      {row.ip || '—'}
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
    </div>
  )
}
