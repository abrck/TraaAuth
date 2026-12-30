// @title 概览
// @icon layout-dashboard
// @order 10

import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Badge,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Progress,
  Skeleton,
  useTraa
} from '@traa/ui'
import { LICENSE_STATUS_META } from '../lib/format'
import { ErrorAlert } from '../components/FormFields'

interface DashboardData {
  total: number
  activated_count: number
  sessions: number
  status: {
    unused: number
    active: number
    expired: number
    frozen: number
    banned: number
    renewed: number
  }
}

export default function OverviewPage() {
  const traa = useTraa()
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)

  const load = useCallback(async () => {
    const seq = ++seqRef.current
    setLoading(true)
    setError(null)
    try {
      const res = await traa.invoke<DashboardData>('dashboard', {})
      if (seq !== seqRef.current) return
      setData(res)
    } catch (err) {
      if (seq !== seqRef.current) return
      setError(err instanceof Error ? err.message : '加载概览失败')
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const totalCards = data?.total || 0
  const statusKeys = ['unused', 'active', 'renewed', 'expired', 'frozen', 'banned'] as const

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      {error && <ErrorAlert message={error} onRetry={() => void load()} />}
      {!error && loading && !data && (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-24 w-full rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-44 w-full rounded-xl" />
        </div>
      )}
      {!error && data && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              { label: '总卡密', value: data.total },
              { label: '已激活', value: data.activated_count },
              { label: '使用中', value: data.status.active },
              { label: '在线会话', value: data.sessions }
            ].map((kpi) => (
              <Card key={kpi.label} size="sm">
                <CardHeader>
                  <CardDescription>{kpi.label}</CardDescription>
                  <CardTitle className="font-mono text-2xl font-semibold tracking-tight tabular-nums">
                    {kpi.value.toLocaleString()}
                  </CardTitle>
                </CardHeader>
              </Card>
            ))}
          </div>

          <Card size="sm">
            <CardHeader>
              <CardTitle>状态分布</CardTitle>
              <CardAction>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  总计 {totalCards.toLocaleString()}
                </span>
              </CardAction>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
                {statusKeys.map((key) => {
                  const meta = LICENSE_STATUS_META[key]
                  const count = data.status[key] ?? 0
                  const pct = totalCards > 0 ? Math.round((count / totalCards) * 100) : 0
                  return (
                    <div key={key} className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <Badge variant={meta.variant}>{meta.label}</Badge>
                        <span className="font-mono font-medium tabular-nums">{count}</span>
                      </div>
                      <Progress value={pct} className="h-1" />
                    </div>
                  )
                })}
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}
