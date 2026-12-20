/**
 * plugins/flowdeck/src/rpc-chunk.ts — Bidirectional UTF-8 & JSON-wire-safe RPC chunking
 * for `flowdeck.chunk.read`, `flowdeck.chunk.begin`, and `flowdeck.chunk.append`.
 *
 * Strictly zero `node:child_process` imports.
 */
import crypto from 'node:crypto'
import type {
  FlowDeckChunkAppendData,
  FlowDeckChunkAppendRequest,
  FlowDeckChunkBeginData,
  FlowDeckChunkBeginRequest,
  FlowDeckChunkedEnvelope,
  FlowDeckChunkedInputMarker,
  FlowDeckChunkReadData,
  FlowDeckChunkReadRequest,
  MaybeChunkedInput,
  MaybeChunkedOutput,
} from './orca-types.ts'

export const CHUNK_THRESHOLD_BYTES = 48 * 1024
export const CHUNK_SLICE_BYTES = 44 * 1024
export const CHUNK_SLICE_WIRE_BYTES = 48 * 1024
export const CHUNK_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024
const MIN_INPUT_CHUNK_BYTES = Math.floor(CHUNK_SLICE_BYTES / 2)
const HIGH_SURROGATE_MIN = 0xd800
const HIGH_SURROGATE_MAX = 0xdbff

export type FlowDeckChunkErrorCode = 'invalid_params' | 'too_large'

export class FlowDeckChunkError extends Error {
  code: FlowDeckChunkErrorCode
  retryable: false

  constructor(code: FlowDeckChunkErrorCode, message: string) {
    super(message)
    this.name = 'FlowDeckChunkError'
    this.code = code
    this.retryable = false
  }
}

export interface RpcChunkStoreOptions {
  maxEntries?: number
  ttlMs?: number
}

interface OutputEntry {
  kind: 'out'
  id: string
  parts: string[]
  bytes: number
  expiresAt: number
}

interface InputEntry {
  kind: 'in'
  id: string
  expectedBytes: number
  receivedBytes: number
  maxIndex: number
  parts: Map<number, string>
  expiresAt: number
}

type ChunkEntry = OutputEntry | InputEntry

export interface RpcChunkStore {
  packResponse: <T>(value: T) => MaybeChunkedOutput<T>
  readChunk: (req: FlowDeckChunkReadRequest) => FlowDeckChunkReadData
  beginInput: (req: FlowDeckChunkBeginRequest) => FlowDeckChunkBeginData
  appendInput: (req: FlowDeckChunkAppendRequest) => FlowDeckChunkAppendData
  takeInput: (id: string) => string
  entryCount: () => number
  dispose: () => void
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function isFlowDeckChunkedEnvelope(value: unknown): value is FlowDeckChunkedEnvelope {
  return asRecord(value).__flowdeckChunked === true
}

export function isFlowDeckChunkedInputMarker(value: unknown): value is FlowDeckChunkedInputMarker {
  return typeof asRecord(value).__flowdeckChunkedInput === 'string'
}

export function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

function requireId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw new FlowDeckChunkError('invalid_params', 'chunk id must be a non-empty string')
  }
  return value
}

function requireIndex(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new FlowDeckChunkError('invalid_params', 'chunk index must be a non-negative integer')
  }
  return value as number
}

function isHighSurrogate(code: number): boolean {
  return code >= HIGH_SURROGATE_MIN && code <= HIGH_SURROGATE_MAX
}

export function sliceUtf8Safe(text: string, start: number, end: number): string {
  let safeEnd = Math.min(Math.max(end, start), text.length)
  if (safeEnd > start && safeEnd < text.length && isHighSurrogate(text.charCodeAt(safeEnd - 1))) {
    safeEnd -= 1
  }
  return text.slice(start, safeEnd)
}

