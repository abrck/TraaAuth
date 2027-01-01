import http from 'http'
import https from 'https'
import type { HttpRequestOptions, HttpResponsePayload } from '../shared/types'
import { DEFAULT_HTTP_TIMEOUT_MS } from '../shared/url'

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
const MIN_TIMEOUT_MS = 1000
const MAX_TIMEOUT_MS = 120000

const NETWORK_ERROR_MESSAGES: Record<string, string> = {
  ECONNREFUSED: '无法连接到服务器（连接被拒绝）',
  ENOTFOUND: '无法解析服务器域名，请检查管理地址',
  ETIMEDOUT: '连接服务器超时'
}

const TLS_ERROR_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID'
])

function formatNetworkError(err: NodeJS.ErrnoException): string {
  if (err.code && NETWORK_ERROR_MESSAGES[err.code]) {
    return NETWORK_ERROR_MESSAGES[err.code]
  }
  if (err.code && TLS_ERROR_CODES.has(err.code)) {
    return `TLS 证书校验失败：${err.message}`
  }
  return err.message
}

function networkFailure(message: string): HttpResponsePayload {
  return { ok: false, status: 0, body: '', networkError: message }
}

export function performHttpRequest(options: HttpRequestOptions): Promise<HttpResponsePayload> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (payload: HttpResponsePayload): void => {
      if (settled) return
      settled = true
      resolve(payload)
    }

    let parsedUrl: URL
    try {
      parsedUrl = new URL(options.url)
    } catch {
      finish(networkFailure('管理地址格式无效'))
      return
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      finish(networkFailure('仅支持 http:// 或 https:// 地址'))
      return
    }

    const client = parsedUrl.protocol === 'https:' ? https : http
    const timeoutMs = Math.max(
      MIN_TIMEOUT_MS,
      Math.min(options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS, MAX_TIMEOUT_MS)
    )
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(options.headers || {})
    }
    if (options.body !== undefined) {
      headers['Content-Length'] = Buffer.byteLength(options.body, 'utf8').toString()
    }

    const req = client.request(
      parsedUrl,
      { method: options.method, headers, timeout: timeoutMs },
      (res) => {
        const chunks: Buffer[] = []
        let totalBytes = 0

        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length
          if (totalBytes > MAX_RESPONSE_BYTES) {
            res.destroy()
            finish(networkFailure('响应超过 16 MiB 上限'))
            return
          }
          chunks.push(chunk)
        })

        res.on('end', () => {
          const status = res.statusCode ?? 0
          finish({
            ok: status >= 200 && status < 300,
            status,
            body: Buffer.concat(chunks).toString('utf8')
          })
        })

        res.on('error', (err) => {
          finish(networkFailure(`读取响应失败：${err.message}`))
        })
      }
    )

    req.on('timeout', () => {
      req.destroy()
      finish(networkFailure('请求超时，请检查服务器连接状态'))
    })

    req.on('error', (err: NodeJS.ErrnoException) => {
      finish(networkFailure(formatNetworkError(err)))
    })

    if (options.body !== undefined) {
      req.write(options.body, 'utf8')
    }
    req.end()
  })
}
