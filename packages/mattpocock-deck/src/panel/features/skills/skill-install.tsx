// Managed skill installation (ticket #14, spec §5.4–§5.7): the worker decides per skill, from the target's
// managed manifest and tree hashes, whether it is missing, ready, outdated, locally modified (conflict) or
// blocked by a symlink. Missing and outdated skills install or update in one click; a conflict is never
// overwritten until the user confirms an inline alertdialog; the skill language is chosen here, apart from
// the interface language.
import * as React from 'react'

import type {
  AgentSyncSummary,
  SkillLang,
  SkillsInstallResult,
  SkillTargetId,
  SkillsTargetsData,
} from '../../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import type { WebClientStore } from '../../state/store.js'
import { PREF_KEY_SKILL_LANG, parseSkillLangPref } from '../../state/shared-prefs.js'
import type { DeckApiClient } from '../../rpc/DeckApiClient.ts'
import type { OrcaRpcClient } from '../../rpc/OrcaRpcClient.ts'
import { PlaySvg, renderPathWithWbr } from '../../shared/AgentSelector.js'
import { copyTextSafely, readSkillState, type SkillCatalogItem } from './skills-model.js'
import { Callout } from '../../shared/Callout.js'
import type { DeckToastTone } from '../../shell/ToastBar.js'

const INSTALL_TIMEOUT_MS = 60_000
const MAX_NAMES_SHOWN = 3
const SKILL_COPY_FLASH_MS = 2_000

type SkillState = Omit<SkillCatalogItem, 'name' | 'importance' | 'recommended'>

export interface SkillInstallItem extends SkillState {
  readonly name: string
  readonly needsSync?: boolean
  readonly pendingAgents?: readonly string[]
}

export interface SkillInstallBarProps {
  readonly rpc: OrcaRpcClient
  readonly api: DeckApiClient
  readonly activeCwd: string
  readonly locale: 'zh' | 'en'
  readonly flashToast: (message: string, tone?: DeckToastTone) => void
  /** Called after files were written or the skill language changed, so the tab reloads its badges. */
  readonly onInstalled?: () => void
  /** Gives the bar the persisted skill language; without it the language is inferred from the installed skills. */
  readonly store?: WebClientStore
  /** Opens the install/sync panel by default (used in EnvSettingsView skills section; standalone tests default collapsed). */
  readonly defaultOpen?: boolean
}

type Phase = 'pick' | 'confirm' | 'installing' | 'report'

