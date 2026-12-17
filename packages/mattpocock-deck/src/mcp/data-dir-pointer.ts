/**
 * src/mcp/data-dir-pointer.ts —— MCP 进程侧的数据目录指针读取
 *
 * MCP 进程读不到宿主设置，所以 Worker 激活时把按 §8.1 解析出的目录写进
 * `<home>/.orca/mattpocock-deck/data-dir.json`（见 plugins/mattpocock-deck/src/data-dir.ts）。
 * 这里只负责读取：文件缺失、损坏或形状不对都按「没有指针」处理，绝不抛错、绝不猜测。
 */

import * as fsSync from 'node:fs'
import * as path from 'node:path'

import { resolveDeckDataDirPointerPath } from '../shared/plugin-data-dir.js'

/** 指针文件内容形状：`{ "dataDir": "<绝对路径>" }`。 */
export interface DeckDataDirPointer {
  dataDir: string
}

/** 解析指针文件路径（`<homeDir>/.orca/mattpocock-deck/data-dir.json`）。 */
export function deckDataDirPointerPath(homeDir: string): string {
  return resolveDeckDataDirPointerPath(homeDir)
}

/** 读取指针；返回 `null` 表示没有可用指针。 */
export function readDeckDataDirPointer(homeDir: string): DeckDataDirPointer | null {
  const file = deckDataDirPointerPath(homeDir)
  if (!file) return null
  try {
    const raw = fsSync.readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw) as { dataDir?: unknown } | null
    const value = typeof parsed?.dataDir === 'string' ? parsed.dataDir.trim() : ''
    if (!value) return null
    return { dataDir: path.resolve(value) }
  } catch {
    return null
  }
}
