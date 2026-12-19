/**
 * src/panel/features/map-v2/MapTicketDetailDrawer.tsx —— 全页子票 / 容器档案详情视图（FS-11 吸底 32px SplitDispatchButton + 全链路 5 回调元数据补齐 + FS-22 PR/Checks 上下文头）
 */

import * as React from 'react'

import type {
  AgentCatalogData,
  WorkRouteState,
  WorkspaceDispatchOverride,
  WorktreeLinkedRef,
} from '../../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import { normalizeColor } from '../../../shared/label-color/src/colors.js'
import { isStaleOrAbortedResult, type DeckApiClient } from '../../rpc/DeckApiClient.js'
import type { LocaleCode } from '../../state/shared-prefs.js'
import { DetailShell } from '../../shared/DetailShell.js'
import { SafeMarkdown } from '../../shared/safe-markdown.js'
import { SplitDispatchButton } from '../../shared/SplitDispatchButton.js'
import type {
  CardRuntimeInfo,
  DeliverPromptOptions,
  DeliverWorktreeMeta,
  PromptDeliveryOutcome,
  TicketWorktreeActionInput,
} from '../../shell/feature-props.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { DeckToastTone } from '../../shell/ToastBar.js'
import { remoteIssueUrlOf } from '../../shell/uri-utils.js'
import type { PanelHost } from '../../bridge/PanelHost.js'
import type { SyncController } from '../../state/sync-controller.js'
import type { ContainerKind } from './model/index.js'

interface DrawerComment {
  readonly author: string
  readonly body: string
  readonly createdAt: string
}

export interface DrawerBlockerRef {
  readonly key: string
  readonly title: string
  readonly state: string
}

export interface MapTicketDetailDrawerProps {
  readonly activeCwd: string
  readonly ticketKey: string
  readonly fallbackTitle: string
  readonly fallbackUrl: string
  readonly scope: { readonly effort?: string; readonly feature?: string }
  readonly containerKind?: ContainerKind
  readonly isContainerSelf?: boolean
  readonly archived?: boolean
  readonly colorOf?: Readonly<Record<string, string>>
  readonly initialBlockedBy?: readonly DrawerBlockerRef[]
  readonly api: DeckApiClient
  readonly sync: SyncController
  readonly host: PanelHost
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly promptText: string
  readonly actionId?: string
  readonly actionLabel: string
  readonly actionDisabled: boolean
  readonly onClose: () => void
  readonly onTicketMutated?: () => void
  readonly onDeliverPrompt: (text: string, opts?: DeliverPromptOptions) => Promise<PromptDeliveryOutcome>
  readonly flashToast: (msg: string, tone?: DeckToastTone) => void
  readonly liveState?: WorkRouteState | null
  readonly runtimeInfo?: CardRuntimeInfo | null
  readonly onTakeoverRuntime?: (info: CardRuntimeInfo) => Promise<void>
  readonly hasDispatchDraft?: (actionKey: string) => boolean
  readonly worktreeMeta?: DeliverWorktreeMeta | null
  readonly onTicketWorktree?: (input: TicketWorktreeActionInput) => Promise<PromptDeliveryOutcome>
  readonly workspaceOverride?: WorkspaceDispatchOverride | null
  readonly agentCatalog?: AgentCatalogData | null
  readonly linkedPR?: WorktreeLinkedRef | null
  readonly onOpenOrcaChecks?: () => void | Promise<void>
}

const SPEC_TRIAGE_LABELS = [
  'needs-triage',
  'needs-info',
  'ready-for-agent',
  'ready-for-human',
  'wontfix',
] as const

const MAP_WAYFINDER_LABELS = [
  'wayfinder:research',
  'wayfinder:prototype',
  'wayfinder:grilling',
  'wayfinder:task',
] as const

const MAP_TRIAGE_FALLBACK_LABELS = [
  'needs-triage',
  'needs-info',
  'ready-for-human',
] as const

function normalizeDrawerComments(raw: unknown): DrawerComment[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown[] }).nodes)
        ? (raw as { nodes: unknown[] }).nodes
        : [])
  const out: DrawerComment[] = []
  for (const row of list) {
    if (!row || typeof row !== 'object') continue
    const rec = row as Record<string, unknown>
    const authorObj = rec.author && typeof rec.author === 'object' ? (rec.author as Record<string, unknown>) : null
    const author = authorObj
      ? String(authorObj.login ?? authorObj.name ?? '')
      : (typeof rec.author === 'string' ? rec.author : '')
    out.push({
      author: author || 'user',
      body: typeof rec.body === 'string' ? rec.body : '',
      createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : '',
    })
  }
  return out
}