/** The persisted skill language (spec §5.6), or null when unset or without a store (SSR). */
function usePrefSkillLang(store: WebClientStore | undefined): SkillLang | null {
  const subscribe = React.useCallback((onChange: () => void): (() => void) => (store ? store.subscribe(onChange) : () => {}), [store])
  const getSnapshot = React.useCallback(
    (): SkillLang | null => (store ? parseSkillLangPref(store.getState().view.prefsEntries[PREF_KEY_SKILL_LANG]) : null),
    [store],
  )
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function readSkillItems(raw: unknown): SkillInstallItem[] {
  const source = (raw as { skills?: unknown } | null)?.skills
  if (!Array.isArray(source)) return []
  const items: SkillInstallItem[] = []
  const seen = new Set<string>()
  for (const entry of source) {
    if (!entry || typeof entry !== 'object') continue
    const name = (entry as { name?: unknown }).name
    if (typeof name !== 'string' || name === '' || seen.has(name)) continue
    seen.add(name)
    const rawEntry = entry as Record<string, unknown>
    const pendingAgents = Array.isArray(rawEntry.pendingAgents)
      ? rawEntry.pendingAgents.filter((a): a is string => typeof a === 'string' && a.trim() !== '')
      : undefined
    items.push({
      name,
      ...readSkillState(rawEntry),
      ...(typeof rawEntry.needsSync === 'boolean' ? { needsSync: rawEntry.needsSync } : {}),
      ...(pendingAgents && pendingAgents.length > 0 ? { pendingAgents } : {}),
    })
  }
  return items
}

export function formatAgentStatusBadge(agent: AgentSyncSummary, isZh: boolean): { text: string; tone: 'is-ready' | 'is-pending' | 'is-info' } {
  if (agent.strategy === 'manual-config') {
    if (agent.hermesConfigState === 'configured') {
      if (agent.readyCount >= agent.totalCount && agent.missingCount === 0) {
        return { text: `${agent.agentId} · ${agent.readyCount}/${agent.totalCount}`, tone: 'is-ready' }
      }
      const pending = Math.max(agent.missingCount, agent.totalCount - agent.readyCount)
      return {
        text: `${agent.agentId} · ${isZh ? `待同步 ${pending}` : `${pending} to sync`}`,
        tone: 'is-pending',
      }
    }
    return { text: `${agent.agentId} · ${isZh ? '需手动配置' : 'Manual config'}`, tone: 'is-info' }
  }
  if (agent.strategy === 'reads-canonical') {
    if (agent.shadowedCount && agent.shadowedCount > 0) {
      return { text: `${agent.agentId} · ${isZh ? '直读（有遮蔽）' : 'Native (shadowed)'}`, tone: 'is-pending' }
    }
    return { text: `${agent.agentId} · ${isZh ? '直读共享目录' : 'Reads shared'}`, tone: agent.readyCount >= agent.totalCount ? 'is-ready' : 'is-info' }
  }
  if (agent.readyCount >= agent.totalCount && agent.missingCount === 0 && agent.unmigratedCount === 0 && agent.conflictCount === 0) {
    return { text: `${agent.agentId} · ${agent.readyCount}/${agent.totalCount}`, tone: 'is-ready' }
  }
  if (agent.unmigratedCount > 0) {
    return { text: `${agent.agentId} · ${isZh ? `待迁移 ${agent.unmigratedCount}` : `${agent.unmigratedCount} to migrate`}`, tone: 'is-pending' }
  }
  return {
    text: `${agent.agentId} · ${isZh ? `缺 ${agent.missingCount} 软链` : `${agent.missingCount} missing`}`,
    tone: 'is-pending',
  }
}

function readListLang(raw: unknown, fallback: SkillLang): SkillLang {
  const lang = (raw as { lang?: unknown } | null)?.lang
  return lang === 'zh' ? 'zh' : lang === 'en' ? 'en' : fallback
}

function failureText(err: unknown): string {
  if (err && typeof err === 'object') {
    const record = err as { message?: unknown }
    if (typeof record.message === 'string' && record.message.trim()) return record.message.trim()
  }
  return String(err)
}

function joinNames(names: ReadonlyArray<string>, isZh: boolean, shorten: boolean): string {
  const shown = shorten ? names.slice(0, MAX_NAMES_SHOWN) : names
  const joined = shown.join(isZh ? '、' : ', ')
  return shorten && names.length > MAX_NAMES_SHOWN ? (isZh ? `${joined} 等 ${names.length} 个` : `${joined} (+${names.length - MAX_NAMES_SHOWN} more)`) : joined
}

/** Fold the result of a follow-up install (a forced overwrite) into the report already on screen. */
export function mergeReports(previous: SkillsInstallResult | null, next: SkillsInstallResult): SkillsInstallResult {
  if (!previous) return next
  const union = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])]
  const nextMigrated = (next.syncedAgents ?? []).flatMap((a) => a.migratedSkills)
  const resolvedSet = new Set([...next.overwrittenSkills, ...nextMigrated])
  const mergedSynced = (() => {
    if (!previous.syncedAgents && !next.syncedAgents) return undefined
    const byAgent = new Map<string, NonNullable<SkillsInstallResult['syncedAgents']>[number]>()
    for (const item of previous.syncedAgents ?? []) byAgent.set(item.agentId, item)
    for (const item of next.syncedAgents ?? []) {
      const prev = byAgent.get(item.agentId)
      if (!prev) {
        byAgent.set(item.agentId, item)
      } else {
        const agentResolved = new Set(item.migratedSkills)
        byAgent.set(item.agentId, {
          ...item,
          linkedSkills: union(prev.linkedSkills, item.linkedSkills),
          migratedSkills: union(prev.migratedSkills, item.migratedSkills),
          skippedSkills: union(prev.skippedSkills, item.skippedSkills).filter((n) => !agentResolved.has(n)),
          conflictSkills: union(prev.conflictSkills, item.conflictSkills).filter((n) => !agentResolved.has(n)),
          symlinkBlockedSkills: union(prev.symlinkBlockedSkills, item.symlinkBlockedSkills),
          failed: [...prev.failed, ...item.failed],
        })
      }
    }
    return [...byAgent.values()]
  })()
  return {
    ...next,
    copiedSkills: union(previous.copiedSkills, next.copiedSkills),
    updatedSkills: union(previous.updatedSkills, next.updatedSkills),
    overwrittenSkills: union(previous.overwrittenSkills, next.overwrittenSkills),
    // A skill that was overwritten or migrated after it was reported as a conflict is no longer waiting for a decision.
    conflictSkills: union(previous.conflictSkills, next.conflictSkills).filter((name) => !resolvedSet.has(name)),
    symlinkBlockedSkills: union(previous.symlinkBlockedSkills, next.symlinkBlockedSkills),
    skippedSkills: union(previous.skippedSkills, next.skippedSkills).filter((name) => !resolvedSet.has(name)),
    failed: [...previous.failed, ...next.failed],
    copiedFiles: previous.copiedFiles + next.copiedFiles,
    ok: previous.ok && next.ok,
    ...(mergedSynced ? { syncedAgents: mergedSynced } : {}),
    backupDir: next.backupDir ?? previous.backupDir,
  }
}

export function countReportSyncedActions(report: SkillsInstallResult): number {
  return (report.syncedAgents ?? []).reduce(
    (sum, item) => sum + item.linkedSkills.length + item.migratedSkills.length,
    0,
  )
}

