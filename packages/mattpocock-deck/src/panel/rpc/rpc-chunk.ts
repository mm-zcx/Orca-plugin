// Browser half of the deck's transparent > 48 KiB chunking; the worker half is
// plugins/mattpocock-deck/src/rpc-chunk.ts. The numbers must stay identical on both sides.
import type { PluginBridgeApi, PluginRequestOptions } from 'orca/host';

import type {} from '../../../../../plugins/mattpocock-deck/src/protocol.ts';
import type {
  DeckChunkedEnvelope,
  MaybeChunkedInput,
  MaybeChunkedOutput,
} from '../../../../../plugins/mattpocock-deck/src/orca-types.ts';

export const CHUNK_THRESHOLD_BYTES = 48 * 1024;
export const CHUNK_SLICE_BYTES = 44 * 1024;
export const CHUNK_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
export const CHUNK_REQUEST_TIMEOUT_MS = 15_000;

const MAX_CHUNKS = Math.ceil(CHUNK_MAX_PAYLOAD_BYTES / CHUNK_SLICE_BYTES) + 1;
const HIGH_SURROGATE_MIN = 0xd800;
const HIGH_SURROGATE_MAX = 0xdbff;

export type DeckChunkErrorCode = 'too_large' | 'invalid_response';

export class DeckChunkError extends Error {
  readonly code: DeckChunkErrorCode;

  constructor(code: DeckChunkErrorCode, message: string) {
    super(message);
    this.name = 'DeckChunkError';
    this.code = code;
  }
}

/** The panel↔worker bridge, narrowed to what chunking needs: `orca.plugin`. */
export type DeckChunkTransport = Pick<PluginBridgeApi, 'request'>;
export type DeckChunkRequestOptions = PluginRequestOptions;

export function isDeckChunkedEnvelope(value: unknown): value is DeckChunkedEnvelope {
  return typeof value === 'object' && value !== null && (value as { __deckChunked?: unknown }).__deckChunked === true;
}

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

function isHighSurrogate(code: number): boolean {
  return code >= HIGH_SURROGATE_MIN && code <= HIGH_SURROGATE_MAX;
}

function codePointSize(code: number): number {
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  return isHighSurrogate(code) ? 4 : 3;
}

// Each piece travels as a JSON string, so quotes and backslashes inside it grow on the wire
// (a 44 KiB piece of `\"` pairs would arrive as 88 KiB, past the frame's 64 KiB message limit).
function wireByteLength(text: string): number {
  return utf8ByteLength(JSON.stringify(text));
}

function longestFittingPrefix(text: string, start: number, end: number, limit: number): number {
  let lo = start;
  let hi = end;
  while (hi - lo > 1) {
    const mid = Math.ceil((lo + hi) / 2);
    if (wireByteLength(text.slice(start, mid)) <= limit) lo = mid;
    else hi = mid;
  }
  if (lo === start) {
    // Nothing fits: send the first code point alone so the caller always advances.
    return start + (codePointSize(text.charCodeAt(start)) === 4 ? 2 : 1);
  }
  if (lo < end && isHighSurrogate(text.charCodeAt(lo - 1))) lo = lo - 1 > start ? lo - 1 : Math.min(start + 2, end);
  return lo;
}

/** Cuts `text` into pieces that stay within `maxBytes` on the wire without splitting a surrogate pair. */
export function splitUtf8Safe(text: string, maxBytes: number = CHUNK_SLICE_BYTES): string[] {
  const limit = Math.max(4, Math.floor(maxBytes));
  const parts: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = start;
    let bytes = 0;
    while (end < text.length) {
      const size = codePointSize(text.charCodeAt(end));
      if (bytes + size > limit) break;
      bytes += size;
      end += size === 4 ? 2 : 1;
    }
    if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
    let pieceEnd = end;
    if (wireByteLength(text.slice(start, end)) > limit) pieceEnd = longestFittingPrefix(text, start, end, limit);
    parts.push(text.slice(start, pieceEnd));
    start = pieceEnd;
  }
  return parts;
}

function invalidResponse(detail: string): DeckChunkError {
  return new DeckChunkError('invalid_response', `分片应答格式异常：${detail}`);
}

/**
 * Sends `payload` as is, or once its JSON exceeds the threshold uploads it through
 * `deck.chunk.begin` + `deck.chunk.append` and returns the marker the worker swaps back for the payload.
 * A cancelled transport is re-thrown so the caller can stay silent.
 */
export async function encodeInputIfLarge<T>(
  transport: DeckChunkTransport,
  payload: T,
  options: DeckChunkRequestOptions = {},
): Promise<MaybeChunkedInput<T>> {
  const json = JSON.stringify(payload);
  if (json === undefined) return payload;
  const bytes = utf8ByteLength(json);
  if (bytes <= CHUNK_THRESHOLD_BYTES) return payload;
  if (bytes > CHUNK_MAX_PAYLOAD_BYTES) {
    throw new DeckChunkError('too_large', `请求体为 ${bytes} 字节，超过上限 ${CHUNK_MAX_PAYLOAD_BYTES} 字节`);
  }

  const begun = await transport.request('deck.chunk.begin', { bytes }, options);
  if (!begun || typeof begun.id !== 'string' || begun.id === '') throw invalidResponse('deck.chunk.begin 未返回 id');

  const parts = splitUtf8Safe(json);
  for (let index = 0; index < parts.length; index += 1) {
    const appended = await transport.request('deck.chunk.append', { id: begun.id, index, text: parts[index] }, options);
    if (!appended || typeof appended.received !== 'number') throw invalidResponse(`deck.chunk.append #${index} 无回执`);
  }
  return { __deckChunkedInput: begun.id };
}

function isCount(value: unknown): value is number {
  return Number.isInteger(value);
}

/**
 * Returns `result` unchanged, or when it is a chunk envelope reads every piece with `deck.chunk.read`
 * (in order, once each: the worker drops the entry after the last read) and parses the JSON back.
 */
export async function decodeOutputIfChunked<T>(
  transport: DeckChunkTransport,
  result: MaybeChunkedOutput<T>,
  options: DeckChunkRequestOptions = {},
): Promise<T> {
  if (!isDeckChunkedEnvelope(result)) return result as T;
  const { id, chunks, bytes } = result;
  if (typeof id !== 'string' || id === '') throw invalidResponse('分片信封缺少 id');
  if (!isCount(chunks) || chunks < 1 || chunks > MAX_CHUNKS) throw invalidResponse(`分片数 ${String(chunks)} 超出范围`);
  if (!isCount(bytes) || bytes <= CHUNK_THRESHOLD_BYTES || bytes > CHUNK_MAX_PAYLOAD_BYTES) {
    throw invalidResponse(`声明字节数 ${String(bytes)} 超出范围`);
  }

  let text = '';
  for (let index = 0; index < chunks; index += 1) {
    const piece = await transport.request('deck.chunk.read', { id, index }, options);
    if (!piece || piece.index !== index || typeof piece.text !== 'string') {
      throw invalidResponse(`deck.chunk.read #${index} 缺失或序号不符`);
    }
    text += piece.text;
  }
  const actualBytes = utf8ByteLength(text);
  if (actualBytes !== bytes) {
    throw new DeckChunkError('invalid_response', `分片重组后为 ${actualBytes} 字节，与声明的 ${bytes} 字节不符`);
  }
  return JSON.parse(text) as T;
}