interface DrawerLabelItem {
  readonly name: string
  readonly color: string
}

function normalizeDrawerLabels(
  raw: unknown,
  colorOf: Readonly<Record<string, string>> | undefined,
): DrawerLabelItem[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown[] }).nodes)
        ? (raw as { nodes: unknown[] }).nodes
        : [])
  const lowerPalette: Record<string, string> = {}
  if (colorOf) {
    for (const [k, v] of Object.entries(colorOf)) {
      const hex = normalizeColor(v)
      if (hex) lowerPalette[k.toLowerCase()] = hex
    }
  }
  const out: DrawerLabelItem[] = []
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      const name = item.trim()
      out.push({ name, color: lowerPalette[name.toLowerCase()] ?? '' })
    } else if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
      const rec = item as { name: string; color?: string }
      const name = rec.name.trim()
      if (name) {
        const direct = normalizeColor(rec.color)
        out.push({ name, color: direct || lowerPalette[name.toLowerCase()] || '' })
      }
    }
  }
  return out
}

function normalizeDrawerBlockedBy(raw: unknown, fallback: readonly DrawerBlockerRef[]): DrawerBlockerRef[] {
  if (!Array.isArray(raw) || raw.length === 0) return [...fallback]
  const out: DrawerBlockerRef[] = []
  for (const entry of raw) {
    if (typeof entry === 'string' || typeof entry === 'number') {
      const key = String(entry).trim()
      if (key) out.push({ key, title: '', state: 'open' })
    } else if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>
      const key = String(rec.key ?? rec.number ?? '').trim()
      if (!key) continue
      const title = typeof rec.title === 'string' ? rec.title.trim() : ''
      const stateRaw = typeof rec.state === 'string' ? rec.state.trim().toLowerCase() : 'open'
      out.push({ key, title, state: stateRaw === 'closed' || stateRaw === 'merged' ? 'closed' : 'open' })
    }
  }
  return out.length > 0 ? out : [...fallback]
}

