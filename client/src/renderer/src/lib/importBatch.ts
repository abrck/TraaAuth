const MAX_TOTAL_BYTES = 2 * 1024 * 1024 // 2 MiB
const MAX_BATCH_BYTES = 24 * 1024 // 24 KiB
const MAX_BATCH_ITEMS = 1000

const encoder = new TextEncoder()

function byteLength(text: string): number {
  return encoder.encode(text).length
}

function splitLinesPreserve(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0)
}

function isStructuredHeader(line: string): boolean {
  const lower = line.toLowerCase()
  const hasDelim = lower.includes(',') || lower.includes('\t')
  if (!hasDelim) return false
  const cols = lower.split(/[,\t]/).map((c) => c.trim().replace(/^"|"$/g, ''))
  return cols.some((c) => ['key', 'id', 'note', 'hours', 'days', 'max_devices'].includes(c))
}

/**
 * 将卡密导入内容（TXT / CSV / TSV / JSON）自动拆分为满足服务端上限（每批 <=1000 条且 <=24 KiB）的批次。
 */
export function splitImportContent(rawText: string): string[] {
  const trimmed = rawText.trim()
  if (!trimmed) {
    throw new Error('请粘贴或选择要导入的卡密内容')
  }
  if (byteLength(trimmed) > MAX_TOTAL_BYTES) {
    throw new Error('导入内容超过 2 MiB 上限')
  }
  if (byteLength(trimmed) <= MAX_BATCH_BYTES) {
    // 若为 JSON 数组/对象且条目超过 1000 仍需拆分
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const jsonBatches = trySplitJson(trimmed)
      if (jsonBatches) return jsonBatches
    } else {
      const lines = splitLinesPreserve(trimmed)
      if (lines.length <= MAX_BATCH_ITEMS) {
        return [trimmed]
      }
    }
  }

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const jsonBatches = trySplitJson(trimmed)
    if (jsonBatches) return jsonBatches
  }

  const lines = splitLinesPreserve(trimmed)
  if (lines.length === 0) {
    throw new Error('导入内容为空')
  }

  const hasHeader = lines.length > 1 && isStructuredHeader(lines[0])
  const header = hasHeader ? lines[0] : null
  const bodyLines = hasHeader ? lines.slice(1) : lines
  const headerBytes = header ? byteLength(header) + 1 : 0

  const batches: string[] = []
  let current: string[] = []
  let currentBytes = headerBytes

  for (const line of bodyLines) {
    const lineBytes = byteLength(line) + 1
    if (headerBytes + lineBytes > MAX_BATCH_BYTES) {
      throw new Error('存在单条记录超过 24 KiB 上限，无法分批提交')
    }
    if (
      current.length >= MAX_BATCH_ITEMS ||
      (current.length > 0 && currentBytes + lineBytes > MAX_BATCH_BYTES)
    ) {
      batches.push(header ? [header, ...current].join('\n') : current.join('\n'))
      current = []
      currentBytes = headerBytes
    }
    current.push(line)
    currentBytes += lineBytes
  }
  if (current.length > 0) {
    batches.push(header ? [header, ...current].join('\n') : current.join('\n'))
  }
  return batches
}

function trySplitJson(trimmed: string): string[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }

  let wrapper: Record<string, unknown> | null = null
  let items: unknown[] | null = null

  if (Array.isArray(parsed)) {
    items = parsed
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as Record<string, unknown>).items)
  ) {
    const { items: rawItems, ...rest } = parsed as Record<string, unknown>
    wrapper = rest
    items = rawItems as unknown[]
  } else {
    return null
  }

  if (items.length === 0) {
    return [trimmed]
  }

  const encodeBatch = (chunk: unknown[]): string =>
    wrapper ? JSON.stringify({ ...wrapper, items: chunk }) : JSON.stringify(chunk)

  const batches: string[] = []
  let current: unknown[] = []

  for (const item of items) {
    const next = [...current, item]
    const encoded = encodeBatch(next)
    if (next.length > MAX_BATCH_ITEMS || byteLength(encoded) > MAX_BATCH_BYTES) {
      if (current.length === 0) {
        throw new Error('JSON 中存在单条记录超过 24 KiB 上限')
      }
      batches.push(encodeBatch(current))
      current = [item]
      if (byteLength(encodeBatch(current)) > MAX_BATCH_BYTES) {
        throw new Error('JSON 中存在单条记录超过 24 KiB 上限')
      }
    } else {
      current = next
    }
  }
  if (current.length > 0) {
    batches.push(encodeBatch(current))
  }
  return batches
}
