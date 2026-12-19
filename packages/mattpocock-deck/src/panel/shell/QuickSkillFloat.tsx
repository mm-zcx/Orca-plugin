/**
 * src/panel/shell/QuickSkillFloat.tsx —— 27 技能真轻浮层（FS-05，含 #69 微调 3）
 *
 * 硬约束：
 *   - 绝不遮蔽底层工作台：挂载在 `.ms-shell` 顶层浮层位（`position: absolute; top: 40px; z-index: 50;`），
 *     底层 `.orca-tab-host` 绝不 `hidden`；320–379px 左右留 6px 露底、限高 `min(380px, calc(100% - 56px))`；
 *   - 单一真源：从 `src/shared/matt-skills.ts` (`SKILLS`) 列出全部 27 个随包技能，配双语简介 (`tr('skilldesc.<name>')`)；
 *   - 40px 单行搜索头 + 32px 单行技能项 + Lucide `book-open` 原地展开 3 层双语 `SkillDetailReader`（退栈保留搜索与滚动位）+ 28px 底栏「技能同步」入口；
 *   - 完整键盘交互：`ArrowUp` / `ArrowDown` / `Home` / `End` / `Enter` 快发 / `Shift+Enter` 编辑派发 / `ArrowRight` 原地看文档 / `Esc` 逐层退栈或关闭。
 */

import * as React from 'react'

import { SKILLS, type MattSkillImportance } from '../../shared/matt-skills.js'
import { SKILL_DETAIL_COPIED_FLASH_MS } from '../../shared/time-config/src/values.js'
import type { PanelHost } from '../bridge/PanelHost.js'
import { SkillDetailReader } from '../features/skills/SkillDetailReader.js'
import {
  copyTextSafely,
  isStaleOrAborted,
  popSkillLayer,
  pushSkillLayer,
  resolveActiveCopyPath,
  SKILL_STACK_MAX,
  updateSkillLayerById,
  workspaceSkillDocRelativePath,
  type SkillDetailLayer,
  type SkillDocPayload,
} from '../features/skills/skills-model.js'
import type { DeckApiClient } from '../rpc/DeckApiClient.js'
import { Icon } from '../shared/icons.js'
import type { LocaleCode } from '../state/shared-prefs.js'
import type { TranslateFn } from './i18n.js'
import type { DeckToastTone } from './ToastBar.js'

export interface QuickSkillEntry {
  readonly name: string
  readonly command: string
  readonly importance: MattSkillImportance
  readonly summary: string
}

/** 从 `SKILLS` 单一真源生成全部 27 条技能速选列表并按关键词过滤。 */
export function filterQuickSkills(query: string, tr: TranslateFn): QuickSkillEntry[] {
  const q = String(query || '').trim().toLowerCase()
  const out: QuickSkillEntry[] = []
  for (const item of SKILLS) {
    const command = `/${item.name}`
    const summary = tr(`skilldesc.${item.name}`)
    if (
      !q
      || item.name.toLowerCase().includes(q)
      || command.toLowerCase().includes(q)
      || summary.toLowerCase().includes(q)
    ) {
      out.push({
        name: item.name,
        command,
        importance: item.importance,
        summary,
      })
    }
  }
  return out
}

export interface QuickSkillSelectOptions {
  readonly forceConfirm?: boolean
}

export interface QuickSkillFloatProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly onSelectSkill: (skillName: string, opts?: QuickSkillSelectOptions) => void
  readonly onClose: () => void
  readonly onOpenSkillSync?: () => void
  readonly api?: DeckApiClient
  readonly host?: PanelHost
  readonly activeCwd?: string
  readonly flashToast?: (message: string, tone?: DeckToastTone) => void
  readonly initialQuery?: string
  readonly initialDoc?: string | null
  readonly missingSkillCount?: number
}