export function MapTicketDetailDrawer({
  activeCwd,
  ticketKey,
  fallbackTitle,
  fallbackUrl,
  scope,
  containerKind = 'map',
  isContainerSelf = false,
  archived = false,
  colorOf,
  initialBlockedBy = [],
  api,
  sync,
  host,
  locale,
  tr,
  promptText,
  actionId = 'execute',
  actionLabel,
  actionDisabled,
  onClose,
  onTicketMutated,
  onDeliverPrompt,
  flashToast,
  liveState = null,
  runtimeInfo = null,
  onTakeoverRuntime,
  hasDispatchDraft,
  worktreeMeta = null,
  onTicketWorktree,
  workspaceOverride = null,
  agentCatalog = null,
  linkedPR = null,
  onOpenOrcaChecks,
}: MapTicketDetailDrawerProps) {
  const [loading, setLoading] = React.useState(true)
  const [errorMsg, setErrorMsg] = React.useState('')
  const [ticket, setTicket] = React.useState<Record<string, unknown> | null>(null)
  const [comments, setComments] = React.useState<DrawerComment[]>([])
  const [commentDraft, setCommentDraft] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  const [patching, setPatching] = React.useState(false)
  const [newLabelInput, setNewLabelInput] = React.useState('')
  const mountedRef = React.useRef(true)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadDetail = React.useCallback(async () => {
    setLoading(true)
    setErrorMsg('')
    const epoch = api.getSwitchEpoch()
    const res = await api.call(
      'deck.tickets.detail',
      { cwd: activeCwd, key: ticketKey, ...scope, includeComments: true },
      { epoch, workspaceScoped: true, domain: 'map-v2-ticket-detail', abortPreviousInDomain: true },
    )
    if (!mountedRef.current || epoch !== api.getSwitchEpoch() || isStaleOrAbortedResult(res)) return
    if (res.ok) {
      const rec = res.data && typeof res.data.ticket === 'object' ? res.data.ticket : null
      setTicket(rec)
      setComments(normalizeDrawerComments(rec?.comments))
    } else {
      setErrorMsg(res.error.message)
    }
    setLoading(false)
  }, [activeCwd, api, scope, ticketKey])

  React.useEffect(() => {
    setTicket(null)
    setComments([])
    setCommentDraft('')
    setNewLabelInput('')
    void loadDetail()
  }, [loadDetail])

  const titleText = ticket && typeof ticket.title === 'string' && ticket.title.trim()
    ? ticket.title.trim()
    : fallbackTitle
  const bodyText = ticket && typeof ticket.body === 'string' ? ticket.body : ''
  const urlText = ticket && typeof ticket.url === 'string' && ticket.url.trim() ? ticket.url.trim() : fallbackUrl
  const labels = React.useMemo(() => normalizeDrawerLabels(ticket?.labels, colorOf), [colorOf, ticket])
  const labelLowers = React.useMemo(() => labels.map((l) => l.name.toLowerCase()), [labels])
  const blockedByList = React.useMemo(
    () => normalizeDrawerBlockedBy(ticket?.blockedBy, initialBlockedBy),
    [initialBlockedBy, ticket],
  )
  const stateRaw = ticket && typeof ticket.state === 'string' ? ticket.state.trim().toUpperCase() : ''
  const isClosed = stateRaw === 'CLOSED' || stateRaw === 'MERGED'
  const remoteIssueUrl = remoteIssueUrlOf(urlText)
  const linkedPrUrl = remoteIssueUrlOf(linkedPR?.url)
  const semanticTitle = `[#${ticketKey}] ${titleText}`
  const normalizedActionId = actionId.trim() || 'execute'
  const actionKey = isContainerSelf
    ? `map-container:${ticketKey}:${normalizedActionId}`
    : `map:${ticketKey}:${normalizedActionId}`
  const hasDraft = Boolean(hasDispatchDraft?.(actionKey))

  const handleOpenExternal = React.useCallback((url: string) => {
    host.openExternal(url)
  }, [host])

  const applyPatch = async (patch: Record<string, unknown>, okToast: string) => {
    if (patching || archived) return
    setPatching(true)
    setErrorMsg('')
    const epoch = api.getSwitchEpoch()
    try {
      const res = await api.call(
        'deck.tickets.patch',
        { cwd: activeCwd, key: ticketKey, ...scope, patch },
        { epoch, workspaceScoped: true, domain: 'map-v2-ticket-patch' },
      )
      if (!mountedRef.current || epoch !== api.getSwitchEpoch() || isStaleOrAbortedResult(res)) return
      if (!res.ok) {
        setErrorMsg(res.error.message)
        flashToast(res.error.message, 'danger')
        return
      }
      const patchTicket = res.data?.ticket
      if (patchTicket && typeof patchTicket === 'object') {
        setTicket((prev) => ({ ...(prev ?? {}), ...patchTicket }))
      }
      await sync.applyWriteRev(activeCwd)
      onTicketMutated?.()
      flashToast(okToast)
    } finally {
      if (mountedRef.current) setPatching(false)
    }
  }

  const handleSwitchMapWayfinder = (targetLabel: string) => {
    const removeLabels = labels
      .map((l) => l.name)
      .filter((name) => {
        const lower = name.toLowerCase()
        if (lower === targetLabel) return false
        return (
          (MAP_WAYFINDER_LABELS as readonly string[]).includes(lower)
          || (SPEC_TRIAGE_LABELS as readonly string[]).includes(lower)
        )
      })
    void applyPatch(
      { addLabels: [targetLabel], ...(removeLabels.length > 0 ? { removeLabels } : {}) },
      locale === 'zh' ? `阶段已切换为 ${targetLabel}` : `Stage set to ${targetLabel}`,
    )
  }

  const handleSwitchTriage = (triageLabel: string) => {
    void applyPatch(
      { addLabels: [triageLabel] },
      locale === 'zh' ? `状态标签已切换为 ${triageLabel}` : `Triage set to ${triageLabel}`,
    )
  }

  const handleAddCustomLabel = () => {
    const clean = newLabelInput.trim()
    if (!clean) return
    setNewLabelInput('')
    void applyPatch(
      { addLabels: [clean] },
      locale === 'zh' ? `已添加标签：${clean}` : `Added label: ${clean}`,
    )
  }

  const handleSubmitComment = async () => {
    const clean = commentDraft.trim()
    if (!clean || submitting) return
    setSubmitting(true)
    setErrorMsg('')
    const epoch = api.getSwitchEpoch()
    try {
      const res = await api.call(
        'deck.tickets.comments',
        { cwd: activeCwd, key: ticketKey, ...scope, action: 'add', body: clean },
        { epoch, workspaceScoped: true, domain: 'map-v2-ticket-comment' },
      )
      if (!mountedRef.current || epoch !== api.getSwitchEpoch() || isStaleOrAbortedResult(res)) return
      if (!res.ok) {
        setErrorMsg(res.error.message)
        flashToast(res.error.message, 'danger')
        return
      }
      const next = normalizeDrawerComments(res.data?.comments)
      if (next.some((c) => c.body.includes(clean))) {
        setComments(next)
      } else {
        setComments((prev) => [...prev, { author: 'local', body: clean, createdAt: new Date().toISOString() }])
      }
      setCommentDraft('')
      flashToast(tr('panel.submitted'))
      void sync.applyWriteRev(activeCwd)
      onTicketMutated?.()
    } finally {
      if (mountedRef.current) setSubmitting(false)
    }
  }

  // FS-11：归档且无提示词的地图抽屉不渲染 footer；其余统一使用 DetailShell.footer 吸底 32px 主 SplitDispatchButton
  const hideFooter = archived && !promptText.trim()
  const dispatchDisabled = actionDisabled || !promptText.trim()
  const footerNode = !hideFooter ? (
    <SplitDispatchButton
      variant="primary"
      label={actionLabel}
      locale={locale}
      primaryTestId="map-v2-detail-action-auto"
      caretTestId="map-v2-detail-action-caret"
      menuTestId="map-v2-detail-action-menu"
      ticketKey={ticketKey}
      disabled={dispatchDisabled}
      worktreeMeta={worktreeMeta}
      liveState={liveState}
      runtimeInfo={runtimeInfo}
      onTakeoverRuntime={onTakeoverRuntime}
      hasDraft={hasDraft}
      workspaceOverride={workspaceOverride}
      installedAgents={agentCatalog?.available ? agentCatalog.agents : []}
      defaultAgent={agentCatalog?.defaultAgent}
      effectiveAgent={agentCatalog?.effectiveAgent}
      effectiveSource={agentCatalog?.effectiveSource}
      onQuickDispatch={() => {
        if (dispatchDisabled) return
        void onDeliverPrompt(promptText, {
          mode: 'auto',
          label: `[#${ticketKey}] ${actionLabel}`,
          title: semanticTitle,
          cwd: activeCwd,
          ticketKey,
          actionKey,
          ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
        })
      }}
      onForceNewTerminal={() => {
        if (dispatchDisabled) return
        void onDeliverPrompt(promptText, {
          mode: 'new-session',
          label: `[#${ticketKey}] ${actionLabel}`,
          title: semanticTitle,
          cwd: activeCwd,
          ticketKey,
          actionKey,
          forceNewTerminal: true,
          ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
        })
      }}
      onConfirmDispatch={() => {
        if (dispatchDisabled) return
        void onDeliverPrompt(promptText, {
          mode: 'auto',
          label: `[#${ticketKey}] ${actionLabel}`,
          title: semanticTitle,
          cwd: activeCwd,
          ticketKey,
          actionKey,
          forceConfirm: true,
          ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
        })
      }}
      onDispatchWithAgent={(chosenAgent) => {
        if (dispatchDisabled) return
        void onDeliverPrompt(promptText, {
          mode: 'new-session',
          strategy: 'new-terminal',
          agent: chosenAgent,
          label: `[#${ticketKey}] ${actionLabel}`,
          title: semanticTitle,
          cwd: activeCwd,
          ticketKey,
          actionKey,
          forceNewTerminal: true,
          ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
        })
      }}
      onTicketWorktree={(wtOpts) => {
        if (dispatchDisabled) return
        if (onTicketWorktree) {
          void onTicketWorktree({
            ticketKey,
            title: titleText,
            prompt: promptText,
            cwd: activeCwd,
            actionKey,
            ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
            ...(wtOpts?.createCopy ? { createCopy: true } : {}),
          })
          return
        }
        void onDeliverPrompt(promptText, {
          strategy: 'ticket-worktree',
          mode: 'new-session',
          label: `[#${ticketKey}] ${actionLabel}`,
          title: titleText,
          cwd: activeCwd,
          ticketKey,
          actionKey,
          ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
          ...(wtOpts?.createCopy ? { createCopy: true } : {}),
        })
      }}
    />
  ) : undefined

  return (
    <DetailShell
      as="aside"
      className="ms-map-detail-drawer"
      testId="map-v2-detail-drawer"
      ticketKey={ticketKey}
      containerKind={containerKind}
      ariaLabel={semanticTitle}
      backTestId="map-v2-detail-close-btn"
      backLabel={`← ${tr('list.back')}`}
      onBack={onClose}
      footer={footerNode}
      headerLeading={
        <>
          <span className={`ms-pixel-badge ${containerKind === 'spec' ? 'is-spec' : 'is-map'}`}>
            {`#${ticketKey}`}
          </span>
          {stateRaw && (
            <span className={`ms-pixel-badge ${isClosed ? '' : 'is-ready'}`}>
              {isClosed ? tr('card.closedSeal') : tr('card.openState')}
            </span>
          )}
          {linkedPR && (
            linkedPrUrl ? (
              <button
                type="button"
                className="ms-detail-pr-badge"
                data-testid="map-v2-detail-linked-pr"
                title={linkedPrUrl}
                onClick={() => host.openExternal(linkedPrUrl)}
              >
                {linkedPR.label}
              </button>
            ) : (
              <span className="ms-detail-pr-badge" data-testid="map-v2-detail-linked-pr" title={linkedPR.url || linkedPR.label}>
                {linkedPR.label}
              </span>
            )
          )}
        </>
      }
      headerTrailing={
        <>
          {linkedPR && onOpenOrcaChecks && (
            <button
              type="button"
              className="ms-btn is-outline ms-detail-checks-btn"
              data-testid="map-v2-detail-orca-checks-btn"
              onClick={() => void onOpenOrcaChecks()}
            >
              Orca Checks
            </button>
          )}
          {!archived && (
            <button
              type="button"
              className="ms-btn"
              data-testid="map-v2-detail-toggle-state-btn"
              disabled={patching}
              onClick={() => void applyPatch(
                isClosed ? { status: 'open' } : { close: true },
                isClosed
                  ? (locale === 'zh' ? `已重开 #${ticketKey}` : `Reopened #${ticketKey}`)
                  : (locale === 'zh' ? `已关闭 #${ticketKey}` : `Closed #${ticketKey}`),
              )}
            >
              {isClosed ? tr('detail.reopenBtn') : tr('detail.closeBtn')}
            </button>
          )}
          {urlText && (
            <button
              type="button"
              className="ms-btn is-ghost"
              data-testid="map-v2-detail-open-source"
              onClick={() => {
                if (remoteIssueUrl) host.openExternal(remoteIssueUrl)
                else host.openFile(urlText)
              }}
            >
              {tr('detail.viewOnTracker')}
            </button>
          )}
        </>
      }
    >
      <h3 className="ms-detail-title" data-testid="map-v2-detail-title">
        {titleText}
      </h3>

      {errorMsg && (
        <div className="ms-error-card ms-map-profile-error" data-testid="map-v2-detail-error" role="alert">
          {errorMsg}
        </div>
      )}

      {blockedByList.length > 0 && (
        <div className="ms-detail-blocked-row" data-testid="map-v2-detail-blocked-by">
          <span className="ms-pixel-num">{tr('detail.blockedPrefix')}</span>
          {blockedByList.map((b) => (
            <span key={b.key} className={`ms-pixel-chip ${b.state === 'closed' ? '' : 'is-blocked'}`}>
              #{b.key}{b.title ? ` ${b.title}` : ''}{b.state ? ` (${b.state})` : ''}
            </span>
          ))}
        </div>
      )}

      <div className="ms-detail-body-card" data-testid="map-v2-detail-body">
        {loading && !ticket ? (
          <span className="ms-muted-text">{tr('list.loading')}</span>
        ) : bodyText.trim() ? (
          <SafeMarkdown md={bodyText} onOpenExternalUrl={handleOpenExternal} />
        ) : (
          <span className="ms-muted-text">{tr('detail.noBody')}</span>
        )}
      </div>

      {(labels.length > 0 || !archived) && (
        <div className="ms-detail-labels-panel">
          {labels.length > 0 && (
            <div className="ms-detail-label-chips">
              {labels.map((lbl) => (
                <span key={lbl.name} className="ms-pixel-chip" data-testid={`map-v2-detail-label-${lbl.name}`}>
                  <span
                    className="ms-label-dot"
                    aria-hidden="true"
                    style={{ background: lbl.color ? `#${lbl.color}` : 'var(--ms-primary)' }}
                  />
                  <span>{lbl.name}</span>
                  {!archived && (
                    <button
                      type="button"
                      className="ms-chip-remove-btn"
                      aria-label={tr('list.filterRemoveAria', { name: lbl.name })}
                      data-testid={`map-v2-detail-remove-label-${lbl.name}`}
                      disabled={patching}
                      onClick={() => void applyPatch(
                        { removeLabels: [lbl.name] },
                        locale === 'zh' ? `已移除标签：${lbl.name}` : `Removed label: ${lbl.name}`,
                      )}
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}

          {!archived && !isContainerSelf && (
            <div className="ms-detail-triage-switcher" data-testid="map-v2-detail-stage-switcher">
              {containerKind === 'spec' ? (
                SPEC_TRIAGE_LABELS.map((triageLabel) => {
                  const active = labelLowers.includes(triageLabel)
                  return (
                    <button
                      key={triageLabel}
                      type="button"
                      className={`ms-btn ${active ? 'is-active' : 'is-ghost'}`}
                      data-testid={`map-v2-detail-stage-${triageLabel}`}
                      disabled={patching || active}
                      onClick={() => handleSwitchTriage(triageLabel)}
                    >
                      {triageLabel}
                    </button>
                  )
                })
              ) : (
                <>
                  {MAP_WAYFINDER_LABELS.map((wfLabel) => {
                    const active = labelLowers.includes(wfLabel)
                    return (
                      <button
                        key={wfLabel}
                        type="button"
                        className={`ms-btn ${active ? 'is-active' : 'is-ghost'}`}
                        data-testid={`map-v2-detail-stage-${wfLabel}`}
                        disabled={patching || active}
                        onClick={() => handleSwitchMapWayfinder(wfLabel)}
                      >
                        {wfLabel}
                      </button>
                    )
                  })}
                  {MAP_TRIAGE_FALLBACK_LABELS.map((triageLabel) => {
                    const active = labelLowers.includes(triageLabel)
                    return (
                      <button
                        key={triageLabel}
                        type="button"
                        className={`ms-btn ${active ? 'is-active' : 'is-ghost'}`}
                        data-testid={`map-v2-detail-stage-${triageLabel}`}
                        disabled={patching || active}
                        onClick={() => handleSwitchTriage(triageLabel)}
                      >
                        {triageLabel}
                      </button>
                    )
                  })}
                </>
              )}
            </div>
          )}

          {!archived && (
            <form
              className="ms-detail-add-label-form"
              onSubmit={(e) => {
                e.preventDefault()
                handleAddCustomLabel()
              }}
            >
              <input
                type="text"
                className="ms-path-input"
                data-testid="map-v2-detail-add-label-input"
                value={newLabelInput}
                onChange={(e) => setNewLabelInput(e.target.value)}
                placeholder={tr('detail.addLabelPlaceholder')}
              />
              <button
                type="button"
                className="ms-btn"
                data-testid="map-v2-detail-add-label-btn"
                disabled={patching || !newLabelInput.trim()}
                onClick={handleAddCustomLabel}
              >
                + {tr('detail.addLabelBtn')}
              </button>
            </form>
          )}
        </div>
      )}

      <div className="ms-detail-comments-section">
        <strong className="ms-detail-section-title">
          {tr('detail.commentsTitle', { n: comments.length })}
        </strong>

        <div className="ms-detail-comments-list" data-testid="map-v2-detail-comments">
          {comments.length === 0 ? (
            <span className="ms-muted-text">{tr('detail.noComments')}</span>
          ) : (
            comments.map((cmt, idx) => (
              <div key={`${idx}-${cmt.createdAt}`} className="ms-comment-card">
                <div className="ms-pixel-num ms-comment-meta">
                  {`@${cmt.author}${cmt.createdAt ? ` · ${cmt.createdAt.slice(0, 16)}` : ''}`}
                </div>
                <SafeMarkdown
                  md={cmt.body}
                  className="ms-comment-md"
                  onOpenExternalUrl={handleOpenExternal}
                />
              </div>
            ))
          )}
        </div>

        <form
          className="ms-comment-form"
          onSubmit={(e) => {
            e.preventDefault()
            void handleSubmitComment()
          }}
        >
          <textarea
            className="ms-textarea"
            data-testid="map-v2-detail-comment-input"
            rows={2}
            value={commentDraft}
            onChange={(e) => setCommentDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault()
                void handleSubmitComment()
              }
            }}
            placeholder={tr('detail.cmtPlaceholder')}
          />
          <div className="ms-comment-form-actions">
            <button
              type="submit"
              className="ms-btn is-primary"
              data-testid="map-v2-detail-comment-submit"
              disabled={submitting || !commentDraft.trim()}
            >
              {submitting ? tr('detail.cmtSending') : tr('detail.cmtSend')}
            </button>
          </div>
        </form>
      </div>
    </DetailShell>
  )
}
