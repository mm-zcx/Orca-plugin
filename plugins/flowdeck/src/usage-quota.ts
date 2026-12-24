/**
 * plugins/flowdeck/src/usage-quota.ts — GLM 用量主动轮询与提前交接（W2-6 / #180）。
 *
 * 每 5 分钟查询一次智谱官方用量接口（仅当：已配置密钥、存在已登记且在 claude/GLM 上、
 * 仍有未完成工作的协调者运行）。任一 TOKENS_LIMIT 条目 percentage >= 80 即触发一次
 * 回调（由调用方写入冷却并复用现有协调者交接流程切到反重力备用跳）。单次失败只记录
 * 脱敏诊断（状态码/原因），绝不触发交接，也不落任何密钥明文。
 *
 * 这是 FlowDeck worker 唯一的对外 HTTP 出站点：域名白名单就是 GLM_USAGE_QUOTA_URL，
 * 超时 GLM_QUOTA_FETCH_TIMEOUT_MS，单测通过注入 fetchFn 完成全离线覆盖。
 */
import fs from 'node:fs/promises'
import path from 'node:path'

import { enqueueFileTx } from './routing/atomic-fs.ts'

export const GLM_USAGE_QUOTA_URL = 'https://open.bigmodel.cn/api/monitor/usage/quota/limit'
export const GLM_QUOTA_TRIGGER_PERCENTAGE = 80
export const DEFAULT_QUOTA_POLL_INTERVAL_MS = 5 * 60 * 1000
export const GLM_QUOTA_FETCH_TIMEOUT_MS = 10_000
export const USAGE_KEY_FILE_NAME = 'usage-key.json'

export interface UsageKeyFileData {
  zhipuApiKey?: string
}

export function resolveUsageKeyPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), USAGE_KEY_FILE_NAME)
}

export async function readUsageKey(dataDir: string): Promise<string> {
  try {
    const raw = await fs.readFile(resolveUsageKeyPath(dataDir), 'utf8')
    const parsed = JSON.parse(raw) as UsageKeyFileData
    return typeof parsed?.zhipuApiKey === 'string' ? parsed.zhipuApiKey.trim() : ''
  } catch {
    return ''
  }
}

