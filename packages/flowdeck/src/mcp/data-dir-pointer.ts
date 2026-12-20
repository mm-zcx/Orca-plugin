/**
 * src/mcp/data-dir-pointer.ts — MCP-process reader for `<home>/.orca/flowdeck/data-dir.json`.
 *
 * The standalone MCP stdio process cannot read Orca host settings directly, so the Worker
 * mirrors custom `dataDir` settings into `<home>/.orca/flowdeck/data-dir.json`.
 * Missing, malformed, or empty pointers safely return `null` without throwing.
 */

import * as fsSync from 'node:fs'
import * as path from 'node:path'

import { resolveFlowDeckDataDirPointerPath } from '../shared/plugin-data-dir.js'

export interface FlowDeckDataDirPointer {
  dataDir: string
}

export function flowDeckDataDirPointerPath(homeDir: string): string {
  return resolveFlowDeckDataDirPointerPath(homeDir)
}

export function readFlowDeckDataDirPointer(homeDir: string): FlowDeckDataDirPointer | null {
  const file = flowDeckDataDirPointerPath(homeDir)
  if (!file) return null
  try {
    const raw = fsSync.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    const parsed = JSON.parse(raw) as { dataDir?: unknown } | null
    const value = typeof parsed?.dataDir === 'string' ? parsed.dataDir.trim() : ''
    if (!value) return null
    return { dataDir: path.resolve(value) }
  } catch {
    return null
  }
}
