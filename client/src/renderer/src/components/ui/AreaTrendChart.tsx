import React, { useMemo, useState } from 'react'
import type { DashboardDailyItem } from '@shared/types'

export function AreaTrendChart({ items }: { items: DashboardDailyItem[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const width = 760
  const height = 220
  const pad = { top: 18, right: 16, bottom: 28, left: 38 }
  const innerW = width - pad.left - pad.right
  const innerH = height - pad.top - pad.bottom

  const maxVal = useMemo(() => {
    let m = 1
    for (const item of items) {
      if (item.created > m) m = item.created
      if (item.activated > m) m = item.activated
    }
    return Math.ceil(m * 1.15)
  }, [items])

  const points = useMemo(() => {
    if (items.length === 0) return []
    const stepX = items.length > 1 ? innerW / (items.length - 1) : innerW / 2
    return items.map((item, idx) => {
      const x = pad.left + (items.length > 1 ? idx * stepX : innerW / 2)
      const yCreated = pad.top + innerH - (item.created / maxVal) * innerH
      const yActivated = pad.top + innerH - (item.activated / maxVal) * innerH
      return { x, yCreated, yActivated, item }
    })
  }, [items, innerW, innerH, maxVal])

  if (items.length === 0) {
    return (
      <div className="flex h-52 items-center justify-center text-xs text-muted">
        暂无统计趋势数据
      </div>
    )
  }

  const linePath = (key: 'yCreated' | 'yActivated') =>
    points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p[key].toFixed(1)}`).join(' ')

  const areaPath = (key: 'yCreated' | 'yActivated') => {
    const line = linePath(key)
    const first = points[0]
    const last = points[points.length - 1]
    const baseY = (pad.top + innerH).toFixed(1)
    return `${line} L ${last.x.toFixed(1)} ${baseY} L ${first.x.toFixed(1)} ${baseY} Z`
  }

  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
    y: pad.top + innerH - ratio * innerH,
    value: Math.round(ratio * maxVal)
  }))

  const labelInterval = Math.max(1, Math.ceil(items.length / 7))
  const hovered = hoverIdx !== null ? points[hoverIdx] : null

  return (
    <div className="relative select-none">
      <div className="mb-2 flex items-center justify-end gap-4 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-brand" />
          新增卡密
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-success" />
          首次激活
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-56 w-full overflow-visible"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="traaGradCreated" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--traa-brand)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--traa-brand)" stopOpacity="0.01" />
          </linearGradient>
          <linearGradient id="traaGradActivated" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--traa-success)" stopOpacity="0.26" />
            <stop offset="100%" stopColor="var(--traa-success)" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {gridTicks.map((tick, i) => (
          <g key={i}>
            <line
              x1={pad.left}
              y1={tick.y}
              x2={width - pad.right}
              y2={tick.y}
              stroke="var(--traa-border)"
              strokeDasharray={i === 0 ? undefined : '3 3'}
            />
            <text
              x={pad.left - 8}
              y={tick.y + 3.5}
              textAnchor="end"
              fill="var(--traa-muted)"
              fontSize="10"
            >
              {tick.value}
            </text>
          </g>
        ))}

        <path d={areaPath('yCreated')} fill="url(#traaGradCreated)" />
        <path d={areaPath('yActivated')} fill="url(#traaGradActivated)" />
        <path
          d={linePath('yCreated')}
          fill="none"
          stroke="var(--traa-brand)"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <path
          d={linePath('yActivated')}
          fill="none"
          stroke="var(--traa-success)"
          strokeWidth="2"
          strokeLinejoin="round"
        />

        {points.map((p, idx) =>
          idx % labelInterval === 0 || idx === points.length - 1 ? (
            <text
              key={p.item.day}
              x={p.x}
              y={height - 6}
              textAnchor="middle"
              fill="var(--traa-muted)"
              fontSize="10"
            >
              {p.item.day.slice(5)}
            </text>
          ) : null
        )}

        {hovered && (
          <g>
            <line
              x1={hovered.x}
              y1={pad.top}
              x2={hovered.x}
              y2={pad.top + innerH}
              stroke="var(--traa-border-strong)"
              strokeDasharray="3 3"
            />
            <circle cx={hovered.x} cy={hovered.yCreated} r="4" fill="var(--traa-brand)" />
            <circle cx={hovered.x} cy={hovered.yActivated} r="4" fill="var(--traa-success)" />
          </g>
        )}

        {points.map((p, idx) => {
          const hitW = Math.max(8, innerW / Math.max(points.length, 1))
          return (
            <rect
              key={p.item.day}
              x={p.x - hitW / 2}
              y={pad.top}
              width={hitW}
              height={innerH}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(idx)}
            />
          )
        })}
      </svg>

      {hovered && (
        <div
          className="pointer-events-none absolute top-2 rounded-lg border border-border-strong bg-elevated/95 px-3 py-2 text-xs shadow-lg backdrop-blur-xs"
          style={{
            left: hovered.x > width * 0.65 ? undefined : `${(hovered.x / width) * 100}%`,
            right: hovered.x > width * 0.65 ? `${((width - hovered.x) / width) * 100}%` : undefined
          }}
        >
          <div className="font-mono font-medium text-fg">{hovered.item.day}</div>
          <div className="mt-1 flex items-center gap-3 text-fg-secondary">
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-brand" />
              新增 <strong className="text-fg">{hovered.item.created}</strong>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-success" />
              激活 <strong className="text-fg">{hovered.item.activated}</strong>
            </span>
          </div>
        </div>
      )}
    </div>
  )
}