export async function writeUsageKey(dataDir: string, key: string | null): Promise<void> {
  const target = resolveUsageKeyPath(dataDir)
  const clean = typeof key === 'string' ? key.trim() : ''
  if (!clean) {
    await fs.rm(target, { force: true }).catch(() => {})
    return
  }
  await enqueueFileTx(target, async () => {
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
    const tmp = `${target}.tmp-${process.pid}`
    await fs.writeFile(tmp, `${JSON.stringify({ zhipuApiKey: clean }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await fs.rename(tmp, target).catch(async (err: unknown) => {
      await fs.rm(tmp, { force: true }).catch(() => {})
      throw err
    })
    await fs.chmod(target, 0o600).catch(() => {})
  })
}

export interface UsageQuotaPollOutcome {
  readonly ok: boolean
  readonly reason: string
  readonly triggered?: boolean
  readonly maxPercentage?: number
  readonly resetsAtMs?: number | null
}

/**
 * 解析 `GET /api/monitor/usage/quota/limit` 的返回。只看周期性 token 条目
 * （`type === 'TOKENS_LIMIT'` 的 5 小时窗口与周限额），任一 `percentage >= 80`
 * 即触发；`nextResetTime` 仅在接受为正的有限毫秒时间戳时透传。
 */
export function parseUsageQuotaResponse(status: number, bodyText: string): UsageQuotaPollOutcome {
  if (status !== 200) {
    return { ok: false, reason: `http_status_${status}` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(bodyText)
  } catch {
    return { ok: false, reason: 'invalid_json' }
  }
  const limits = (parsed as { data?: { limits?: unknown } } | null)?.data?.limits
  if (!Array.isArray(limits) || limits.length === 0) {
    return { ok: false, reason: 'limits_empty' }
  }
  let maxPercentage = Number.NEGATIVE_INFINITY
  let resetsAtMs: number | null = null
  for (const entry of limits) {
    const typed = entry as { type?: unknown; percentage?: unknown; nextResetTime?: unknown }
    if (typed.type !== 'TOKENS_LIMIT') continue
    if (typeof typed.percentage !== 'number' || !Number.isFinite(typed.percentage)) continue
    if (typed.percentage > maxPercentage) {
      maxPercentage = typed.percentage
      resetsAtMs =
        typeof typed.nextResetTime === 'number' && Number.isFinite(typed.nextResetTime) && typed.nextResetTime > 0
          ? typed.nextResetTime
          : null
    }
  }
  if (!Number.isFinite(maxPercentage)) {
    return { ok: false, reason: 'no_token_limit_entries' }
  }
  const triggered = maxPercentage >= GLM_QUOTA_TRIGGER_PERCENTAGE
  return {
    ok: true,
    reason: triggered ? 'triggered' : 'below_threshold',
    triggered,
    maxPercentage,
    resetsAtMs: triggered ? resetsAtMs : null,
  }
}

export interface UsageQuotaWatchRun {
  readonly runId: string
  readonly coordinatorAgent: string
}

export interface UsageQuotaPollerDeps {
  readonly dataDir: string
  readonly listWatchRuns: () => Promise<readonly UsageQuotaWatchRun[]>
  readonly onQuotaExceeded: (
    run: UsageQuotaWatchRun,
    args: { readonly percentage: number; readonly resetsAtMs: number | null },
  ) => Promise<void>
  readonly fetchFn?: typeof fetch
  readonly now?: () => number
  readonly intervalMs?: number
  readonly log?: (message: string) => void
}

export interface UsageQuotaPoller {
  start(): void
  stop(): void
  tick(): Promise<UsageQuotaPollOutcome | { fetched: false; reason: string }>
}

export function createUsageQuotaPoller(deps: UsageQuotaPollerDeps): UsageQuotaPoller {
  const doFetch = deps.fetchFn ?? globalThis.fetch.bind(globalThis)
  const now = deps.now ?? Date.now
  const log = deps.log ?? (() => {})
  const intervalMs =
    typeof deps.intervalMs === 'number' && Number.isFinite(deps.intervalMs) && deps.intervalMs > 0
      ? Math.floor(deps.intervalMs)
      : DEFAULT_QUOTA_POLL_INTERVAL_MS

  let timer: ReturnType<typeof setInterval> | null = null
  let inFlight = false
  let disposed = false

  async function tick(): Promise<UsageQuotaPollOutcome | { fetched: false; reason: string }> {
    if (inFlight) return { fetched: false, reason: 'poll_in_flight' }
    inFlight = true
    try {
      const apiKey = await readUsageKey(deps.dataDir)
      if (!apiKey) return { fetched: false, reason: 'no_api_key' }
      const runs = await deps.listWatchRuns()
      if (runs.length === 0) return { fetched: false, reason: 'no_watch_runs' }

      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), GLM_QUOTA_FETCH_TIMEOUT_MS)
      let response: Response
      try {
        response = await doFetch(GLM_USAGE_QUOTA_URL, {
          method: 'GET',
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: controller.signal,
        })
      } catch {
        log('usage-quota poll: fetch_error（已脱敏，等待下一轮）')
        return { ok: false, reason: 'fetch_error' }
      } finally {
        clearTimeout(timeout)
      }
      const bodyText = await response.text().catch(() => '')
      const outcome = parseUsageQuotaResponse(response.status, bodyText)
      if (!outcome.ok) {
        log(`usage-quota poll: ${outcome.reason}（已脱敏，不触发交接）`)
        return outcome
      }
      if (!outcome.triggered) return outcome
      for (const run of runs) {
        await deps
          .onQuotaExceeded(run, { percentage: outcome.maxPercentage ?? GLM_QUOTA_TRIGGER_PERCENTAGE, resetsAtMs: outcome.resetsAtMs ?? null })
          .catch((err: unknown) => {
            log(`usage-quota handoff failed for run ${run.runId}: ${err instanceof Error ? err.message : String(err)}`)
          })
      }
      return outcome
    } finally {
      inFlight = false
    }
  }

  return {
    start() {
      if (disposed || timer !== null) return
      timer = setInterval(() => {
        void tick()
      }, intervalMs)
      timer.unref?.()
    },
    stop() {
      disposed = true
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    },
    tick,
  }
}