export function QuickSkillFloat({
  locale,
  tr,
  onSelectSkill,
  onClose,
  onOpenSkillSync,
  api,
  host,
  activeCwd = '',
  flashToast,
  initialQuery = '',
  initialDoc = null,
  missingSkillCount = 0,
}: QuickSkillFloatProps): React.ReactElement {
  const isZh = locale !== 'en'
  const tk = (key: string, zh: string, en: string): string => (tr ? tr(key) : isZh ? zh : en)

  const [query, setQuery] = React.useState(initialQuery)
  const [activeIndex, setActiveIndex] = React.useState(0)
  const [stack, setStack] = React.useState<SkillDetailLayer[]>([])

  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const listRef = React.useRef<HTMLDivElement | null>(null)
  const savedScrollTopRef = React.useRef<number>(0)
  const mountedRef = React.useRef<boolean>(true)
  const stackRef = React.useRef<SkillDetailLayer[]>(stack)
  stackRef.current = stack
  const docSeqRef = React.useRef<number>(0)
  const layerSeqRef = React.useRef<number>(0)
  const docCacheRef = React.useRef<Map<string, SkillDocPayload>>(new Map())
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const activeCwdRef = React.useRef<string>(activeCwd)
  activeCwdRef.current = activeCwd

  const filtered = React.useMemo(() => filterQuickSkills(query, tr), [query, tr])
  const activeLayer = stack.length > 0 ? stack[stack.length - 1] : null
  const isReading = activeLayer !== null

  const clearCopyTimer = React.useCallback((): void => {
    if (copyTimerRef.current !== null) {
      globalThis.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
  }, [])

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearCopyTimer()
      api?.abortDomain('quick-skill-read-doc')
    }
  }, [api, clearCopyTimer])

  React.useEffect(() => {
    setQuery(initialQuery)
  }, [initialQuery])

  React.useEffect(() => {
    setActiveIndex(0)
  }, [query])

  // 初次打开或从阅读态退回列表态时，恢复列表滚动位并还焦搜索框。
  React.useEffect(() => {
    if (!isReading) {
      if (listRef.current && savedScrollTopRef.current > 0) {
        listRef.current.scrollTop = savedScrollTopRef.current
      }
      inputRef.current?.focus()
    }
  }, [isReading])

  const fetchSkillDoc = React.useCallback(
    async (layerId: number, skillName: string, reqCwd: string): Promise<void> => {
      if (!api) {
        setStack((prev) =>
          updateSkillLayerById(prev, layerId, (cur) => ({
            ...cur,
            phase: 'error',
            errorMessage: tr('sd.fail'),
          })),
        )
        return
      }
      const seq = ++docSeqRef.current
      const epoch = api.getSwitchEpoch()
      const res = await api.call(
        'deck.skills.readDoc',
        {
          skillName,
          ...(reqCwd ? { cwd: reqCwd } : {}),
          lang: 'both',
        },
        {
          epoch,
          workspaceScoped: Boolean(reqCwd),
          domain: 'quick-skill-read-doc',
          abortPreviousInDomain: true,
        },
      )
      if (!mountedRef.current || reqCwd !== activeCwdRef.current || seq !== docSeqRef.current) return
      if (isStaleOrAborted(res)) return

      if (!res.ok) {
        setStack((prev) =>
          updateSkillLayerById(prev, layerId, (cur) => ({
            ...cur,
            phase: 'error',
            errorMessage: res.error.message,
          })),
        )
        return
      }

      const en = typeof res.data.en === 'string' && res.data.en.trim() ? res.data.en : null
      const zh = typeof res.data.zh === 'string' && res.data.zh.trim() ? res.data.zh : null
      const docPath = typeof res.data.path === 'string' && res.data.path.trim() ? res.data.path.trim() : null
      const pathZh = typeof res.data.pathZh === 'string' && res.data.pathZh.trim() ? res.data.pathZh.trim() : null

      if (!en && !zh) {
        setStack((prev) =>
          updateSkillLayerById(prev, layerId, (cur) => ({
            ...cur,
            phase: 'error',
            errorMessage: tr('sd.fail'),
          })),
        )
        return
      }

      const payload: SkillDocPayload = { skillName, en, zh, path: docPath, pathZh }
      docCacheRef.current.set(`${reqCwd}::${skillName}`, payload)

      setStack((prev) =>
        updateSkillLayerById(prev, layerId, (cur) => ({
          ...cur,
          phase: 'ready',
          bodyLang: locale === 'zh' && zh ? 'zh' : (en ? 'en' : 'zh'),
          en,
          zh,
          path: docPath,
          pathZh,
          errorMessage: null,
        })),
      )
    },
    [api, locale, tr],
  )

  const openSkillDoc = React.useCallback(
    (skillName: string): void => {
      const cleanName = String(skillName || '').trim()
      if (!cleanName) return

      const currentStack = stackRef.current
      if (currentStack.length === 0 && listRef.current) {
        savedScrollTopRef.current = listRef.current.scrollTop
      }
      const top = currentStack[currentStack.length - 1]
      if (top && top.skillName === cleanName && top.phase !== 'error') {
        return
      }

      const reqCwd = activeCwdRef.current
      const layerId = ++layerSeqRef.current
      const cached = docCacheRef.current.get(`${reqCwd}::${cleanName}`)

      if (cached) {
        const readyLayer: SkillDetailLayer = {
          layerId,
          skillName: cleanName,
          phase: 'ready',
          bodyLang: locale === 'zh' && cached.zh ? 'zh' : (cached.en ? 'en' : 'zh'),
          en: cached.en,
          zh: cached.zh,
          path: cached.path,
          pathZh: cached.pathZh,
          errorMessage: null,
          copied: false,
        }
        setStack((prev) => pushSkillLayer(prev, readyLayer, SKILL_STACK_MAX))
        return
      }

      const loadingLayer: SkillDetailLayer = {
        layerId,
        skillName: cleanName,
        phase: 'loading',
        bodyLang: locale === 'zh' ? 'zh' : 'en',
        en: null,
        zh: null,
        path: null,
        pathZh: null,
        errorMessage: null,
        copied: false,
      }
      setStack((prev) => pushSkillLayer(prev, loadingLayer, SKILL_STACK_MAX))
      void fetchSkillDoc(layerId, cleanName, reqCwd)
    },
    [fetchSkillDoc, locale],
  )

  React.useEffect(() => {
    if (initialDoc) {
      openSkillDoc(initialDoc)
    }
  }, [initialDoc, openSkillDoc])

  const closeTopLayer = React.useCallback((): void => {
    clearCopyTimer()
    docSeqRef.current += 1
    api?.abortDomain('quick-skill-read-doc')
    setStack((prev) => popSkillLayer(prev))
  }, [api, clearCopyTimer])

  const retryActiveLayer = React.useCallback((): void => {
    const top = stackRef.current[stackRef.current.length - 1]
    if (!top) return
    const reqCwd = activeCwdRef.current
    docCacheRef.current.delete(`${reqCwd}::${top.skillName}`)
    setStack((prev) =>
      updateSkillLayerById(prev, top.layerId, (cur) => ({
        ...cur,
        phase: 'loading',
        errorMessage: null,
        copied: false,
      })),
    )
    void fetchSkillDoc(top.layerId, top.skillName, reqCwd)
  }, [fetchSkillDoc])

  const toggleBodyLang = React.useCallback((): void => {
    const top = stackRef.current[stackRef.current.length - 1]
    if (!top || top.phase !== 'ready' || !top.zh || !top.en) return
    clearCopyTimer()
    setStack((prev) =>
      updateSkillLayerById(prev, top.layerId, (cur) => ({
        ...cur,
        bodyLang: cur.bodyLang === 'en' ? 'zh' : 'en',
        copied: false,
      })),
    )
  }, [clearCopyTimer])

  const copyActivePath = React.useCallback(async (): Promise<void> => {
    const top = stackRef.current[stackRef.current.length - 1]
    const targetPath = resolveActiveCopyPath(top ?? null)
    if (!top || !targetPath) return

    const copied = host?.copyText
      ? await host.copyText(targetPath)
      : (await copyTextSafely(targetPath)).copied
    if (!mountedRef.current) return

    clearCopyTimer()
    setStack((prev) =>
      updateSkillLayerById(prev, top.layerId, (cur) => ({
        ...cur,
        copied: true,
      })),
    )
    copyTimerRef.current = globalThis.setTimeout(() => {
      copyTimerRef.current = null
      if (!mountedRef.current) return
      setStack((prev) =>
        updateSkillLayerById(prev, top.layerId, (cur) => ({
          ...cur,
          copied: false,
        })),
      )
    }, SKILL_DETAIL_COPIED_FLASH_MS)

    if (copied) {
      flashToast?.(tr('sd.copied'))
    } else {
      flashToast?.(isZh ? `路径：${targetPath}` : `Path: ${targetPath}`, 'warning')
    }
  }, [clearCopyTimer, flashToast, host, isZh, tr])

  const safeIndex = filtered.length > 0 ? Math.min(activeIndex, filtered.length - 1) : -1
  const activeItem = safeIndex >= 0 ? filtered[safeIndex] : null

  const scrollActiveIntoView = React.useCallback((index: number) => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-skill-index="${index}"]`)
    if (row && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'nearest' })
    }
  }, [])

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLElement>) => {
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      if (stackRef.current.length > 0) {
        closeTopLayer()
      } else {
        onClose()
      }
      return
    }
    if (isReading || filtered.length === 0) return
    if (ev.key === 'ArrowDown') {
      ev.preventDefault()
      const next = (safeIndex + 1) % filtered.length
      setActiveIndex(next)
      scrollActiveIntoView(next)
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault()
      const next = (safeIndex - 1 + filtered.length) % filtered.length
      setActiveIndex(next)
      scrollActiveIntoView(next)
    } else if (ev.key === 'Home') {
      ev.preventDefault()
      setActiveIndex(0)
      scrollActiveIntoView(0)
    } else if (ev.key === 'End') {
      ev.preventDefault()
      const last = filtered.length - 1
      setActiveIndex(last)
      scrollActiveIntoView(last)
    } else if (ev.key === 'ArrowRight' && activeItem) {
      const input = inputRef.current
      const atEndNoSel = !input
        || (input.selectionStart === input.value.length && input.selectionEnd === input.value.length)
      if (atEndNoSel) {
        ev.preventDefault()
        openSkillDoc(activeItem.name)
      }
    } else if (ev.key === 'Enter' && activeItem) {
      ev.preventDefault()
      onSelectSkill(activeItem.name, { forceConfirm: ev.shiftKey })
    }
  }

  const workspaceRelativeDocPath = activeLayer
    ? workspaceSkillDocRelativePath(activeCwd, resolveActiveCopyPath(activeLayer))
    : null

  return (
    <section
      className={`ms-quick-skill-float${isReading ? ' is-reading' : ''}`}
      role="dialog"
      aria-label={isZh ? '快捷技能浮层' : 'Quick Skill Float'}
      data-testid="quick-skill-float"
      data-mode={isReading ? 'reading' : 'list'}
      onKeyDown={handleKeyDown}
    >
      {isReading && activeLayer ? (
        <SkillDetailReader
          layer={activeLayer}
          stackDepth={stack.length}
          locale={locale}
          tr={tr}
          inFloat
          onClose={closeTopLayer}
          onCloseFloat={onClose}
          onRetry={retryActiveLayer}
          onToggleLang={toggleBodyLang}
          onCopyPath={() => void copyActivePath()}
          onOpenInEditor={workspaceRelativeDocPath && host
            ? () => {
                host.openFile(workspaceRelativeDocPath)
              }
            : undefined}
          onTrigger={(skillName) => onSelectSkill(skillName)}
          onOpenSkill={openSkillDoc}
          onOpenExternalUrl={host ? (url) => { host.openExternal(url) } : undefined}
        />
      ) : (
        <>
          <div className="ms-quick-skill-header">
            <input
              ref={inputRef}
              type="text"
              className="ms-path-input ms-quick-skill-input"
              data-testid="quick-skill-filter-input"
              role="combobox"
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls="ms-quick-skill-listbox"
              aria-activedescendant={activeItem ? `ms-quick-skill-opt-${activeItem.name}` : undefined}
              aria-label={isZh ? '筛选技能名称或简介' : 'Filter skills by name or summary'}
              placeholder={isZh ? '搜索 27 个技能，Enter 快发…' : 'Search 27 skills, Enter to run…'}
              value={query}
              onChange={(ev) => setQuery(ev.target.value)}
            />
            <span className="ms-quick-skill-count" data-testid="quick-skill-count">
              {filtered.length}/{SKILLS.length}
            </span>
            <button
              type="button"
              className="ms-btn is-ghost is-icon is-sm"
              data-testid="quick-skill-close-btn"
              aria-label={tk('shell.quickSkill.close', '关闭', 'Close')}
              title={tk('shell.quickSkill.closeTitle', '关闭 (Esc)', 'Close (Esc)')}
              onClick={onClose}
            >
              <Icon name="x" />
            </button>
          </div>

          {filtered.length === 0 ? (
            <div className="ms-quick-skill-empty" data-testid="quick-skill-empty">
              <p className="ms-muted-text">{tr('sd.emptyFilter')}</p>
              <button
                type="button"
                className="ms-btn is-sm"
                data-testid="quick-skill-reset-btn"
                onClick={() => setQuery('')}
              >
                {tr('sd.resetFilter')}
              </button>
            </div>
          ) : (
            <div
              ref={listRef}
              id="ms-quick-skill-listbox"
              className="ms-quick-skill-list"
              role="listbox"
              aria-label={isZh ? '内置技能列表' : 'Bundled skills'}
              data-testid="quick-skill-list"
            >
              {filtered.map((item, idx) => {
                const isActive = idx === safeIndex
                return (
                  <div
                    key={item.name}
                    id={`ms-quick-skill-opt-${item.name}`}
                    role="option"
                    aria-selected={isActive}
                    className={`ms-quick-skill-item${isActive ? ' is-active' : ''}`}
                    data-testid={`quick-skill-item-${item.name}`}
                    data-skill-name={item.name}
                    data-skill-index={String(idx)}
                    data-importance={item.importance}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={(ev) => onSelectSkill(item.name, { forceConfirm: ev.shiftKey })}
                  >
                    <span className="ms-skills-dot" data-importance={item.importance} aria-hidden="true" />
                    <span className="ms-quick-skill-cmd">{item.command}</span>
                    <span className="ms-quick-skill-desc" title={item.summary}>
                      {item.summary}
                    </span>
                    <button
                      type="button"
                      className="ms-btn is-ghost is-icon is-sm ms-quick-skill-doc-btn"
                      data-testid={`quick-skill-doc-${item.name}`}
                      aria-label={isZh ? `查看 /${item.name} 双语文档` : `Read /${item.name} documentation`}
                      title={isZh ? '查看双语文档 (→)' : 'Read docs (→)'}
                      onClick={(ev) => {
                        ev.stopPropagation()
                        openSkillDoc(item.name)
                      }}
                    >
                      <Icon name="book-open" size={14} />
                    </button>
                  </div>
                )
              })}
            </div>
          )}

          <div className="ms-quick-skill-footer" data-testid="quick-skill-footer">
            <span className="ms-quick-skill-footer-hint">
              {missingSkillCount > 0
                ? (isZh ? `有 ${missingSkillCount} 项未同步` : `${missingSkillCount} skills not synced`)
                : (isZh ? 'Enter 快发 · Shift 编辑 · → 文档' : 'Enter run · Shift edit · → docs')}
            </span>
            {onOpenSkillSync && (
              <button
                type="button"
                className="ms-btn is-ghost is-sm ms-quick-skill-sync-link"
                data-testid="quick-skill-open-sync-btn"
                onClick={() => {
                  onClose()
                  onOpenSkillSync()
                }}
              >
                {isZh ? '技能同步' : 'Skill Sync'}
              </button>
            )}
          </div>
        </>
      )}
    </section>
  )
}