export function SkillInstallBar({ rpc, api, activeCwd, locale, flashToast, onInstalled, store, defaultOpen = false }: SkillInstallBarProps) {
  const isZh = locale !== 'en'
  const t = (zh: string, en: string): string => (isZh ? zh : en)

  const [open, setOpen] = React.useState<boolean>(defaultOpen)
  React.useEffect(() => {
    if (defaultOpen) setOpen(true)
  }, [defaultOpen])
  const [items, setItems] = React.useState<SkillInstallItem[]>([])
  // The skill language is independent of `locale` (spec §5.6): persisted on its own, inferred from what is installed when unset.
  const prefLang = usePrefSkillLang(store)
  const [inferredLang, setInferredLang] = React.useState<SkillLang | null>(null)
  const skillLang = prefLang ?? inferredLang
  const [targets, setTargets] = React.useState<SkillsTargetsData | null>(null)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(() => new Set())
  const [targetId, setTargetId] = React.useState<SkillTargetId | null>(null)
  const [phase, setPhase] = React.useState<Phase>('pick')
  const [report, setReport] = React.useState<SkillsInstallResult | null>(null)
  const [installError, setInstallError] = React.useState<string | null>(null)
  const [confirmFor, setConfirmFor] = React.useState<string | null>(null)
  const [kept, setKept] = React.useState<ReadonlySet<string>>(() => new Set())
  const [copyNotice, setCopyNotice] = React.useState<string | null>(null)
  const [launchingSession, setLaunchingSession] = React.useState<boolean>(false)

  const listSeqRef = React.useRef<number>(0)
  const targetsSeqRef = React.useRef<number>(0)
  const skillLangRef = React.useRef<SkillLang | null>(skillLang)
  skillLangRef.current = skillLang
  const cancelConfirmRef = React.useRef<HTMLButtonElement | null>(null)
  // The button that opened the conflict confirmation. It is not rendered while the confirmation is up, so on the way
  // back the element is looked up again by its test id when the stored node has been detached.
  const returnFocusRef = React.useRef<{ node: HTMLButtonElement | null; testId: string } | null>(null)
  const onInstalledRef = React.useRef(onInstalled)
  onInstalledRef.current = onInstalled

  const byName = React.useMemo(() => new Map(items.map((item) => [item.name, item])), [items])
  const pending = React.useMemo(
    () => items
      .filter((item) => item.status === 'missing' || item.status === 'outdated' || (targetId === 'global-shared' && item.needsSync === true))
      .map((item) => item.name),
    [items, targetId],
  )
  const missingCount = items.filter((item) => item.status === 'missing').length
  const outdatedCount = items.filter((item) => item.status === 'outdated').length
  const needsSyncCount = targetId === 'global-shared'
    ? items.filter((item) => item.status === 'ready' && item.needsSync === true).length
    : 0
  const conflicts = React.useMemo(() => items.filter((item) => item.status === 'conflict' && !kept.has(item.name)), [items, kept])
  const blocked = React.useMemo(() => items.filter((item) => item.status === 'symlink-blocked'), [items])
  const selectedNames = React.useMemo(() => pending.filter((name) => selected.has(name)), [pending, selected])
  const target = targets?.targets.find((entry) => entry.id === targetId) ?? null
  const confirmItem = confirmFor ? (byName.get(confirmFor) ?? null) : null
  const activeTargetIdRef = React.useRef<SkillTargetId | null>(targetId)
  activeTargetIdRef.current = targetId

  const reloadList = React.useCallback((overrideTargetId?: SkillTargetId | null): void => {
    const seq = ++listSeqRef.current
    const lang = skillLangRef.current
    const effectiveTarget = overrideTargetId !== undefined ? overrideTargetId : activeTargetIdRef.current
    api.call(
      'deck.skills.list',
      {
        ...(activeCwd ? { cwd: activeCwd } : {}),
        ...(lang ? { lang } : {}),
        ...(open && effectiveTarget ? { targetId: effectiveTarget } : {}),
      },
      {
        epoch: api.getSwitchEpoch(),
        workspaceScoped: Boolean(activeCwd),
        domain: 'orca-skill-install-list',
        abortPreviousInDomain: true,
      },
    ).then((res) => {
      if (seq !== listSeqRef.current) return
      if (res.ok) {
        const nextItems = readSkillItems(res.data)
        setItems(nextItems)
        if (skillLangRef.current === null) setInferredLang(readListLang(res.data, 'en'))
        if (open) {
          const nextPending = nextItems
            .filter((it) => it.status === 'missing' || it.status === 'outdated' || (effectiveTarget === 'global-shared' && it.needsSync === true))
            .map((it) => it.name)
          setSelected(new Set(nextPending))
        }
      } else {
        setItems([])
      }
    }, () => {
      if (seq === listSeqRef.current) setItems([])
    })
  }, [activeCwd, api, open])

  React.useEffect(() => {
    reloadList(open ? targetId : null)
  }, [open, targetId, reloadList])

  React.useEffect(() => {
    setSelected(new Set())
    setPhase('pick')
    setReport(null)
    setInstallError(null)
    setKept(new Set())
  }, [activeCwd])

  const loadTargets = React.useCallback((): void => {
    const seq = ++targetsSeqRef.current
    setLoadError(null)
    rpc.invoke('deck.skills.targets', activeCwd ? { cwd: activeCwd } : {}).then(
      (data) => {
        if (seq !== targetsSeqRef.current || !data) return
        setTargets(data)
        setTargetId((current) => {
          if (current && data.targets.some((entry) => entry.id === current)) return current
          return data.defaultTargetId && data.targets.some((entry) => entry.id === data.defaultTargetId) ? data.defaultTargetId : (data.targets?.[0]?.id ?? null)
        })
      },
      (err: unknown) => {
        if (seq === targetsSeqRef.current) setLoadError(failureText(err))
      },
    )
  }, [activeCwd, rpc])

  React.useEffect(() => {
    if (!open) return
    loadTargets()
  }, [open, loadTargets])

  // The conflict confirmation takes focus to "取消"; stepping back out of it returns focus to the button that opened it.
  React.useEffect(() => {
    if (phase === 'confirm') cancelConfirmRef.current?.focus()
    else if (phase !== 'installing' && returnFocusRef.current) {
      const pending = returnFocusRef.current
      returnFocusRef.current = null
      const node = pending.node?.isConnected ? pending.node : document.querySelector<HTMLButtonElement>(`[data-testid="${pending.testId}"]`)
      node?.focus()
    }
  }, [phase])

  React.useEffect(() => {
    if (phase !== 'confirm') return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      setConfirmFor(null)
      setPhase('pick')
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [phase])

  const close = (reload: boolean): void => {
    setOpen(false)
    setPhase('pick')
    setReport(null)
    setInstallError(null)
    setConfirmFor(null)
    setKept(new Set())
    setSelected(new Set())
    if (reload) {
      reloadList()
      onInstalledRef.current?.()
    }
  }

  const changeSkillLang = (next: SkillLang): void => {
    if (next === skillLang) return
    setInferredLang(next)
    skillLangRef.current = next
    if (store) store.applyPrefsEntries({ ...store.getState().view.prefsEntries, [PREF_KEY_SKILL_LANG]: next })
    void api.call('deck.prefs.set', { key: PREF_KEY_SKILL_LANG, value: next }, { workspaceScoped: false, domain: 'prefs-set' })
    setReport(null)
    setInstallError(null)
    setKept(new Set())
    setPhase('pick')
    setSelected(new Set())
    reloadList()
    onInstalledRef.current?.()
  }

  const runInstall = async (skills: string[], overwrite: boolean): Promise<SkillsInstallResult | null> => {
    if (!target) return null
    setPhase('installing')
    setInstallError(null)
    try {
      const result = await rpc.invoke('deck.skills.install', {
        skills,
        targetId: target.id,
        ...(activeCwd ? { cwd: activeCwd } : {}),
        overwrite,
        lang: skillLang ?? 'en',
      }, { timeoutMs: INSTALL_TIMEOUT_MS })
      setReport((previous) => mergeReports(previous, result))
      setPhase('report')
      loadTargets()
      reloadList(target.id)
      return result
    } catch (err) {
      setInstallError(failureText(err))
      setPhase('pick')
      return null
    }
  }

  const installPending = async (): Promise<void> => {
    await runInstall([...selectedNames], false)
  }

  const openConfirm = (name: string, trigger: HTMLButtonElement): void => {
    returnFocusRef.current = { node: trigger, testId: `orca-skill-install-conflict-overwrite-${name}` }
    setConfirmFor(name)
    setPhase('confirm')
  }

  const confirmOverwrite = async (): Promise<void> => {
    if (!confirmFor) return
    const name = confirmFor
    setConfirmFor(null)
    await runInstall([name], true)
  }

  const keepLocal = (name: string): void => {
    setKept((previous) => new Set([...previous, name]))
  }

  const launchNewAgentSession = async (): Promise<void> => {
    if (launchingSession) return
    setLaunchingSession(true)
    try {
      const res = await rpc.invoke('deck.deliver.send', {
        strategy: 'new-terminal',
        emptySession: true,
        text: '',
        ...(activeCwd ? { cwd: activeCwd } : {}),
      })
      if (res.ok) {
        flashToast(isZh ? '已新开智能体会话并切焦' : 'Opened a new agent session')
      } else {
        flashToast(`${isZh ? '未能启动会话：' : 'Could not open session: '}${res.detail ?? ''}`.trim(), 'danger')
      }
    } catch (err) {
      flashToast(`${isZh ? '未能启动会话：' : 'Could not open session: '}${failureText(err)}`, 'danger')
    } finally {
      setLaunchingSession(false)
    }
  }

  const copyBlockedPath = async (name: string): Promise<void> => {
    if (!target) return
    const outcome = await copyTextSafely(`${target.path}/${name}`)
    setCopyNotice(outcome.copied ? (isZh ? '已复制目录路径' : 'Path copied') : (isZh ? '复制失败' : 'Copy failed'))
    window.setTimeout(() => setCopyNotice(null), SKILL_COPY_FLASH_MS)
  }

  const toggleSkill = (name: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }
  const allPendingSelected = pending.length > 0 && selectedNames.length === pending.length
  const toggleAll = (): void => {
    setSelected(allPendingSelected ? new Set() : new Set(pending))
  }

  // 3-23a：安装条改成 Callout info 一行 —— 正文是状态短句（「27 个未安装」），动作是链接样式的「安装 / 更新」
  const toggleSummary = missingCount > 0
    ? (isZh ? `${missingCount} 个未安装` : `${missingCount} not installed`)
    : outdatedCount > 0
      ? (isZh ? `${outdatedCount} 个待更新` : `${outdatedCount} to update`)
      : needsSyncCount > 0
        ? (isZh ? `${needsSyncCount} 个待同步` : `${needsSyncCount} to sync`)
        : conflicts.length > 0
          ? (isZh ? `${conflicts.length} 个本地已修改` : `${conflicts.length} locally modified`)
          : items.length > 0
            ? t('已全部安装', 'all installed')
            : ''
  const installActionLabel = open
    ? t('收起', 'Collapse')
    : missingCount === 0 && outdatedCount > 0
      ? t('更新', 'Update')
      : missingCount === 0 && outdatedCount === 0 && needsSyncCount > 0
        ? t('同步', 'Sync')
        : t('安装', 'Install')
  // 一行正文：「安装技能 · 27 个未安装」（没有条目时只剩「安装技能」）
  const installText = toggleSummary
    ? `${t('安装技能', 'Install skills')} · ${toggleSummary}`
    : t('安装技能', 'Install skills')

  const workspaceHint = target?.scope === 'workspace'
    ? t('写入工作区目录仅对当前项目生效，不会自动建跨目录软链（可能产生 Git 未跟踪文件）。', 'Workspace install only writes inside this repo and never creates cross-directory symlinks.')
    : null

  const hasLegacyUnmigrated = target?.id === 'global-shared'
    && (target.agentStatuses ?? []).some((a) => a.unmigratedCount > 0)

  const syncAgentCount = target?.id === 'global-shared'
    ? (target.agentStatuses ?? []).filter((a) => a.strategy === 'symlink').length
    : 0

  const primaryActionLabel = (() => {
    if (target?.id === 'global-shared') {
      if (missingCount === 0 && outdatedCount === 0 && needsSyncCount > 0) {
        return isZh
          ? `补齐软链（${selectedNames.length}）`
          : `Sync symlinks (${selectedNames.length})`
      }
      if (syncAgentCount > 0) {
        return isZh
          ? `同步 ${selectedNames.length} 个技能（${syncAgentCount} 个 Agent）`
          : `Sync ${selectedNames.length} skill(s) (${syncAgentCount} agents)`
      }
      return isZh
        ? `同步 ${selectedNames.length} 个技能`
        : `Sync ${selectedNames.length} skill(s)`
    }
    return isZh
      ? `安装或更新 ${selectedNames.length} 个技能`
      : `Install or update ${selectedNames.length} skill(s)`
  })()

  const decisions = (
    <>
      {conflicts.length > 0 && (
        <div className="orca-field" data-testid="orca-skill-install-conflicts">
          <span className="orca-field-label">
            {isZh
              ? `${conflicts.length} 个技能与随包版本不同，默认保留本地：`
              : `${conflicts.length} skill(s) differ from the bundled copy and are kept as they are:`}
          </span>
          <ul className="orca-decision-list">
            {conflicts.map((item) => (
              <li key={item.name} className="orca-decision" data-testid={`orca-skill-install-conflict-${item.name}`}>
                <code className="orca-path">{item.path ?? `${target?.path ?? ''}/${item.name}`}</code>
                <span className="orca-decision-actions">
                  {report && report.conflictSkills.includes(item.name) && (
                    <button type="button" className="ms-btn" data-testid={`orca-skill-install-conflict-keep-${item.name}`} onClick={() => keepLocal(item.name)}>
                      {t('保留本地', 'Keep local')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="ms-btn is-danger"
                    data-testid={`orca-skill-install-conflict-overwrite-${item.name}`}
                    disabled={!target || phase === 'installing'}
                    onClick={(event) => openConfirm(item.name, event.currentTarget)}
                  >
                    {t('覆盖…', 'Overwrite…')}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {blocked.length > 0 && (
        <div className="orca-field" data-testid="orca-skill-install-blocked">
          <span className="orca-field-label">{t('检测到符号链接，安全起见已跳过：', 'A symbolic link was found and the skill was skipped for safety:')}</span>
          <ul className="orca-decision-list">
            {blocked.map((item) => (
              <li key={item.name} className="orca-decision" data-testid={`orca-skill-install-blocked-${item.name}`}>
                <code className="orca-path">{`${target?.path ?? ''}/${item.name}`}</code>
                <span className="orca-decision-actions">
                  <button type="button" className="ms-btn" data-testid={`orca-skill-install-blocked-copy-${item.name}`} onClick={() => void copyBlockedPath(item.name)}>
                    {t('复制目录路径', 'Copy folder path')}
                  </button>
                </span>
              </li>
            ))}
          </ul>
          {copyNotice && <span className="orca-field-hint" role="status">{copyNotice}</span>}
        </div>
      )}
    </>
  )

  return (
    <div className="orca-skill-install" data-testid="orca-skill-install" data-open={open ? 'true' : 'false'}>
      <Callout
        tone="info"
        compact
        className="orca-skill-install-callout"
        actions={(
          <button
            type="button"
            className="ms-btn is-ghost orca-skill-install-link"
            data-testid="orca-skill-install-toggle"
            aria-expanded={open}
            onClick={() => (open ? close(false) : setOpen(true))}
          >
            {installActionLabel}
          </button>
        )}
      >
        {installText}
      </Callout>

      {open && (
        <div className="orca-skill-install-panel" data-testid="orca-skill-install-panel">
          {phase === 'pick' && (
            <>
              <p className="orca-field-hint">
                {t('把随插件提供的技能文件夹复制到下面的目录；缺失和待更新的技能一键安装，本地改过的技能会先问你。', 'Copies the bundled skill folders into one of the directories below; missing and outdated skills install in one click, a locally modified skill asks first.')}
              </p>

              {loadError && (
                <p className="orca-inline-error" role="alert" data-testid="orca-skill-install-error">
                  {t('无法读取候选目录：', 'Could not load target directories: ')}{loadError}
                </p>
              )}
              {installError && (
                <p className="orca-inline-error" role="alert" data-testid="orca-skill-install-error">
                  {t('安装失败：', 'Install failed: ')}{installError}
                </p>
              )}

              <div className="orca-field">
                <span className="orca-field-label" id="orca-skill-install-lang-label">{t('技能语言', 'Skill language')}</span>
                <div className="orca-choice-list orca-skill-install-lang" role="radiogroup" aria-labelledby="orca-skill-install-lang-label" data-testid="orca-skill-install-lang">
                  {(['en', 'zh'] as const).map((lang) => (
                    <label key={lang} className={`orca-choice${skillLang === lang ? ' is-selected' : ''}`} data-testid={`orca-skill-install-lang-${lang}`}>
                      <input
                        type="radio"
                        name="orca-skill-install-lang"
                        checked={skillLang === lang}
                        onChange={() => changeSkillLang(lang)}
                      />
                      <span className="orca-choice-title">{lang === 'en' ? 'English' : '中文'}</span>
                    </label>
                  ))}
                </div>
                <p className="orca-field-hint">
                  {t('与界面语言无关。切换后，已安装的技能会标记为待更新，再用“安装或更新”替换。', 'Independent of the interface language. After switching, installed skills are marked outdated; use "Install or update" to replace them.')}
                </p>
              </div>

              <div className="orca-field">
                <span className="orca-field-label">{t('安装到', 'Install into')}</span>
                {(targets?.targets ?? []).length === 0 && !loadError ? (
                  <span className="orca-field-hint">{t('正在读取候选目录…', 'Loading target directories…')}</span>
                ) : null}
                <div className="orca-choice-list" role="radiogroup" aria-label={t('安装目录', 'Install directory')}>
                  {(targets?.targets ?? []).map((entry) => {
                    const displayLabel = entry.id === 'global-shared'
                      ? t('共享目录 + 同步已安装 Agent', 'Shared root + sync installed agents')
                      : entry.label
                    return (
                      <label
                        key={entry.id}
                        className={`orca-choice${targetId === entry.id ? ' is-selected' : ''}`}
                        data-testid={`orca-skill-install-target-${entry.id}`}
                      >
                        <input
                          type="radio"
                          name="orca-skill-install-target"
                          checked={targetId === entry.id}
                          onChange={() => setTargetId(entry.id)}
                        />
                        <span className="orca-choice-title">
                          {displayLabel}
                          <span className="orca-choice-tag">
                            {entry.scope === 'workspace' ? t('工作区 · 不建软链', 'workspace · no symlinks') : t('全局默认', 'global default')}
                          </span>
                        </span>
                        <span className="orca-choice-desc">
                          <code className="ms-path-code">{renderPathWithWbr(entry.path)}</code>
                          {entry.installedCount > 0 ? (isZh ? `（已安装 ${entry.installedCount} 个）` : ` (${entry.installedCount} installed)`) : ''}
                          {entry.hasManifest ? t(' · 已托管', ' · managed') : ''}
                        </span>
                        {entry.id === 'global-shared' && entry.agentStatuses && entry.agentStatuses.length > 0 && (
                          <div className="ms-skill-agent-badges" data-testid="orca-skill-install-agent-badges">
                            {entry.agentStatuses.map((ag) => {
                              const badge = formatAgentStatusBadge(ag, isZh)
                              return (
                                <span
                                  key={ag.agentId}
                                  className={`ms-skill-agent-badge ${badge.tone}`}
                                  data-testid={`orca-skill-agent-badge-${ag.agentId}`}
                                >
                                  {badge.text}
                                </span>
                              )
                            })}
                          </div>
                        )}
                      </label>
                    )
                  })}
                </div>
                {hasLegacyUnmigrated && (
                  <p className="orca-field-hint" data-testid="orca-skill-install-migration-hint">
                    {t(
                      '检测到旧版未修改实文件：同步时将先原子备份至 ~/.agents/.matt-deck-backups/<时间戳>/，再替换为相对软链（本地改过的文件保持冲突待确认）。',
                      'Legacy unmodified copies detected: syncing backs them up atomically to ~/.agents/.matt-deck-backups/<timestamp>/ before creating relative symlinks.',
                    )}
                  </p>
                )}
                {workspaceHint && <p className="orca-field-hint">{workspaceHint}</p>}
              </div>

              <div className="orca-field">
                <span className="orca-field-label">{t('技能', 'Skills')}</span>
                {pending.length === 0 ? (
                  <span className="orca-field-hint">{t('所有技能都已安装且是最新。', 'Every skill is installed and up to date.')}</span>
                ) : (
                  <>
                    <label className="orca-check">
                      <input
                        type="checkbox"
                        data-testid="orca-skill-install-all"
                        checked={allPendingSelected}
                        onChange={toggleAll}
                      />
                      {isZh ? `全部待安装、待更新或待同步技能（${pending.length}）` : `All missing, outdated, or unsynced skills (${pending.length})`}
                    </label>
                    <div className="orca-chip-grid" data-testid="orca-skill-install-skills">
                      {pending.map((name) => {
                        const row = byName.get(name)
                        return (
                          <label key={name} className={`orca-chip${selected.has(name) ? ' is-selected' : ''}`} data-status={row?.status}>
                            <input type="checkbox" checked={selected.has(name)} onChange={() => toggleSkill(name)} />
                            {name}
                            {row?.status === 'outdated' && <span className="orca-chip-tag">{t('待更新', 'update')}</span>}
                            {row?.status === 'ready' && row?.needsSync && <span className="orca-chip-tag">{t('补软链', 'link')}</span>}
                          </label>
                        )
                      })}
                    </div>
                  </>
                )}
              </div>

              {decisions}

              <div className="orca-subview-actions">
                <button type="button" className="ms-btn" data-testid="orca-skill-install-cancel" onClick={() => close(false)}>
                  {t('收起', 'Close')}
                </button>
                <button
                  type="button"
                  className="ms-btn is-primary"
                  data-testid="orca-skill-install-start"
                  disabled={!target || selectedNames.length === 0}
                  onClick={() => void installPending()}
                >
                  {primaryActionLabel}
                </button>
              </div>
            </>
          )}

          {phase === 'confirm' && confirmItem && (
            <div
              className="orca-confirm-strip"
              role="alertdialog"
              aria-labelledby="orca-skill-install-confirm-title"
              aria-describedby="orca-skill-install-confirm-desc"
              data-testid="orca-skill-install-confirm"
              data-skill={confirmItem.name}
            >
              <div className="orca-confirm-title" id="orca-skill-install-confirm-title">
                {isZh ? `覆盖技能「${confirmItem.name}」？` : `Overwrite skill "${confirmItem.name}"?`}
                <code className="orca-path">{confirmItem.path ?? `${target?.path ?? ''}/${confirmItem.name}`}</code>
              </div>
              <p className="orca-confirm-desc" id="orca-skill-install-confirm-desc">
                {isZh
                  ? `目标目录里的这一份与随包版本不同，有 ${confirmItem.diffCount} 处差异${confirmItem.diffCount > confirmItem.diffFiles.length ? `（最多显示 ${confirmItem.diffFiles.length} 处）` : ''}：`
                  : `The copy in the target differs from the bundled one in ${confirmItem.diffCount} place(s)${confirmItem.diffCount > confirmItem.diffFiles.length ? ` (at most ${confirmItem.diffFiles.length} shown)` : ''}:`}
              </p>
              {confirmItem.diffFiles.length > 0 && (
                <ul className="orca-confirm-diff" data-testid="orca-skill-install-confirm-diff">
                  {confirmItem.diffFiles.map((rel) => (
                    <li key={rel}><code className="orca-path">{rel}</code></li>
                  ))}
                </ul>
              )}
              <p className="orca-confirm-desc orca-confirm-warn">
                {t('覆盖后本地修改会丢失，且无法撤销。', 'Overwriting discards the local changes; this cannot be undone.')}
              </p>
              <div className="orca-subview-actions">
                <button
                  ref={cancelConfirmRef}
                  type="button"
                  className="ms-btn"
                  data-testid="orca-skill-install-confirm-cancel"
                  onClick={() => {
                    setConfirmFor(null)
                    setPhase('pick')
                  }}
                >
                  {t('取消', 'Cancel')}
                </button>
                <button
                  type="button"
                  className="ms-btn is-danger"
                  data-testid="orca-skill-install-confirm-ok"
                  onClick={() => void confirmOverwrite()}
                >
                  {t('覆盖并替换', 'Overwrite and replace')}
                </button>
              </div>
            </div>
          )}

          {phase === 'installing' && (
            <p className="orca-field-hint" role="status" data-testid="orca-skill-install-busy">
              {t('正在复制技能文件…', 'Copying skill files…')}
            </p>
          )}

          {phase === 'report' && report && (
            <div className="orca-report" role="status" data-testid="orca-skill-install-report">
              {report.copiedSkills.length > 0 && (
                <div className="orca-report-line is-ok" data-testid="orca-skill-install-report-copied">
                  {isZh ? `已复制 ${report.copiedSkills.length} 个技能（${report.copiedFiles} 个文件）` : `Copied ${report.copiedSkills.length} skill(s) (${report.copiedFiles} files)`}
                  <span className="orca-report-names">{joinNames(report.copiedSkills, isZh, false)}</span>
                </div>
              )}
              {report.updatedSkills.length > 0 && (
                <div className="orca-report-line is-ok" data-testid="orca-skill-install-report-updated">
                  {isZh ? `已更新 ${report.updatedSkills.length} 个技能` : `Updated ${report.updatedSkills.length} skill(s)`}
                  <span className="orca-report-names">{joinNames(report.updatedSkills, isZh, false)}</span>
                </div>
              )}
              {report.overwrittenSkills.length > 0 && (
                <div className="orca-report-line is-ok" data-testid="orca-skill-install-report-overwritten">
                  {isZh ? `已覆盖 ${report.overwrittenSkills.length} 个技能` : `Overwrote ${report.overwrittenSkills.length} skill(s)`}
                  <span className="orca-report-names">{joinNames(report.overwrittenSkills, isZh, false)}</span>
                </div>
              )}
              {report.skippedSkills.length > 0 && (
                <div className="orca-report-line is-skip" data-testid="orca-skill-install-report-skipped">
                  {isZh ? `跳过 ${report.skippedSkills.length} 个（已是最新）：` : `Skipped ${report.skippedSkills.length} (already current): `}
                  {joinNames(report.skippedSkills, isZh, false)}
                </div>
              )}
              {report.symlinkBlockedSkills.length > 0 && (
                <div className="orca-report-line is-skip" data-testid="orca-skill-install-report-blocked">
                  {isZh ? `检测到符号链接，安全起见已跳过 ${report.symlinkBlockedSkills.length} 个：` : `Skipped ${report.symlinkBlockedSkills.length} for safety (symbolic link): `}
                  {joinNames(report.symlinkBlockedSkills, isZh, false)}
                </div>
              )}
              {report.conflictSkills.filter((name) => !kept.has(name)).length > 0 && (
                <div className="orca-report-line is-skip" data-testid="orca-skill-install-report-conflicts">
                  {isZh ? `${report.conflictSkills.length} 个本地已修改，已保留本地（见下方处理）：` : `${report.conflictSkills.length} locally modified, kept as they are (decide below): `}
                  {joinNames(report.conflictSkills, isZh, false)}
                </div>
              )}
              {report.failed.map((entry) => (
                <div key={entry.skill} className="orca-report-line is-fail" data-testid="orca-skill-install-report-failed">
                  {isZh ? `失败：${entry.skill} — ` : `Failed: ${entry.skill} — `}{entry.reason}
                </div>
              ))}
              <div className="orca-report-line">
                {t('真源目录：', 'Canonical dir: ')}<code className="ms-path-code">{renderPathWithWbr(report.targetDir)}</code>
              </div>
              {report.syncedAgents && report.syncedAgents.length > 0 && (
                <div className="orca-report-line is-ok" data-testid="orca-skill-install-report-synced">
                  {t('已同步 Agent：', 'Synced agents: ')}
                  {report.syncedAgents.map((ag) => (
                    <span key={ag.agentId} className="orca-report-names">
                      {ag.strategy === 'symlink'
                        ? (isZh
                            ? `${ag.agentId}（新建链 ${ag.linkedSkills.length} / 迁移 ${ag.migratedSkills.length} / 跳过 ${ag.skippedSkills.length}${ag.conflictSkills.length > 0 ? ` / 冲突 ${ag.conflictSkills.length}` : ''}）`
                            : `${ag.agentId} (linked ${ag.linkedSkills.length}, migrated ${ag.migratedSkills.length}, skipped ${ag.skippedSkills.length}${ag.conflictSkills.length > 0 ? `, conflict ${ag.conflictSkills.length}` : ''})`)
                        : ag.strategy === 'reads-canonical'
                          ? `${ag.agentId} (${t('直读共享目录', 'reads shared')})`
                          : `${ag.agentId} (${t('需手动配置', 'manual config')})`}
                    </span>
                  ))}
                </div>
              )}
              {report.backupDir && (
                <div className="orca-report-line" data-testid="orca-skill-install-report-backup">
                  {t('迁移备份：', 'Migration backup: ')}
                  <code className="ms-path-code">{renderPathWithWbr(report.backupDir)}</code>
                </div>
              )}
              {(() => {
                const syncedActions = countReportSyncedActions(report)
                const written = report.copiedSkills.length + report.updatedSkills.length + report.overwrittenSkills.length
                const touched = written + syncedActions
                const remainingConflicts = report.conflictSkills.filter((name) => !kept.has(name)).length
                return (
                  <>
                    {touched > 0 ? (
                      <div className="orca-report-line is-ok" data-testid="orca-skill-install-post-guidance">
                        {report.copiedSkills.length > 0
                          ? (isZh
                              ? `已安装 ${report.copiedSkills.length} 个技能${report.updatedSkills.length > 0 ? `（更新 ${report.updatedSkills.length} 个）` : ''}${syncedActions > 0 ? `，并同步 ${syncedActions} 项 Agent 软链/迁移` : ''}。请新开对话或重启当前智能体会话以加载新技能。`
                              : `Installed ${report.copiedSkills.length} skill(s)${report.updatedSkills.length > 0 ? ` (updated ${report.updatedSkills.length})` : ''}${syncedActions > 0 ? ` and synced ${syncedActions} agent link(s)` : ''}. Start a new conversation or restart your agent session to load them.`)
                          : (isZh
                              ? `已同步 ${syncedActions > 0 ? `${syncedActions} 项 Agent 软链/迁移` : `${written} 个技能`}。请新开对话或重启当前智能体会话以加载新技能。`
                              : `Synced ${syncedActions > 0 ? `${syncedActions} agent link(s)` : `${written} skill(s)`}. Start a new conversation or restart your agent session to load them.`)}
                        {remainingConflicts > 0
                          ? (isZh
                              ? ` 另有 ${remainingConflicts} 个本地修改技能已保留，点击下方可逐个处理。`
                              : ` ${remainingConflicts} locally modified skill(s) kept; resolve below.`)
                          : ''}
                      </div>
                    ) : (
                      <p className="orca-field-hint">{t('新技能通常要新开会话才生效。', 'New skills usually need a new session to take effect.')}</p>
                    )}
                    {decisions}
                    <div className="orca-subview-actions">
                      <button
                        type="button"
                        className="ms-btn"
                        data-testid="orca-skill-install-back"
                        onClick={() => setPhase('pick')}
                      >
                        {t('返回', 'Back')}
                      </button>
                      {touched > 0 && (
                        <button
                          type="button"
                          className="ms-btn"
                          data-testid="orca-skill-install-new-session"
                          disabled={launchingSession}
                          onClick={() => void launchNewAgentSession()}
                        >
                          <PlaySvg className="ms-icon-12" />
                          <span>{launchingSession ? t('启动中…', 'Starting…') : t('新开智能体会话', 'New Agent Session')}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="ms-btn is-primary"
                        data-testid="orca-skill-install-done"
                        onClick={() => {
                          flashToast(
                            report.failed.length > 0
                              ? (isZh ? `技能同步完成，${report.failed.length} 个失败` : `Skills synced, ${report.failed.length} failed`)
                              : touched > 0
                                ? (written > 0
                                    ? (isZh ? `已处理 ${written} 个技能` : `Updated ${written} skill(s)`)
                                    : (isZh ? `已同步 ${syncedActions} 项 Agent 软链` : `Synced ${syncedActions} agent link(s)`))
                                : (isZh ? '没有技能需要安装' : 'Nothing to install'),
                            report.failed.length > 0 ? 'danger' : touched > 0 ? 'success' : 'info',
                          )
                          close(touched > 0)
                        }}
                      >
                        {t('完成', 'Done')}
                      </button>
                    </div>
                  </>
                )
              })()}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default SkillInstallBar
