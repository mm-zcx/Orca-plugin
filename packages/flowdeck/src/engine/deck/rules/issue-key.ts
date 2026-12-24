// src/engine/deck/rules/issue-key.ts —— MCP 票号前导 `#` 归一（纯规则侧）
//
// 四个读写票工具（issue-get / issue-patch / map-snapshot / map-link）共用同一份归一：
// 去掉首尾空白与前导 `#`（如 `"#176"` -> `"176"`、`"#w3-1"` -> `"w3-1"`、`"#"` -> `""`）。
// 刻意不做纯数字正则校验：本地 Markdown 后端支持 slug / 退化票号（如 `"w3-1"`、`目录/01-标题`）。
export function normalizeIssueKey(raw: unknown): string {
  if (raw === undefined || raw === null) return ''
  return String(raw).trim().replace(/^#+/, '').trim()
}
