import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getErrorMessage, type CardTypeRecord } from './format'

export interface CursorPage<T> {
  items: T[]
  after: string | null
}

export function useCursorList<T>(
  fetchPage: (after: string | null, append: boolean) => Promise<CursorPage<T>>,
  options?: {
    enabled?: boolean
    debounceMs?: number
    errorFallback?: string
    onReset?: () => void
  }
) {
  const enabled = options?.enabled ?? true
  const debounceMs = options?.debounceMs ?? 150
  const errorFallback = options?.errorFallback ?? '加载失败'
  const onResetRef = useRef(options?.onReset)
  onResetRef.current = options?.onReset

  const [items, setItems] = useState<T[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)

  const reload = useCallback(
    async (after?: string | null, append = false) => {
      const seq = ++seqRef.current
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const res = await fetchPage(after ?? null, append)
        if (seq !== seqRef.current) return
        setItems((prev) => (append ? [...prev, ...res.items] : res.items))
        setCursor(res.after)
        if (!append) onResetRef.current?.()
      } catch (err) {
        if (seq !== seqRef.current) return
        setError(getErrorMessage(err, errorFallback))
      } finally {
        if (seq === seqRef.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [fetchPage, errorFallback]
  )

  useEffect(() => {
    if (!enabled) return
    const timer = window.setTimeout(() => void reload(null, false), debounceMs)
    return () => window.clearTimeout(timer)
  }, [enabled, debounceMs, reload])

  return {
    items,
    setItems,
    cursor,
    loading,
    loadingMore,
    error,
    reload
  }
}

export function useEnabledCardTypes(
  cardTypes: CardTypeRecord[],
  active: boolean,
  preferredId?: string
) {
  const enabledTypes = useMemo(
    () => cardTypes.filter((ct) => ct.enabled !== false),
    [cardTypes]
  )
  const [selectedId, setSelectedId] = useState('')

  useEffect(() => {
    if (!active) return
    const preferred =
      preferredId && enabledTypes.some((ct) => ct.id === preferredId)
        ? preferredId
        : enabledTypes[0]?.id || ''
    setSelectedId(preferred)
    // 仅在弹窗打开或指定初始卡种变化时重置选项，避免卡种刷新抹掉用户正在填写的表单。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, preferredId])

  useEffect(() => {
    if (!active) return
    setSelectedId((prev) => {
      if (prev && enabledTypes.some((ct) => ct.id === prev)) return prev
      return enabledTypes[0]?.id || ''
    })
  }, [active, enabledTypes])

  const selectedType = useMemo(
    () => enabledTypes.find((ct) => ct.id === selectedId) || null,
    [enabledTypes, selectedId]
  )

  return {
    enabledTypes,
    selectedId,
    setSelectedId,
    selectedType
  }
}
