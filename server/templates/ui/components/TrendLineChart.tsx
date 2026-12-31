import React, { useEffect, useId, useMemo, useRef, useState } from 'react'

export interface TrendSeriesPoint {
  day: string
  [key: string]: string | number
}

export interface TrendSeriesConfig {
  key: string
  label: string
  color: string
}

function niceScale(maxVal: number): { max: number; ticks: number[] } {
  if (maxVal <= 0) return { max: 4, ticks: [0, 1, 2, 3, 4] }
  const rawStep = maxVal / 4
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)))
  const norm = rawStep / mag
  const step =
    norm <= 1 ? mag : norm <= 2 ? 2 * mag : norm <= 2.5 ? 2.5 * mag : norm <= 5 ? 5 * mag : 10 * mag
  const intStep = Math.max(1, Math.ceil(step))
  return {
    max: intStep * 4,
    ticks: [0, intStep, intStep * 2, intStep * 3, intStep * 4]
  }
}

function formatAxisTick(val: number): string {
  if (val >= 1000) return `${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}k`
  return String(val)
}

/** Fritsch-Carlson 单调三次样条，曲线平滑且不在 0 值处下凹过冲。 */
function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  const n = points.length
  if (n === 0) return ''
  if (n === 1) return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`
  if (n === 2) {
    return `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)} L ${points[1].x.toFixed(2)} ${points[1].y.toFixed(2)}`
  }

  const dx: number[] = []
  const slopes: number[] = []
  for (let i = 0; i < n - 1; i++) {
    const dxi = points[i + 1].x - points[i].x
    dx.push(dxi)
    slopes.push(dxi === 0 ? 0 : (points[i + 1].y - points[i].y) / dxi)
  }

  const m: number[] = new Array(n).fill(0)
  m[0] = slopes[0]
  m[n - 1] = slopes[n - 2]
  for (let i = 1; i < n - 1; i++) {
    m[i] = slopes[i - 1] * slopes[i] <= 0 ? 0 : (slopes[i - 1] + slopes[i]) / 2
  }
  for (let i = 0; i < n - 1; i++) {
    if (slopes[i] === 0) {
      m[i] = 0
      m[i + 1] = 0
    } else {
      const a = m[i] / slopes[i]
      const b = m[i + 1] / slopes[i]
      const h = Math.hypot(a, b)
      if (h > 3) {
        const t = 3 / h
        m[i] = t * a * slopes[i]
        m[i + 1] = t * b * slopes[i]
      }
    }
  }

  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`
  for (let i = 0; i < n - 1; i++) {
    const seg = dx[i] / 3
    d += ` C ${(points[i].x + seg).toFixed(2)} ${(points[i].y + m[i] * seg).toFixed(2)}, ${(points[i + 1].x - seg).toFixed(2)} ${(points[i + 1].y - m[i + 1] * seg).toFixed(2)}, ${points[i + 1].x.toFixed(2)} ${points[i + 1].y.toFixed(2)}`
  }
  return d
}

