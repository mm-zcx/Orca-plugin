/**
 * src/panel/shared/SplitDispatchButton.tsx —— Split Control `[▶ primary][▾]` 与 `#dropdown-layer` 钳制菜单（Spec §7.5 #3）
 *
 * 硬约束：
 *   - 两个物理独立的 `<button>`：`[▶ primary]` 与 `[▾]`，`gap: 0`（2-12d 两段相连），两段都 `28px` 高、`[▾]` 宽 `28px`；
 *   - `<= 359px` 容器宽度自动切换 `<= 4` 字短文案（纯 CSS `@container ms-shell`，零 JS 测量）；
 *   - 单击主按钮直接 Quick Dispatch（零弹窗）；`Shift+Click` 或右键主按钮直接进入 Confirm Dispatch；
 *   - `[▾]` 通过 Portal 挂载到顶层 `#dropdown-layer`（`position: fixed`，6px 视口留白动态钳制，空间不足向上翻转）；
 *   - 完整键盘交互：`Tab` 主按钮 → `[▾]`，`Enter`/`Space`/`ArrowDown` 打开，`ArrowUp`/`ArrowDown`/`Home`/`End` 移动，`Esc` 关闭并归还焦点至 `[▾]`。
 */
import * as React from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icons.js'
import type {
  AgentEffectiveSource,
  DeliveryModeSetting,
  InstalledAgentInfo,
  WorkRouteState,
  WorkspaceDispatchOverride,
} from '../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import {
  nextCopySuffixForTicket,
  normalizeTicketWorktreeNumber,
  worktreeConcurrencyLevel,
} from '../../shared/ticket-worktree.js'
import type { DeliverWorktreeMeta } from '../shell/feature-props.js'
import type { LocaleCode } from '../state/shared-prefs.js'
import { ChevronDownSvg, ChevronRightSvg, PlaySvg, formatAgentOptionLabel } from './AgentSelector.js'

const MAX_INLINE_DISPATCH_AGENTS = 5

export interface RectLike {
  readonly top: number
  readonly bottom: number
  readonly left: number
  readonly right: number
  readonly width: number
  readonly height: number
}

export interface ViewportSize {
  readonly width: number
  readonly height: number
}

export interface DropdownCoords {
  readonly top: number
  readonly left: number
  readonly flipped: boolean
}

export const DROPDOWN_VIEWPORT_PAD = 6
export const DROPDOWN_OFFSET = 4

/** 纯函数视口钳制坐标计算（Spec §7.5 #3）：6px 留白，下方空间不足时自动向上翻转。 */
export function clampDropdownPosition(
  anchor: RectLike,
  menu: { readonly width: number; readonly height: number },
  viewport: ViewportSize,
  pad: number = DROPDOWN_VIEWPORT_PAD,
): DropdownCoords {
  const maxLeft = Math.max(pad, viewport.width - menu.width - pad)
  const rawLeft = anchor.right - menu.width
  const left = Math.min(maxLeft, Math.max(pad, rawLeft))

  const belowTop = anchor.bottom + DROPDOWN_OFFSET
  const fitsBelow = belowTop + menu.height <= viewport.height - pad
  const aboveTop = anchor.top - menu.height - DROPDOWN_OFFSET
  const fitsAbove = aboveTop >= pad

  let top: number
  let flipped = false
  if (fitsBelow) {
    top = belowTop
  } else if (fitsAbove) {
    top = aboveTop
    flipped = true
  } else {
    const spaceBelow = viewport.height - pad - belowTop
    const spaceAbove = anchor.top - DROPDOWN_OFFSET - pad
    flipped = spaceAbove > spaceBelow
    const maxTop = Math.max(pad, viewport.height - menu.height - pad)
    top = Math.min(maxTop, Math.max(pad, flipped ? aboveTop : belowTop))
  }

  return { top: Math.round(top), left: Math.round(left), flipped }
}

