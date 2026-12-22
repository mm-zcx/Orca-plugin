/**
 * packages/flowdeck/src/panel/rpc/chunk.ts
 *
 * Browser-safe bidirectional UTF-8 & JSON-wire-safe RPC chunking client
 * matching `plugins/flowdeck/src/rpc-chunk.ts`:
 *   - Request payloads > 48 KiB: `flowdeck.chunk.begin` -> `flowdeck.chunk.append` -> `{ __flowdeckChunkedInput }`
 *   - Response envelopes `{ __flowdeckChunked: true, id, chunks, bytes }`: `flowdeck.chunk.read` loop -> `JSON.parse`
 *
 * Strictly zero `node:*` imports (uses standard Web TextEncoder).
 */

export const CHUNK_THRESHOLD_BYTES = 48 * 1024
export const CHUNK_SLICE_BYTES = 44 * 1024
export const CHUNK_SLICE_WIRE_BYTES = 48 * 1024
export const CHUNK_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024
export const CHUNK_REQUEST_TIMEOUT_MS = 15_000

const HIGH_SURROGATE_MIN = 0xd800
const HIGH_SURROGATE_MAX = 0xdbff

const encoder = new TextEncoder()

export interface ChunkedEnvelope {
  readonly __flowdeckChunked: true
  readonly id: string
  readonly chunks: number
  readonly bytes: number
}

export interface ChunkedInputMarker {
  readonly __flowdeckChunkedInput: string
}

export interface ChunkTransportOptions {
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

export interface ChunkTransportBridge {
  request(route: string, input: unknown, options?: ChunkTransportOptions): Promise<unknown>
}

export class FlowDeckChunkClientError extends Error {
  readonly code: 'invalid_params' | 'too_large' | 'incomplete'

  constructor(code: 'invalid_params' | 'too_large' | 'incomplete', message: string) {
    super(message)
    this.name = 'FlowDeckChunkClientError'
    this.code = code
  }
}

export function utf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength
}

function isHighSurrogate(code: number): boolean {
  return code >= HIGH_SURROGATE_MIN && code <= HIGH_SURROGATE_MAX
}

function findSliceEnd(text: string, start: number, maxBytes: number): number {
  const limit = Math.min(text.length, start + maxBytes)
  if (utf8ByteLength(text.slice(start, limit)) <= maxBytes) {
    let end = limit
    if (end > start && end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) {
      end -= 1
    }
    return end
  }
  let lo = start
  let hi = limit
  while (hi - lo > 1) {
    const mid = Math.ceil((lo + hi) / 2)
    if (utf8ByteLength(text.slice(start, mid)) <= maxBytes) lo = mid
    else hi = mid
  }
  const last = text.charCodeAt(lo - 1)
  if (lo === start || (lo - 1 === start && isHighSurrogate(last))) {
    return start + (isHighSurrogate(text.charCodeAt(start)) && start + 1 < text.length ? 2 : 1)
  }
  if (isHighSurrogate(last)) lo -= 1
  return lo
}

function wireByteLength(text: string): number {
  return utf8ByteLength(JSON.stringify(text))
}

function longestWirePrefix(text: string, start: number, end: number, limit: number): number {
  let lo = start
  let hi = end
  while (hi - lo > 1) {
    const mid = Math.ceil((lo + hi) / 2)
    if (wireByteLength(text.slice(start, mid)) <= limit) lo = mid
    else hi = mid
  }
  if (lo === start) {
    return Math.min(start + (isHighSurrogate(text.charCodeAt(start)) ? 2 : 1), end)
  }
  if (lo < end && isHighSurrogate(text.charCodeAt(lo - 1))) {
    lo = lo - 1 > start ? lo - 1 : Math.min(start + 2, end)
  }
  return lo
}

export function splitWireSafe(
  text: string,
  maxBytes: number = CHUNK_SLICE_BYTES,
  wireLimit: number = CHUNK_SLICE_WIRE_BYTES,
): string[] {
  const rawLimit = Math.max(4, Math.floor(maxBytes))
  const wireBudget = Math.max(rawLimit, Math.floor(wireLimit))
  const parts: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.max(findSliceEnd(text, start, rawLimit), start + 1)
    if (wireByteLength(text.slice(start, end)) > wireBudget) {
      end = longestWirePrefix(text, start, end, wireBudget)
    }
    parts.push(text.slice(start, end))
    start = end
  }
  return parts
}

export function isChunkedOutputEnvelope(value: unknown): value is ChunkedEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return rec.__flowdeckChunked === true
    && typeof rec.id === 'string'
    && rec.id.length > 0
    && typeof rec.chunks === 'number'
    && Number.isInteger(rec.chunks)
    && rec.chunks > 0
}

export async function encodeInputIfLarge(
  bridge: ChunkTransportBridge,
  payload: unknown,
  options: ChunkTransportOptions = {},
): Promise<unknown> {
  if (payload === undefined) return undefined
  const json = JSON.stringify(payload)
  if (json === undefined) return payload
  const bytes = utf8ByteLength(json)
  if (bytes <= CHUNK_THRESHOLD_BYTES) return JSON.parse(json)
  if (bytes > CHUNK_MAX_PAYLOAD_BYTES) {
    throw new FlowDeckChunkClientError('too_large', `请求载荷过大（${bytes} B > ${CHUNK_MAX_PAYLOAD_BYTES} B）`)
  }

  const chunkOpts: ChunkTransportOptions = {
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? CHUNK_REQUEST_TIMEOUT_MS,
  }
  const begin = (await bridge.request('flowdeck.chunk.begin', { bytes }, chunkOpts)) as { id?: unknown } | null
  const id = begin && typeof begin.id === 'string' ? begin.id : ''
  if (!id) {
    throw new FlowDeckChunkClientError('invalid_params', '分片上传握手失败：未返回 chunk id')
  }

  const parts = splitWireSafe(json)
  for (let index = 0; index < parts.length; index += 1) {
    await bridge.request('flowdeck.chunk.append', { id, index, text: parts[index]! }, chunkOpts)
  }
  const marker: ChunkedInputMarker = { __flowdeckChunkedInput: id }
  return marker
}

export async function decodeOutputIfChunked<T = unknown>(
  bridge: ChunkTransportBridge,
  raw: unknown,
  options: ChunkTransportOptions = {},
): Promise<T> {
  if (!isChunkedOutputEnvelope(raw)) return raw as T
  const chunkOpts: ChunkTransportOptions = {
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? CHUNK_REQUEST_TIMEOUT_MS,
  }
  const parts: string[] = []
  for (let index = 0; index < raw.chunks; index += 1) {
    const chunk = (await bridge.request('flowdeck.chunk.read', { id: raw.id, index }, chunkOpts)) as {
      index?: unknown
      text?: unknown
    } | null
    if (!chunk || typeof chunk.text !== 'string') {
      throw new FlowDeckChunkClientError('incomplete', `分片读取失败：chunk ${index}/${raw.chunks} 缺失`)
    }
    parts.push(chunk.text)
  }
  return JSON.parse(parts.join('')) as T
}