export function TrendLineChart({
  data,
  series,
  height = 248
}: {
  data: TrendSeriesPoint[]
  series: TrendSeriesConfig[]
  height?: number
}) {
  const uid = useId().replace(/:/g, '')
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(640)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  useEffect(() => {
    setHoverIdx(null)
  }, [data])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const update = () => {
      if (el.clientWidth > 0) setWidth(el.clientWidth)
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const padLeft = 36
  const padRight = 12
  const padTop = 12
  const padBottom = 26
  const innerW = Math.max(120, width - padLeft - padRight)
  const innerH = Math.max(80, height - padTop - padBottom)
  const baselineY = padTop + innerH

  const { yScale, plotted, hasData } = useMemo(() => {
    let peak = 0
    for (const row of data) {
      for (const s of series) {
        const v = Number(row[s.key] ?? 0)
        if (v > peak) peak = v
      }
    }
    const scale = niceScale(peak)
    const count = data.length
    const xAt = (i: number) =>
      count <= 1 ? padLeft + innerW / 2 : padLeft + (i / (count - 1)) * innerW
    const yAt = (v: number) => padTop + innerH - (Math.max(0, v) / scale.max) * innerH

    const built = series.map((s) => {
      const pts = data.map((row, idx) => ({
        x: xAt(idx),
        y: yAt(Number(row[s.key] ?? 0))
      }))
      const linePath = buildSmoothPath(pts)
      const areaPath =
        pts.length >= 2
          ? `${linePath} L ${pts[pts.length - 1].x.toFixed(2)} ${baselineY.toFixed(2)} L ${pts[0].x.toFixed(2)} ${baselineY.toFixed(2)} Z`
          : ''
      return { config: s, pts, linePath, areaPath }
    })

    return { yScale: scale, plotted: built, hasData: peak > 0 }
  }, [data, series, innerW, innerH, padLeft, padTop, baselineY])

  const xTicks = useMemo(() => {
    const n = data.length
    if (n === 0) return []
    if (n === 1) return [{ idx: 0, x: padLeft + innerW / 2, label: data[0].day.slice(5) }]
    const maxLabels = Math.max(3, Math.min(7, Math.floor(innerW / 84)))
    const step = Math.max(1, Math.ceil((n - 1) / (maxLabels - 1)))
    const indices: number[] = []
    for (let i = 0; i < n; i += step) indices.push(i)
    if (indices[indices.length - 1] !== n - 1) {
      if (n - 1 - indices[indices.length - 1] < step * 0.45 && indices.length > 1) {
        indices[indices.length - 1] = n - 1
      } else {
        indices.push(n - 1)
      }
    }
    return indices.map((idx) => ({
      idx,
      x: padLeft + (idx / (n - 1)) * innerW,
      label: data[idx].day.length >= 10 ? data[idx].day.slice(5) : data[idx].day
    }))
  }, [data, innerW, padLeft])

  if (!data.length || !series.length) return null

  if (!hasData) {
    return (
      <div
        ref={wrapRef}
        className="flex w-full items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground"
        style={{ height }}
      >
        所选周期内暂无记录
      </div>
    )
  }

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const relX = e.clientX - rect.left - padLeft
    if (data.length <= 1) {
      setHoverIdx(0)
      return
    }
    const clamped = Math.max(0, Math.min(innerW, relX))
    setHoverIdx(Math.round((clamped / innerW) * (data.length - 1)))
  }

  const activeRow = hoverIdx !== null ? data[hoverIdx] : null
  const activeX =
    hoverIdx !== null
      ? data.length <= 1
        ? padLeft + innerW / 2
        : padLeft + (hoverIdx / (data.length - 1)) * innerW
      : 0
  const tooltipOnRight = activeX < width * 0.65

  return (
    <div ref={wrapRef} className="relative w-full select-none" style={{ height }}>
      <svg
        width={width}
        height={height}
        className="block overflow-visible"
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setHoverIdx(null)}
      >
        <defs>
          {plotted.map((item) => (
            <linearGradient
              key={item.config.key}
              id={`area-${uid}-${item.config.key}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" stopColor={item.config.color} stopOpacity="0.14" />
              <stop offset="100%" stopColor={item.config.color} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>

        {yScale.ticks.map((tick) => {
          const y = padTop + innerH - (tick / yScale.max) * innerH
          return (
            <g key={tick}>
              <line
                x1={padLeft}
                x2={padLeft + innerW}
                y1={y}
                y2={y}
                stroke="var(--border)"
                strokeDasharray={tick === 0 ? undefined : '3 3'}
                strokeOpacity={tick === 0 ? 0.85 : 0.55}
              />
              <text
                x={padLeft - 8}
                y={y + 3.5}
                textAnchor="end"
                fontSize={11}
                fill="var(--muted-foreground)"
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {formatAxisTick(tick)}
              </text>
            </g>
          )
        })}

        {plotted.map(
          (item) =>
            item.areaPath && (
              <path
                key={`fill-${item.config.key}`}
                d={item.areaPath}
                fill={`url(#area-${uid}-${item.config.key})`}
              />
            )
        )}

        {plotted.map((item) =>
          item.pts.length === 1 ? (
            <circle
              key={`single-${item.config.key}`}
              cx={item.pts[0].x}
              cy={item.pts[0].y}
              r={3.5}
              fill={item.config.color}
            />
          ) : (
            <path
              key={`line-${item.config.key}`}
              d={item.linePath}
              fill="none"
              stroke={item.config.color}
              strokeWidth={1.75}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )
        )}

        {hoverIdx !== null && (
          <g>
            <line
              x1={activeX}
              x2={activeX}
              y1={padTop}
              y2={baselineY}
              stroke="var(--muted-foreground)"
              strokeOpacity={0.35}
              strokeDasharray="3 3"
            />
            {plotted.map((item) => {
              const pt = item.pts[hoverIdx]
              if (!pt) return null
              return (
                <circle
                  key={`dot-${item.config.key}`}
                  cx={pt.x}
                  cy={pt.y}
                  r={3.5}
                  fill="var(--card)"
                  stroke={item.config.color}
                  strokeWidth={2}
                />
              )
            })}
          </g>
        )}

        {xTicks.map((tick) => (
          <text
            key={tick.idx}
            x={tick.x}
            y={height - 6}
            textAnchor={
              tick.idx === 0 && data.length > 1
                ? 'start'
                : tick.idx === data.length - 1 && data.length > 1
                  ? 'end'
                  : 'middle'
            }
            fontSize={11}
            fill="var(--muted-foreground)"
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            {tick.label}
          </text>
        ))}

        <rect
          x={padLeft}
          y={padTop}
          width={innerW}
          height={innerH}
          fill="transparent"
          className="cursor-crosshair"
        />
      </svg>

      {activeRow && hoverIdx !== null && (
        <div
          className="pointer-events-none absolute top-2 z-20 min-w-36 rounded-lg border bg-popover/95 px-3 py-2 text-xs text-popover-foreground shadow-sm backdrop-blur-xs"
          style={
            tooltipOnRight
              ? { left: Math.min(width - 156, activeX + 12) }
              : { right: Math.min(width - 156, width - activeX + 12) }
          }
        >
          <div className="mb-1.5 font-mono text-[11px] text-muted-foreground">{activeRow.day}</div>
          <div className="flex flex-col gap-1">
            {series.map((s) => (
              <div key={s.key} className="flex items-center justify-between gap-4">
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <span
                    className="size-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  {s.label}
                </span>
                <span className="font-mono font-medium tabular-nums">
                  {Number(activeRow[s.key] ?? 0).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