function findSliceEnd(text: string, start: number, maxBytes: number): number {
  const limit = Math.min(text.length, start + maxBytes)
  if (utf8ByteLength(text.slice(start, limit)) <= maxBytes) {
    return sliceUtf8Safe(text, start, limit).length + start
  }
  let lo = start
  let hi = limit
  while (hi - lo > 1) {
    const mid = Math.ceil((lo + hi) / 2)
    if (utf8ByteLength(text.slice(start, mid)) <= maxBytes) {
      lo = mid
    } else {
      hi = mid
    }
  }
  const last = text.charCodeAt(lo - 1)
  if (lo === start || (lo - 1 === start && isHighSurrogate(last))) {
    return start + (isHighSurrogate(text.charCodeAt(start)) && start + 1 < text.length ? 2 : 1)
  }
  if (isHighSurrogate(last)) {
    lo -= 1
  }
  return lo
}

export function splitUtf8Safe(text: string, maxBytes: number = CHUNK_SLICE_BYTES): string[] {
  const budget = maxBytes >= 1 ? maxBytes : 1
  const parts: string[] = []
  let start = 0
  while (start < text.length) {
    const end = Math.max(findSliceEnd(text, start, budget), start + 1)
    parts.push(text.slice(start, end))
    start = end
  }
  return parts
}

function codePointSize(code: number): number {
  if (code < 0x80) return 1
  if (code < 0x800) return 2
  return isHighSurrogate(code) ? 4 : 3
}