const ZH_SHORT_LABELS: Readonly<Record<string, string>> = {
  推进工单: '推进',
  推进规格: '推进',
  推进地图: '推进',
  分诊讨论: '分诊',
  故障排查: '排查',
  接手确认: '接手',
  补充信息: '补充',
  核对完成: '核对',
  核对收尾: '核对',
  调研推进: '调研',
  原型验证: '原型',
  查看终端: '查看',
  继续处理: '继续',
  拆票: '拆票',
}

const EN_SHORT_LABELS: Readonly<Record<string, string>> = {
  Implement: 'Run',
  Advance: 'Run',
  'Execute Spec': 'Run',
  'Advance Map': 'Run',
  Diagnose: 'Triage',
  Discuss: 'Triage',
  'Fix Bug': 'Fix',
  'Take over': 'Claim',
  Supplement: 'Info',
  'Verify & Complete': 'Verify',
  'Complete Map': 'Verify',
  Research: 'Study',
  Prototype: 'Proto',
  'View Terminal': 'View',
  Continue: 'Next',
  Split: 'Split',
}

/** `<= 359px` 窄栏下主按钮短文案（中文 `<= 4` 汉字，英文紧凑词）。 */
export function shortActionLabel(label: string, locale: LocaleCode): string {
  const clean = label.trim()
  if (locale === 'en') {
    return EN_SHORT_LABELS[clean] ?? (clean.length <= 6 ? clean : clean.slice(0, 6))
  }
  return ZH_SHORT_LABELS[clean] ?? (clean.length <= 4 ? clean : clean.slice(0, 2))
}

export interface SplitDispatchExtraItem {
  readonly id: string
  readonly label: string
  readonly testId?: string
  readonly disabled?: boolean
  readonly onClick: () => void
}

export interface SplitDispatchButtonProps {
  readonly label: string
  readonly locale: LocaleCode
  readonly primaryTestId?: string
  readonly caretTestId?: string
  readonly menuTestId?: string
  readonly promptTemplate?: string
  readonly disabled?: boolean
  readonly title?: string
  readonly busy?: boolean
  /** `outline` renders both segments as the bordered secondary variant (2-12d); default `primary`. */
  readonly variant?: 'primary' | 'outline'
  readonly hasDraft?: boolean
  readonly liveState?: WorkRouteState | null
  readonly ticketKey?: string
  readonly worktreeMeta?: DeliverWorktreeMeta | null
  readonly workspaceOverride?: WorkspaceDispatchOverride | null
  readonly installedAgents?: readonly InstalledAgentInfo[]
  readonly defaultAgent?: string
  readonly effectiveAgent?: string
  readonly effectiveSource?: AgentEffectiveSource
  readonly extraItems?: readonly SplitDispatchExtraItem[]
  readonly onQuickDispatch: () => void
  readonly onForceNewTerminal: () => void
  readonly onConfirmDispatch: () => void
  readonly onDispatchWithAgent?: (agent: string) => void
  readonly onTicketWorktree?: (opts?: { createCopy?: boolean }) => void
  readonly onSaveWorkspaceOverride?: (patch: Partial<WorkspaceDispatchOverride>) => void | Promise<void>
  readonly onResetWorkspaceOverride?: () => void | Promise<void>
}

interface MenuEntry {
  readonly id: string
  readonly label: string
  readonly subtitle?: string
  readonly subtitleTone?: 'muted' | 'warning'
  readonly testId?: string
  readonly title?: string
  readonly checked?: boolean
  /** Open state of a submenu this entry toggles; renders a chevron and `aria-expanded` instead of a text glyph. */
  readonly expandsSubmenu?: boolean
  readonly disabled?: boolean
  readonly separatorBefore?: boolean
  readonly sectionHeader?: string
  readonly chevron?: 'right' | 'down'
  readonly indent?: boolean
  readonly onSelect: () => void
}

