import { useCallback, useEffect, useMemo, useRef } from 'react'

/**
 * 请求序号竞态守卫：
 * 每次发起新请求递增序号；仅当响应返回时仍是最新序号且组件仍挂载时才允许提交状态。
 */
export function useLatestRequest() {
  const seqRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      seqRef.current += 1
    }
  }, [])

  const nextToken = useCallback(() => {
    seqRef.current += 1
    return seqRef.current
  }, [])

  const isLatest = useCallback((token: number) => mountedRef.current && seqRef.current === token, [])

  return useMemo(() => ({ nextToken, isLatest }), [nextToken, isLatest])
}