export function wireByteLength(text: string): number {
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
    return Math.min(start + (codePointSize(text.charCodeAt(start)) === 4 ? 2 : 1), end)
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

export function createRpcChunkStore(options: RpcChunkStoreOptions = {}): RpcChunkStore {
  const maxEntries = Number.isInteger(options.maxEntries) && (options.maxEntries as number) > 0
    ? (options.maxEntries as number)
    : 64
  const ttlMs = Number.isFinite(options.ttlMs) && (options.ttlMs as number) > 0
    ? (options.ttlMs as number)
    : 60_000
  const entries = new Map<string, ChunkEntry>()
  let disposed = false

  const sweep = (): void => {
    const now = Date.now()
    for (const [id, entry] of entries) {
      if (entry.expiresAt <= now) {
        entries.delete(id)
      }
    }
  }
  const timer = setInterval(sweep, Math.max(1, Math.min(ttlMs, 1000)))
  timer.unref?.()

  const lookup = (id: string): ChunkEntry | undefined => {
    const entry = entries.get(id)
    if (!entry) return undefined
    if (entry.expiresAt <= Date.now()) {
      entries.delete(id)
      return undefined
    }
    entries.delete(id)
    entries.set(id, entry)
    return entry
  }

  const insert = (entry: ChunkEntry): void => {
    if (disposed) {
      throw new FlowDeckChunkError('invalid_params', 'chunk store is disposed')
    }
    sweep()
    entries.set(entry.id, entry)
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }

  const newEntryId = (): string => crypto.randomUUID()

  return {
    packResponse<T>(value: T): MaybeChunkedOutput<T> {
      const json = JSON.stringify(value)
      if (json === undefined) return value
      const bytes = utf8ByteLength(json)
      if (bytes <= CHUNK_THRESHOLD_BYTES) return value
      if (bytes > CHUNK_MAX_PAYLOAD_BYTES) {
        throw new FlowDeckChunkError('too_large', `payload is ${bytes} bytes; the limit is ${CHUNK_MAX_PAYLOAD_BYTES}`)
      }
      const parts = splitWireSafe(json)
      const id = newEntryId()
      insert({ kind: 'out', id, parts, bytes, expiresAt: Date.now() + ttlMs })
      return { __flowdeckChunked: true, id, chunks: parts.length, bytes }
    },

    readChunk(req: FlowDeckChunkReadRequest): FlowDeckChunkReadData {
      const record = asRecord(req)
      const id = requireId(record.id)
      const index = requireIndex(record.index)
      const entry = lookup(id)
      if (!entry || entry.kind !== 'out') {
        throw new FlowDeckChunkError('invalid_params', `unknown or expired chunk id: ${id}`)
      }
      if (index >= entry.parts.length) {
        throw new FlowDeckChunkError(
          'invalid_params',
          `chunk index ${index} is out of range (0..${entry.parts.length - 1})`,
        )
      }
      const text = entry.parts[index]!
      if (index === entry.parts.length - 1) {
        entries.delete(id)
      }
      return { index, text }
    },

    beginInput(req: FlowDeckChunkBeginRequest): FlowDeckChunkBeginData {
      const bytes = asRecord(req).bytes
      if (!Number.isInteger(bytes) || (bytes as number) <= 0) {
        throw new FlowDeckChunkError('invalid_params', 'bytes must be a positive integer')
      }
      if ((bytes as number) > CHUNK_MAX_PAYLOAD_BYTES) {
        throw new FlowDeckChunkError('too_large', `payload is ${bytes} bytes; the limit is ${CHUNK_MAX_PAYLOAD_BYTES}`)
      }
      const id = newEntryId()
      insert({
        kind: 'in',
        id,
        expectedBytes: bytes as number,
        receivedBytes: 0,
        maxIndex: Math.ceil((bytes as number) / MIN_INPUT_CHUNK_BYTES) + 1,
        parts: new Map(),
        expiresAt: Date.now() + ttlMs,
      })
      return { id }
    },

    appendInput(req: FlowDeckChunkAppendRequest): FlowDeckChunkAppendData {
      const record = asRecord(req)
      const id = requireId(record.id)
      const index = requireIndex(record.index)
      const text = record.text
      if (typeof text !== 'string') {
        throw new FlowDeckChunkError('invalid_params', 'text must be a string')
      }
      const textBytes = utf8ByteLength(text)
      if (textBytes > CHUNK_SLICE_BYTES) {
        throw new FlowDeckChunkError('too_large', `chunk is ${textBytes} bytes; the limit is ${CHUNK_SLICE_BYTES}`)
      }
      const entry = lookup(id)
      if (!entry || entry.kind !== 'in') {
        throw new FlowDeckChunkError('invalid_params', `unknown or expired chunk id: ${id}`)
      }
      if (index >= entry.maxIndex) {
        throw new FlowDeckChunkError('invalid_params', `chunk index ${index} is out of range`)
      }
      const previousBytes = entry.parts.has(index) ? utf8ByteLength(entry.parts.get(index)!) : 0
      const received = entry.receivedBytes - previousBytes + textBytes
      if (received > entry.expectedBytes) {
        throw new FlowDeckChunkError('too_large', `payload exceeds the declared ${entry.expectedBytes} bytes`)
      }
      entry.parts.set(index, text)
      entry.receivedBytes = received
      entry.expiresAt = Date.now() + ttlMs
      return { received, complete: received === entry.expectedBytes }
    },

    takeInput(id: string): string {
      const key = requireId(id)
      const entry = lookup(key)
      if (!entry || entry.kind !== 'in') {
        throw new FlowDeckChunkError('invalid_params', `unknown or expired chunk id: ${key}`)
      }
      if (entry.receivedBytes !== entry.expectedBytes) {
        throw new FlowDeckChunkError(
          'invalid_params',
          `chunked input is incomplete: received ${entry.receivedBytes} of ${entry.expectedBytes} bytes`,
        )
      }
      const indices = [...entry.parts.keys()].sort((a, b) => a - b)
      const text = indices.map((index) => entry.parts.get(index)!).join('')
      entries.delete(key)
      return text
    },

    entryCount(): number {
      sweep()
      return entries.size
    },

    dispose(): void {
      disposed = true
      clearInterval(timer)
      entries.clear()
    },
  }
}

export function resolveChunkedInput<T>(store: RpcChunkStore, input: MaybeChunkedInput<T>): T {
  if (isFlowDeckChunkedInputMarker(input)) {
    return JSON.parse(store.takeInput(input.__flowdeckChunkedInput)) as T
  }
  return input
}