export function SplitDispatchButton({
  label,
  locale,
  primaryTestId,
  caretTestId,
  menuTestId,
  promptTemplate,
  disabled = false,
  title,
  busy = false,
  variant = 'primary',
  hasDraft = false,
  liveState = null,
  ticketKey,
  worktreeMeta = null,
  workspaceOverride = null,
  installedAgents = [],
  defaultAgent,
  effectiveAgent,
  effectiveSource,
  extraItems = [],
  onQuickDispatch,
  onForceNewTerminal,
  onConfirmDispatch,
  onDispatchWithAgent,
  onTicketWorktree,
  onSaveWorkspaceOverride,
  onResetWorkspaceOverride,
}: SplitDispatchButtonProps): React.ReactElement {
  const isZh = locale !== 'en'
  const [open, setOpen] = React.useState(false)
  const [copySubmenuOpen, setCopySubmenuOpen] = React.useState(false)
  const [moreAgentsOpen, setMoreAgentsOpen] = React.useState(false)
  const [coords, setCoords] = React.useState<DropdownCoords>({ top: -9999, left: -9999, flipped: false })
  const caretRef = React.useRef<HTMLButtonElement | null>(null)
  const menuRef = React.useRef<HTMLDivElement | null>(null)
  const focusFirstOnOpenRef = React.useRef(false)

  const isLiveBusy = liveState === 'working' || liveState === 'blocked'
  const isLiveIdle = liveState === 'waiting' || liveState === 'done'
  const effectiveLabel = isLiveBusy
    ? (isZh ? '查看终端' : 'View Terminal')
    : isLiveIdle
      ? (isZh ? '继续处理' : 'Continue')
      : label
  const effectiveShort = shortActionLabel(effectiveLabel, locale)

  const closeMenu = React.useCallback((restoreFocus: boolean) => {
    setOpen(false)
    setCopySubmenuOpen(false)
    setMoreAgentsOpen(false)
    if (restoreFocus) {
      caretRef.current?.focus()
    }
  }, [])

  const entries: MenuEntry[] = React.useMemo(() => {
    const items: MenuEntry[] = [
      {
        id: 'new-terminal',
        label: isZh ? '在新终端启动' : 'Launch in new terminal',
        testId: caretTestId ? `${caretTestId}-new-terminal` : undefined,
        disabled,
        onSelect: () => {
          closeMenu(false)
          onForceNewTerminal()
        },
      },
    ]

    if (onTicketWorktree) {
      const isNonGit = worktreeMeta !== null && worktreeMeta.isGitProject === false
      const normKey = ticketKey ? normalizeTicketWorktreeNumber(ticketKey) : ''
      const existingWt = !isNonGit && normKey ? worktreeMeta?.worktreesByTicket?.[normKey] : undefined
      const displayKey = ticketKey ? ticketKey.replace(/^#/, '') : normKey
      const nonGitHint = isZh ? '仅 Git 仓库支持 Ticket Worktree' : 'Ticket Worktree requires a Git repository'

      if (isNonGit) {
        items.push({
          id: 'ticket-worktree',
          label: isZh ? '在 Ticket Worktree 启动' : 'Start in Ticket Worktree',
          subtitle: nonGitHint,
          subtitleTone: 'muted',
          title: nonGitHint,
          testId: caretTestId ? `${caretTestId}-worktree` : undefined,
          disabled: true,
          onSelect: () => {},
        })
      } else if (existingWt) {
        const nextSuffix = nextCopySuffixForTicket(ticketKey ?? normKey, worktreeMeta?.existingWorktreeNames ?? [existingWt.name, existingWt.branch])
        items.push({
          id: 'ticket-worktree',
          label: isZh ? `跳转到 Worktree (#${displayKey})` : `Jump to Worktree (#${displayKey})`,
          subtitle: existingWt.branch || existingWt.name,
          subtitleTone: 'muted',
          testId: caretTestId ? `${caretTestId}-worktree` : undefined,
          disabled,
          onSelect: () => {
            closeMenu(false)
            onTicketWorktree({ createCopy: false })
          },
        })
        items.push({
          id: 'ticket-worktree-more',
          label: isZh ? '更多 Worktree 副本选项' : 'More worktree copy options',
          expandsSubmenu: copySubmenuOpen,
          testId: caretTestId ? `${caretTestId}-worktree-more` : undefined,
          disabled,
          onSelect: () => {
            setCopySubmenuOpen((prev) => !prev)
          },
        })
        if (copySubmenuOpen) {
          items.push({
            id: 'ticket-worktree-copy',
            label: isZh ? `另建副本 (${nextSuffix})` : `Create copy (${nextSuffix})`,
            testId: caretTestId ? `${caretTestId}-worktree-copy` : undefined,
            disabled,
            indent: true,
            onSelect: () => {
              closeMenu(false)
              onTicketWorktree({ createCopy: true })
            },
          })
        }
      } else {
        const concurrent = worktreeMeta?.concurrentWorktrees ?? 0
        const level = worktreeConcurrencyLevel(concurrent)
        const concurrencySub = level === 'high'
          ? (isZh ? `并行工作树较多（${concurrent} 个）` : `${concurrent} parallel worktrees`)
          : level === 'warn'
            ? (isZh ? `当前已有 ${concurrent} 个在办` : `${concurrent} active worktrees`)
            : undefined
        items.push({
          id: 'ticket-worktree',
          label: isZh ? '在 Ticket Worktree 启动' : 'Start in Ticket Worktree',
          ...(concurrencySub ? { subtitle: concurrencySub, subtitleTone: 'warning' as const } : {}),
          testId: caretTestId ? `${caretTestId}-worktree` : undefined,
          disabled,
          onSelect: () => {
            closeMenu(false)
            onTicketWorktree({ createCopy: false })
          },
        })
      }
    }

    items.push({
      id: 'confirm-dispatch',
      label: isZh ? '编辑完整提示词 / 指定目标 (Confirm Dispatch)' : 'Edit prompt / choose target (Confirm Dispatch)',
      testId: caretTestId ? `${caretTestId}-confirm` : undefined,
      disabled,
      onSelect: () => {
        closeMenu(false)
        onConfirmDispatch()
      },
    })

    // AG-04b: One-shot per-ticket Agent dispatch (never mutates global default or workspace override).
    if (onDispatchWithAgent && installedAgents.length > 0) {
      const resolvedEffective = effectiveAgent || workspaceOverride?.agent || defaultAgent || 'claude'
      const inlineAgents = installedAgents.slice(0, MAX_INLINE_DISPATCH_AGENTS)
      const overflowAgents = installedAgents.slice(MAX_INLINE_DISPATCH_AGENTS)
      inlineAgents.forEach((ag, index) => {
        items.push({
          id: `dispatch-agent-${ag.id}`,
          separatorBefore: index === 0,
          sectionHeader: index === 0
            ? (isZh ? '用指定 Agent 派发此票（不改默认）' : 'Dispatch this ticket with Agent (one-shot)')
            : undefined,
          label: formatAgentOptionLabel(ag),
          subtitle: ag.id === resolvedEffective ? (isZh ? '当前生效' : 'Active') : undefined,
          subtitleTone: 'muted',
          testId: caretTestId ? `${caretTestId}-agent-${ag.id}` : `split-dispatch-agent-${ag.id}`,
          disabled,
          onSelect: () => {
            closeMenu(false)
            onDispatchWithAgent(ag.id)
          },
        })
      })
      if (overflowAgents.length > 0) {
        items.push({
          id: 'dispatch-agent-more',
          label: isZh
            ? `更多 Agent (+${overflowAgents.length})`
            : `More agents (+${overflowAgents.length})`,
          chevron: moreAgentsOpen ? 'down' : 'right',
          testId: caretTestId ? `${caretTestId}-agent-more` : 'split-dispatch-agent-more',
          disabled,
          onSelect: () => {
            setMoreAgentsOpen((prev) => !prev)
          },
        })
        if (moreAgentsOpen) {
          overflowAgents.forEach((ag) => {
            items.push({
              id: `dispatch-agent-${ag.id}`,
              label: formatAgentOptionLabel(ag),
              subtitle: ag.id === resolvedEffective ? (isZh ? '当前生效' : 'Active') : undefined,
              subtitleTone: 'muted',
              testId: caretTestId ? `${caretTestId}-agent-${ag.id}` : `split-dispatch-agent-${ag.id}`,
              disabled,
              indent: true,
              onSelect: () => {
                closeMenu(false)
                onDispatchWithAgent(ag.id)
              },
            })
          })
        }
      }
    }

    if (onSaveWorkspaceOverride) {
      const currentMode: DeliveryModeSetting = workspaceOverride?.defaultMode ?? 'auto'
      const nextMode: DeliveryModeSetting = currentMode === 'auto'
        ? 'new-terminal'
        : currentMode === 'new-terminal'
          ? (worktreeMeta?.isGitProject === false ? 'auto' : 'ticket-worktree')
          : 'auto'
      const currentModeLabel = isZh
        ? (currentMode === 'new-terminal' ? '始终新终端' : currentMode === 'ticket-worktree' ? 'Ticket Worktree' : '自动（空闲复用）')
        : (currentMode === 'new-terminal' ? 'New terminal' : currentMode === 'ticket-worktree' ? 'Ticket Worktree' : 'Auto')
      const currentAutoFocus = workspaceOverride?.autoFocus ?? true
      items.push(
        {
          id: 'ws-mode',
          separatorBefore: true,
          label: isZh
            ? `本工作区默认：${currentModeLabel}`
            : `Workspace default: ${currentModeLabel}`,
          testId: caretTestId ? `${caretTestId}-ws-mode` : undefined,
          checked: Boolean(workspaceOverride?.defaultMode),
          onSelect: () => {
            closeMenu(false)
            void onSaveWorkspaceOverride({ defaultMode: nextMode })
          },
        },
        {
          id: 'ws-autofocus',
          label: isZh
            ? `本工作区自动切焦：${currentAutoFocus ? '开' : '关'}`
            : `Workspace auto-focus: ${currentAutoFocus ? 'On' : 'Off'}`,
          testId: caretTestId ? `${caretTestId}-ws-autofocus` : undefined,
          checked: workspaceOverride?.autoFocus !== undefined,
          onSelect: () => {
            closeMenu(false)
            void onSaveWorkspaceOverride({ autoFocus: !currentAutoFocus })
          },
        },
      )
      if (workspaceOverride && onResetWorkspaceOverride) {
        items.push({
          id: 'ws-reset',
          label: isZh ? '恢复跟随全局默认' : 'Reset workspace override',
          testId: caretTestId ? `${caretTestId}-ws-reset` : undefined,
          onSelect: () => {
            closeMenu(false)
            void onResetWorkspaceOverride()
          },
        })
      }
    } else if ((workspaceOverride || effectiveSource === 'workspace-override') && onResetWorkspaceOverride) {
      items.push({
        id: 'ws-reset',
        separatorBefore: true,
        label: isZh ? '恢复跟随全局默认' : 'Reset workspace override',
        testId: caretTestId ? `${caretTestId}-ws-reset` : undefined,
        onSelect: () => {
          closeMenu(false)
          void onResetWorkspaceOverride()
        },
      })
    }

    if (extraItems.length > 0) {
      extraItems.forEach((extra, index) => {
        items.push({
          id: extra.id,
          label: extra.label,
          testId: extra.testId,
          disabled: extra.disabled,
          separatorBefore: index === 0,
          onSelect: () => {
            closeMenu(false)
            extra.onClick()
          },
        })
      })
    }
    return items
  }, [
    caretTestId,
    closeMenu,
    copySubmenuOpen,
    defaultAgent,
    disabled,
    effectiveAgent,
    extraItems,
    installedAgents,
    isZh,
    moreAgentsOpen,
    onConfirmDispatch,
    onDispatchWithAgent,
    onForceNewTerminal,
    onResetWorkspaceOverride,
    onSaveWorkspaceOverride,
    onTicketWorktree,
    ticketKey,
    workspaceOverride,
    worktreeMeta,
  ])

  const reposition = React.useCallback(() => {
    const anchorEl = caretRef.current
    const menuEl = menuRef.current
    if (!anchorEl || !menuEl || typeof window === 'undefined') return
    const anchorRect = anchorEl.getBoundingClientRect()
    const menuRect = menuEl.getBoundingClientRect()
    const next = clampDropdownPosition(
      anchorRect,
      { width: menuRect.width || 220, height: menuRect.height || 120 },
      { width: window.innerWidth, height: window.innerHeight },
    )
    setCoords(next)
  }, [])

  React.useLayoutEffect(() => {
    if (!open) return
    reposition()
    if (focusFirstOnOpenRef.current) {
      focusFirstOnOpenRef.current = false
      const first = menuRef.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')
      first?.focus()
    }
  }, [copySubmenuOpen, moreAgentsOpen, open, reposition])

  React.useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const handlePointerDown = (ev: Event): void => {
      const target = ev.target as Node | null
      if (target && (menuRef.current?.contains(target) || caretRef.current?.contains(target))) return
      closeMenu(false)
    }
    const handleScrollOrResize = (): void => {
      closeMenu(false)
    }
    const handleDocKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        closeMenu(true)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleDocKeyDown, true)
    window.addEventListener('resize', handleScrollOrResize)
    window.addEventListener('scroll', handleScrollOrResize, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleDocKeyDown, true)
      window.removeEventListener('resize', handleScrollOrResize)
      window.removeEventListener('scroll', handleScrollOrResize, true)
    }
  }, [closeMenu, open])

  const handleCaretKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (disabled) return
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      focusFirstOnOpenRef.current = true
      setOpen((prev) => !prev || e.key === 'ArrowDown')
    } else if (e.key === 'Escape' && open) {
      e.preventDefault()
      e.stopPropagation()
      closeMenu(true)
    }
  }

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const items = menuRef.current
      ? Array.from(menuRef.current.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'))
      : []
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closeMenu(true)
      return
    }
    if (e.key === 'Tab') {
      closeMenu(false)
      return
    }
    if (items.length === 0) return
    const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      const nextIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % items.length
      items[nextIdx]?.focus()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const prevIdx = activeIdx <= 0 ? items.length - 1 : activeIdx - 1
      items[prevIdx]?.focus()
    } else if (e.key === 'Home') {
      e.preventDefault()
      items[0]?.focus()
    } else if (e.key === 'End') {
      e.preventDefault()
      items[items.length - 1]?.focus()
    }
  }

  const portalTarget = typeof document !== 'undefined'
    ? (document.getElementById('dropdown-layer') ?? document.body)
    : null

  return (
    <div
      className="ms-split-actions"
      data-split-control="true"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className={`ms-btn ${variant === 'outline' ? 'is-outline' : 'is-primary'} ms-split-primary${busy ? ' is-busy' : ''}`}
        data-testid={primaryTestId}
        data-prompt-template={promptTemplate}
        data-live-state={liveState ?? undefined}
        disabled={disabled || busy}
        aria-disabled={disabled || busy ? 'true' : undefined}
        title={title ?? (isZh ? `${effectiveLabel}（Shift+点击或右键可编辑提示词）` : `${effectiveLabel} (Shift+Click or right-click to edit)`)}
        onClick={(e) => {
          e.stopPropagation()
          if (disabled || busy) return
          if (e.shiftKey) onConfirmDispatch()
          else onQuickDispatch()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (disabled || busy) return
          onConfirmDispatch()
        }}
      >
        {isLiveBusy ? (
          <span className="ms-dot is-pulse" aria-hidden="true" />
        ) : (
          <span className="ms-split-icon" aria-hidden="true"><Icon name="play" size={12} /></span>
        )}
        <span className="ms-long-cta">{effectiveLabel}</span>
        <span className="ms-short-cta">{effectiveShort}</span>
        {hasDraft && (
          <span
            className="ms-draft-dot"
            aria-label={isZh ? '有未发草稿' : 'Unsent draft'}
            title={isZh ? '有未发草稿' : 'Unsent draft'}
          />
        )}
      </button>

      <button
        ref={caretRef}
        type="button"
        className={variant === 'outline' ? 'ms-btn is-outline ms-split-caret' : 'ms-btn ms-split-caret'}
        data-testid={caretTestId}
        disabled={disabled || busy}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={isZh ? '更多派发选项' : 'More dispatch options'}
        title={isZh ? '更多派发选项' : 'More dispatch options'}
        onClick={(e) => {
          e.stopPropagation()
          if (disabled || busy) return
          focusFirstOnOpenRef.current = false
          setOpen((prev) => !prev)
        }}
        onKeyDown={handleCaretKeyDown}
      >
        <Icon name="chevron-down" />
      </button>

      {open && portalTarget && createPortal(
        <div
          ref={menuRef}
          className="ms-dropdown-menu"
          role="menu"
          data-testid={menuTestId ?? (caretTestId ? `${caretTestId}-menu` : 'split-dropdown-menu')}
          data-flipped={coords.flipped ? 'true' : 'false'}
          style={{ top: `${coords.top}px`, left: `${coords.left}px` }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={handleMenuKeyDown}
        >
          {entries.map((entry) => (
            <React.Fragment key={entry.id}>
              {entry.separatorBefore && <div className="ms-dropdown-sep" role="separator" />}
              {entry.sectionHeader && (
                <div className="ms-dropdown-section-label" role="presentation">
                  {entry.sectionHeader}
                </div>
              )}
              <button
                type="button"
                role="menuitem"
                className={`ms-dropdown-item${entry.indent ? ' is-subitem' : ''}`}
                data-testid={entry.testId}
                title={entry.title}
                disabled={entry.disabled}
                aria-disabled={entry.disabled ? 'true' : undefined}
                aria-expanded={entry.expandsSubmenu === undefined ? undefined : entry.expandsSubmenu}
                onClick={(e) => {
                  e.stopPropagation()
                  if (entry.disabled) return
                  entry.onSelect()
                }}
              >
                <span className="ms-dropdown-item-main">
                  <span className="ms-dropdown-label-row">
                    {entry.chevron === 'right' && <ChevronRightSvg className="ms-icon-12" />}
                    {entry.chevron === 'down' && <ChevronDownSvg className="ms-icon-12" />}
                    <span>{entry.label}</span>
                  </span>
                  {entry.subtitle && (
                    <span className={`ms-dropdown-sub${entry.subtitleTone === 'warning' ? ' is-warning' : ''}`}>
                      {entry.subtitle}
                    </span>
                  )}
                </span>
                {entry.expandsSubmenu !== undefined && (
                  <span className="ms-dropdown-chevron" aria-hidden="true">
                    <Icon name={entry.expandsSubmenu ? 'chevron-down' : 'chevron-right'} size={12} />
                  </span>
                )}
                {entry.checked && <span className="ms-dropdown-check" aria-hidden="true"><Icon name="check" /></span>}
              </button>
            </React.Fragment>
          ))}
          {(effectiveAgent || defaultAgent || workspaceOverride?.agent) && (() => {
            const eff = effectiveAgent || workspaceOverride?.agent || defaultAgent || 'claude'
            const isOverride = effectiveSource === 'workspace-override' || Boolean(workspaceOverride?.agent)
            const src = isOverride
              ? (isZh ? '工作区覆写' : 'Workspace override')
              : (isZh ? '全局默认' : 'Global default')
            return (
              <>
                <div className="ms-dropdown-sep" role="separator" />
                <div
                  className="ms-dropdown-footer"
                  data-testid={caretTestId ? `${caretTestId}-effective-footer` : 'split-dispatch-effective-footer'}
                >
                  <span className="ms-dropdown-footer-text">
                    {isZh ? `当前生效：${eff}（${src}）` : `Effective: ${eff} (${src})`}
                  </span>
                  {isOverride && onResetWorkspaceOverride && (
                    <button
                      type="button"
                      className="ms-dropdown-footer-reset"
                      data-testid={caretTestId ? `${caretTestId}-footer-reset` : 'split-dispatch-footer-reset'}
                      onClick={(e) => {
                        e.stopPropagation()
                        closeMenu(false)
                        void onResetWorkspaceOverride()
                      }}
                    >
                      {isZh ? '恢复全局' : 'Reset'}
                    </button>
                  )}
                </div>
              </>
            )
          })()}
        </div>,
        portalTarget,
      )}
    </div>
  )
}
