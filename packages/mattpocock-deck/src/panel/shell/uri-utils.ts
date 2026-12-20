/**
 * src/panel/shell/uri-utils.ts —— `file://` URI 解码/编码与新会话首行语义标题拼接纯函数
 */

import { keyOf } from '../../shared/workspaceKey.js'

/** 将 file:// URI（含 Windows 盘符与 UNC）安全解码为本地文件系统路径；非 URI 原样返回修剪值。 */
export function decodeWorkspaceUri(uriOrPath: string): string {
  const raw = String(uriOrPath || '').trim()
  if (!raw) return ''
  if (!/^file:\/\//i.test(raw)) return raw

  let body = raw.slice('file://'.length)
  try {
    body = decodeURIComponent(body)
  } catch {
    // 含有非法百分号编码时保留原字符，避免直接抛错丢弃工作区
  }
  if (/^localhost\//i.test(body)) {
    body = body.slice('localhost'.length)
  }
  if (!body.startsWith('/') && body.includes('/')) {
    return '//' + body.replace(/\\/g, '/')
  }
  if (/^\/[A-Za-z]:(?:\/|$)/.test(body)) {
    return body.slice(1)
  }
  return body
}

/** 将本地路径编码为标准 file:// URI，供 toggleAuxPane 与 addArtifactComment 消费。 */
export function toFileUri(localPath: string): string {
  const raw = String(localPath || '').trim()
  if (!raw) return 'file:///'
  if (/^file:\/\//i.test(raw)) return raw
  const norm = raw.replace(/\\/g, '/')
  if (/^[A-Za-z]:\//.test(norm) || /^[A-Za-z]:$/.test(norm)) {
    const withSlash = norm.endsWith(':') ? `${norm}/` : norm
    return 'file:///' + encodeURI(withSlash)
  }
  if (norm.startsWith('//')) {
    return 'file:' + encodeURI(norm)
  }
  return 'file://' + encodeURI(norm.startsWith('/') ? norm : '/' + norm)
}

/**
 * 仅当 `raw` 为有效的 `http://` 或 `https://` 远端工单 URL 时返回修剪后的字符串；
 * 本地 Markdown 文件路径、空串或非 HTTP(S) 协议一律返回 `undefined`（FS-11 / G2）。
 */
export function remoteIssueUrlOf(raw?: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return undefined
  return trimmed
}

/** 按工作区键去重并保留首次出现的规范原始路径。 */
export function decodeWorkspaceUriList(uris: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of uris) {
    if (typeof raw !== 'string') continue
    const decoded = decodeWorkspaceUri(raw)
    if (!decoded) continue
    const key = keyOf(decoded) || decoded
    if (seen.has(key)) continue
    seen.add(key)
    out.push(decoded)
  }
  return out
}
