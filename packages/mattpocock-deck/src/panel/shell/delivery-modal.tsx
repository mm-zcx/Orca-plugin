// Confirm Dispatch inline subview (FS-13 / #69 micro-adjustment #2):
//   - 6-section top-to-bottom layout: sticky header -> reason/recovery banner -> core decision area
//     (target + 2-col Agent/Surface/BaseBranch + auto-focus) -> Worktree setup alertdialog ->
//     3-line collapsible / auto-grow prompt editor -> sticky 36px single-row bottom action bar;
//   - Zero user-facing internal transport codes;
//   - Fail-closed multi-line guard: hides single-line existing terminal option when !canSendTextSafely
//     and immediately switches mode back to 'launch' if editing introduces newlines/placeholders;
//   - Auto-expands & focuses the first 【…】 / [在此填写…] placeholder on needsInput / remote_over_cap / restored draft;
//   - Persists draft in `dispatchDraftStore` keyed by `${canonicalWorkspaceKey}::${actionKey}`.
import * as React from 'react';

import { Callout } from '../shared/Callout.js';
import { Icon } from '../shared/icons.js';
import type {
  AgentCatalogData,
  ConfirmRequiredReason,
  DeliverMode,
  DeliverTargetsData,
  DeliveryModeSetting,
  LaunchSurfaceSetting,
  WorkspaceDispatchOverride,
} from '../../../../../plugins/mattpocock-deck/src/orca-types.ts';
import { classifyPrompt, findFirstPlaceholderRange } from '../../shared/prompt-classifier.js';
import {
  formatConcurrencyWarning,
  validateBaseBranch,
  worktreeConcurrencyLevel,
} from '../../shared/ticket-worktree.js';
import type { DeliverPromptMode, PromptDeliveryOutcome } from './feature-props.ts';
import type { OrcaRpcClient } from '../rpc/OrcaRpcClient.ts';
import { AgentSelector } from '../shared/AgentSelector.js';
import { buildDeliverSendRequest, deliveryFailureText, deliveryOutcomeOf, failureText, pickInitialMode } from './delivery-outcome.ts';
import { dispatchDraftStore, type DispatchDraftStore, type DraftDispatchMode } from './dispatch-drafts.ts';
import { remoteIssueUrlOf } from './uri-utils.js';

const SEND_TIMEOUT_MS = 60_000;
const WORKTREE_TIMEOUT_MS = 120_000;
const PLACEHOLDER_PATTERN = /【[^【】\n]*】|\[在此填写[^\]\n]*\]?/g;
const MIN_EDITOR_HEIGHT_PX = 120;

export interface DeliveryRequest {
  readonly text: string;
  readonly title?: string;
  readonly cwd?: string;
  readonly ticketKey?: string;
  readonly actionKey?: string;
  /** What the caller asked for; it only preselects a target, the person still confirms. */
  readonly preferredMode?: DeliverPromptMode;
  readonly confirmReason?: ConfirmRequiredReason;
  readonly relayFailed?: boolean;
  readonly relayDetail?: string;
  readonly suggestedTerminalId?: string;
  readonly initialAutoFocus?: boolean;
  readonly initialWorktreeMode?: boolean;
  readonly initialAgent?: string;
  readonly issueUrl?: string;
}

export interface DeliveryModalProps {
  /** Panel worker access for the `deck.deliver.*` routes; chunk-encodes large prompts itself. */
  readonly rpc: OrcaRpcClient;
  readonly request: DeliveryRequest;
  readonly locale: 'zh' | 'en';
  readonly workspaceOverride?: WorkspaceDispatchOverride | null;
  readonly draftStore?: DispatchDraftStore;
  readonly onCopyText?: (text: string) => Promise<boolean> | void;
  readonly onSaveWorkspaceOverride?: (patch: Partial<WorkspaceDispatchOverride>) => Promise<void>;
  readonly onResetWorkspaceOverride?: () => Promise<void>;
  readonly onOrphanWorktree?: (info: { workspaceId: string; worktreeName?: string; message?: string; ticketKey?: string }) => void;
  readonly onDone: (outcome: PromptDeliveryOutcome) => void;
}

export function countPlaceholders(text: string): number {
  return (text.match(PLACEHOLDER_PATTERN) ?? []).length;
}

function renderHighlighted(text: string): React.ReactNode {
  const nodes: React.ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(PLACEHOLDER_PATTERN)) {
    const start = match.index ?? 0;
    if (start > last) nodes.push(text.slice(last, start));
    nodes.push(<mark key={`${start}-${nodes.length}`}>{match[0]}</mark>);
    last = start + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function formatHeaderTitle(request: DeliveryRequest, isZh: boolean): string {
  const prefix = isZh ? '确认派发' : 'Confirm Dispatch';
  const rawTitle = request.title?.trim() ?? '';
  const rawKey = request.ticketKey?.trim().replace(/^#/, '') ?? '';
  if (!rawTitle && !rawKey) return prefix;
  if (!rawTitle) return `${prefix} · #${rawKey}`;
  if (rawKey && !rawTitle.includes(`#${rawKey}`)) {
    return `${prefix} · #${rawKey} ${rawTitle}`;
  }
  return `${prefix} · ${rawTitle}`;
}

function reasonBannerText(
  reason: ConfirmRequiredReason | undefined,
  isZh: boolean,
  relayDetail?: string | null,
): string | null {
  switch (reason) {
    case 'needs_input':
      return isZh
        ? '提示词包含待填占位符或待补全项，已为你定位首个待填区间，补全后即可派发。'
        : 'This prompt has placeholder(s) to fill in. The first placeholder is selected for you.';
    case 'relay_failed': {
      const base = isZh
        ? '向已有会话续写失败（绝不降级为不安全的多行裸写）。可新开会话发送、复制提示词或重试：'
        : 'Failed to relay prompt to the existing session (never falls back to unsafe multiline sendText). Send in a new session, copy prompt, or retry:';
      return relayDetail && relayDetail.trim() ? `${base} ${relayDetail.trim()}` : base.replace(/[：:]$/, '。');
    }
    case 'multiline_relay_unavailable':
      return isZh
        ? '向已有终端发送多行或跨工作区提示词暂需确认：建议通过「新会话」派发，或先跳转原会话。'
        : 'Multi-line or cross-workspace relay into an existing terminal requires confirmation: launch a new session or focus the existing one.';
    case 'remote_over_cap':
      return isZh
        ? '远端工作区提示词超过 4,096 字符上限（绝不静默截断），请精简后再派发。'
        : 'Prompt exceeds the 4,096-char cap for remote workspaces (never silently truncated). Please shorten it before dispatching.';
    case 'busy_terminal':
      return isZh
        ? '该工单已有运行中会话；建议先跳转查看，或改选「新会话」另开会话派发。'
        : 'This ticket already has a busy session; launch a new session or review before sending.';
    default:
      return null;
  }
}

export function DeliveryModal({
  rpc,
  request,
  locale,
  workspaceOverride = null,
  draftStore = dispatchDraftStore,
  onCopyText,
  onSaveWorkspaceOverride,
  onResetWorkspaceOverride,
  onOrphanWorktree,
  onDone,
}: DeliveryModalProps) {
  const isZh = locale !== 'en';
  const t = (zh: string, en: string): string => (isZh ? zh : en);

  const draftWorkspaceKey = request.cwd ?? '';
  const draftActionKey = request.actionKey || (request.ticketKey ? `ticket:${request.ticketKey}` : `prompt:${request.title || 'default'}`);
  const restoredDraft = React.useMemo(
    () => (draftWorkspaceKey ? draftStore.get(draftWorkspaceKey, draftActionKey) : null),
    // Only inspect saved draft on initial mount for this request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draftWorkspaceKey, draftActionKey],
  );

  const initialText = restoredDraft?.text ?? request.text;
  const initialHasRestoredDraft = Boolean(restoredDraft && restoredDraft.text !== request.text);
  const initialClassification = classifyPrompt(initialText);

  const [text, setText] = React.useState<string>(() => initialText);
  const [hasRestoredDraft, setHasRestoredDraft] = React.useState<boolean>(() => initialHasRestoredDraft);
  const [promptExpanded, setPromptExpanded] = React.useState<boolean>(() => (
    initialClassification.needsInput
    || request.confirmReason === 'needs_input'
    || request.confirmReason === 'remote_over_cap'
    || initialHasRestoredDraft
  ));
  const [targets, setTargets] = React.useState<DeliverTargetsData | null>(null);
  const [targetsError, setTargetsError] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<DraftDispatchMode>(() => {
    const candidate: DraftDispatchMode = restoredDraft?.mode
      ?? (request.initialWorktreeMode ? 'ticket-worktree' : pickInitialMode(null, request.preferredMode));
    if (candidate === 'type' && !initialClassification.safeForSendText) {
      return 'launch';
    }
    return candidate;
  });
  const [agent, setAgent] = React.useState<string>(() => request.initialAgent ?? restoredDraft?.agent ?? workspaceOverride?.agent ?? '');
  const [launchSurface, setLaunchSurface] = React.useState<LaunchSurfaceSetting>(() => workspaceOverride?.launchSurface ?? 'auto');
  const [agentCatalog, setAgentCatalog] = React.useState<AgentCatalogData | null>(null);
  const [baseBranch, setBaseBranch] = React.useState<string>(() => restoredDraft?.baseBranch ?? workspaceOverride?.baseBranch ?? '');
  const [terminalId, setTerminalId] = React.useState<string>(() => restoredDraft?.terminalId ?? request.suggestedTerminalId ?? '');
  const [autoEnter, setAutoEnter] = React.useState<boolean>(() => restoredDraft?.autoEnter ?? true);
  const [autoFocus, setAutoFocus] = React.useState<boolean>(() => restoredDraft?.autoFocus ?? request.initialAutoFocus ?? workspaceOverride?.autoFocus ?? true);
  const [saveAsWorkspaceDefault, setSaveAsWorkspaceDefault] = React.useState<boolean>(false);
  const [sending, setSending] = React.useState<boolean>(false);
  const [sendError, setSendError] = React.useState<string | null>(null);
  const [setupDecision, setSetupDecision] = React.useState<{ readonly worktreeName?: string; readonly message?: string } | null>(null);
  const [relayErrorDetail, setRelayErrorDetail] = React.useState<string | null>(() => (
    request.relayFailed === true || request.confirmReason === 'relay_failed'
      ? (request.relayDetail ?? '')
      : null
  ));
  const [copiedPrompt, setCopiedPrompt] = React.useState<boolean>(false);

  const backRef = React.useRef<HTMLButtonElement | null>(null);
  const editorRef = React.useRef<HTMLTextAreaElement | null>(null);
  const setupDialogRef = React.useRef<HTMLDivElement | null>(null);
  const onDoneRef = React.useRef(onDone);
  onDoneRef.current = onDone;
  const lastErrorRef = React.useRef<string | null>(null);
  const didMountSelectRef = React.useRef<boolean>(false);
  const focusEditorOnExpandRef = React.useRef<boolean>(false);

  const cleanText = text.trim();
  const classification = React.useMemo(() => classifyPrompt(text), [text]);
  const placeholderCount = countPlaceholders(text);
  const canSendTextSafely = classification.safeForSendText;

  // Fail-closed guard (G3): if editing turns a single-line prompt into multi-line / unsafe, immediately switch back to 'launch'.
  React.useEffect(() => {
    if (mode === 'type' && !canSendTextSafely) {
      setMode('launch');
    }
  }, [canSendTextSafely, mode]);

  // G1: Auto-select first 【…】 / [在此填写…] placeholder on open when needsInput; otherwise focus back button.
  React.useEffect(() => {
    if (didMountSelectRef.current) return;
    didMountSelectRef.current = true;
    const el = editorRef.current;
    const range = findFirstPlaceholderRange(text);
    if (el && range) {
      el.focus();
      try {
        el.setSelectionRange(range.start, range.end);
      } catch {}
      return;
    }
    if (el && classification.needsInput) {
      el.focus();
      try {
        el.setSelectionRange(text.length, text.length);
      } catch {}
      return;
    }
    backRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // G4: Scroll pending Worktree setup alertdialog into view and move focus when it appears.
  React.useEffect(() => {
    if (!setupDecision) return;
    const el = setupDialogRef.current;
    if (!el) return;
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    if (typeof el.focus === 'function') {
      el.focus();
    }
  }, [setupDecision]);

  const baseBranchCheck = React.useMemo(() => validateBaseBranch(baseBranch), [baseBranch]);

  // Persist draft on every edit so closing / Esc / theme switch / tab switch never loses work (G5).
  React.useEffect(() => {
    if (!draftWorkspaceKey) return;
    const isDirty = text !== request.text
      || mode !== pickInitialMode(targets, request.preferredMode)
      || baseBranch.trim() !== (workspaceOverride?.baseBranch ?? '');
    if (!isDirty && !restoredDraft) return;
    draftStore.set(draftWorkspaceKey, draftActionKey, {
      text,
      mode,
      agent,
      terminalId,
      autoEnter,
      autoFocus,
      ...(baseBranch.trim() ? { baseBranch: baseBranch.trim() } : {}),
      updatedAt: Date.now(),
    });
  }, [agent, autoEnter, autoFocus, baseBranch, draftActionKey, draftStore, draftWorkspaceKey, mode, request.preferredMode, request.text, restoredDraft, targets, terminalId, text, workspaceOverride?.baseBranch]);

  React.useEffect(() => {
    let disposed = false;
    rpc.invoke('deck.deliver.targets', { ...(request.cwd ? { cwd: request.cwd } : {}) }).then(
      (data) => {
        if (disposed || !data) return;
        setTargets(data);
        if (!restoredDraft) {
          let nextMode: DraftDispatchMode = request.initialWorktreeMode && data.isGitProject !== false
            ? 'ticket-worktree'
            : (data.deliveryMode === 'ticket-worktree' && data.isGitProject && request.ticketKey
              ? 'ticket-worktree'
              : pickInitialMode(data, request.preferredMode));
          if (nextMode === 'type' && !classifyPrompt(request.text).safeForSendText && data.modes.includes('launch')) {
            nextMode = 'launch';
          }
          setMode(nextMode);
          if (!request.initialAgent?.trim() && !workspaceOverride?.agent) {
            setAgent(data.defaultAgent ?? '');
          }
          if (data.launchSurface) setLaunchSurface(data.launchSurface);
          if (data.workspaceOverride?.baseBranch) setBaseBranch(data.workspaceOverride.baseBranch);
          setAutoEnter(data.defaultAutoEnter === true);
          if (typeof data.autoFocus === 'boolean' && request.initialAutoFocus === undefined) {
            setAutoFocus(data.autoFocus);
          }
          setTerminalId(request.suggestedTerminalId || data.terminals?.[0]?.id || '');
        } else {
          if (!request.initialAgent?.trim() && !restoredDraft.agent && data.defaultAgent) setAgent(data.defaultAgent);
          if (!restoredDraft.baseBranch && data.workspaceOverride?.baseBranch) setBaseBranch(data.workspaceOverride.baseBranch);
          if (!restoredDraft.terminalId && data.terminals?.[0]?.id) setTerminalId(data.terminals[0].id);
        }
      },
      (err: unknown) => {
        if (!disposed) setTargetsError(failureText(err));
      },
    );
    rpc.invoke('deck.agents.catalog', { ...(request.cwd ? { cwd: request.cwd } : {}), includeModels: false }).then(
      (cat) => { if (!disposed && cat) setAgentCatalog(cat); },
      () => {},
    );
    return () => {
      disposed = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rpc, request.cwd]);

  // Auto-grow textarea with zero nested scrolling (FS-13 / #69 micro-adjustment #2).
  React.useLayoutEffect(() => {
    if (!promptExpanded) return;
    const el = editorRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(MIN_EDITOR_HEIGHT_PX, el.scrollHeight)}px`;
    if (focusEditorOnExpandRef.current) {
      focusEditorOnExpandRef.current = false;
      el.focus();
      const range = findFirstPlaceholderRange(text);
      if (range) {
        try {
          el.setSelectionRange(range.start, range.end);
        } catch {}
      }
    }
  }, [promptExpanded, text]);

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      if (!sending) {
        onDoneRef.current(
          lastErrorRef.current
            ? { ok: false, via: 'failed', error: lastErrorRef.current }
            : { ok: false, via: 'empty' },
        );
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [sending]);

  const cancel = (): void => {
    if (sending) return;
    onDone(
      lastErrorRef.current
        ? { ok: false, via: 'failed', error: lastErrorRef.current }
        : { ok: false, via: 'empty' },
    );
  };

  const resetDraft = (): void => {
    if (draftWorkspaceKey) draftStore.delete(draftWorkspaceKey, draftActionKey);
    setText(request.text);
    setHasRestoredDraft(false);
  };

  const handleTextChange = (nextText: string): void => {
    setText(nextText);
    if (mode === 'type' && !classifyPrompt(nextText).safeForSendText) {
      setMode('launch');
    }
  };

  const sendWithPayload = async (
    targetMode: DeliverMode,
    payload: ReturnType<typeof buildDeliverSendRequest>,
  ): Promise<void> => {
    if (sending || !cleanText) return;
    setSending(true);
    setSendError(null);
    let outcome: PromptDeliveryOutcome | null = null;
    try {
      const result = await rpc.invoke('deck.deliver.send', payload, { timeoutMs: SEND_TIMEOUT_MS });
      outcome = deliveryOutcomeOf(result, targetMode);
      if (!outcome) {
        const msg = deliveryFailureText(result, t('送达失败', 'Delivery failed')) ?? t('送达失败', 'Delivery failed');
        lastErrorRef.current = msg;
        setSendError(msg);
        if (result?.relayFailed === true || result?.errorCode === 'relay_failed' || result?.status === 'relay_failed') {
          setRelayErrorDetail(result.detail ?? msg);
        }
      } else {
        if (saveAsWorkspaceDefault && onSaveWorkspaceOverride) {
          const overrideMode: DeliveryModeSetting = targetMode === 'launch' ? 'new-terminal' : 'auto';
          await onSaveWorkspaceOverride({
            defaultMode: overrideMode,
            ...(agent.trim() ? { agent: agent.trim() } : {}),
            launchSurface,
            autoFocus,
          }).catch(() => {});
        }
        if (draftWorkspaceKey) draftStore.delete(draftWorkspaceKey, draftActionKey);
      }
    } catch (err) {
      lastErrorRef.current = failureText(err);
      setSendError(lastErrorRef.current);
    }
    setSending(false);
    if (outcome) {
      lastErrorRef.current = null;
      onDone(outcome);
    }
  };

  const sendWorktree = async (opts?: { setupSkip?: boolean }): Promise<void> => {
    if (sending || !cleanText) return;
    if (!baseBranchCheck.ok) {
      setSendError(baseBranchCheck.reason ?? t('无效的基线分支名', 'Invalid base branch name'));
      return;
    }
    setSending(true);
    setSendError(null);
    setSetupDecision(null);
    let outcome: PromptDeliveryOutcome | null = null;
    try {
      const remoteIssueUrl = remoteIssueUrlOf(request.issueUrl);
      const res = await rpc.invoke(
        'deck.worktree.create',
        {
          ...(request.cwd || targets?.cwd ? { cwd: request.cwd || (targets?.cwd ?? '') } : {}),
          ...(targets?.workspaceId ? { workspaceId: targets.workspaceId } : {}),
          ticketKey: request.ticketKey || 'demand',
          ...(request.title ? { title: request.title } : {}),
          prompt: cleanText,
          ...(agent.trim() ? { agent: agent.trim() } : {}),
          surface: launchSurface,
          ...(remoteIssueUrl ? { issueUrl: remoteIssueUrl } : {}),
          ...(baseBranchCheck.value ? { baseBranch: baseBranchCheck.value } : {}),
          autoFocus,
          ...(opts?.setupSkip ? { setup: 'skip' as const } : {}),
        },
        { timeoutMs: WORKTREE_TIMEOUT_MS },
      );
      if (res.ok) {
        if (saveAsWorkspaceDefault && onSaveWorkspaceOverride) {
          await onSaveWorkspaceOverride({
            defaultMode: 'ticket-worktree',
            ...(agent.trim() ? { agent: agent.trim() } : {}),
            launchSurface,
            autoFocus,
            ...(baseBranchCheck.value ? { baseBranch: baseBranchCheck.value } : {}),
          }).catch(() => {});
        }
        if (draftWorkspaceKey) draftStore.delete(draftWorkspaceKey, draftActionKey);
        outcome = {
          ok: true,
          via: 'new-session',
          ...(res.terminalId ? { id: res.terminalId } : {}),
          ...(res.focused !== undefined ? { focused: res.focused } : {}),
          ...(res.focusOutcome ? { focusOutcome: res.focusOutcome } : {}),
        };
      } else if (res.setupDecisionNeeded || res.status === 'setup_decision_needed') {
        setSetupDecision({ worktreeName: res.name, message: res.message });
      } else if (res.status === 'orphan_worktree' && res.orphanWorkspaceId) {
        onOrphanWorktree?.({
          workspaceId: res.orphanWorkspaceId,
          worktreeName: res.name,
          message: res.message,
          ticketKey: request.ticketKey,
        });
        const msg = res.message || t('Worktree 已创建，但智能体启动失败', 'Worktree created, but agent launch failed');
        lastErrorRef.current = msg;
        setSendError(msg);
      } else {
        const msg = res.message || t('Ticket Worktree 创建失败', 'Failed to create Ticket Worktree');
        lastErrorRef.current = msg;
        setSendError(msg);
      }
    } catch (err) {
      lastErrorRef.current = failureText(err);
      setSendError(lastErrorRef.current);
    }
    setSending(false);
    if (outcome) {
      lastErrorRef.current = null;
      onDone(outcome);
    }
  };

  const send = async (overrideMode?: DraftDispatchMode): Promise<void> => {
    let targetMode = overrideMode ?? mode;
    if (targetMode === 'ticket-worktree') {
      await sendWorktree();
      return;
    }
    // Double-check fail-closed multi-line guard (G3)
    if (targetMode === 'type' && !canSendTextSafely) {
      setMode('launch');
      targetMode = 'launch';
    }
    const payload = buildDeliverSendRequest({
      mode: targetMode,
      strategy: 'confirm',
      text: cleanText,
      cwd: request.cwd,
      targetsCwd: targets?.cwd,
      workspaceId: targets?.workspaceId,
      agent,
      terminalId,
      autoEnter,
      autoFocus,
      title: request.title,
      ticketKey: request.ticketKey,
      confirmBypass: true,
    });
    const payloadWithSurface = targetMode === 'launch' ? { ...payload, surface: launchSurface } : payload;
    await sendWithPayload(targetMode, payloadWithSurface);
  };

  const retryRelay = async (): Promise<void> => {
    const targetTerminalId = terminalId || request.suggestedTerminalId || '';
    if (targetTerminalId && canSendTextSafely) {
      const payload = buildDeliverSendRequest({
        mode: 'type',
        strategy: 'confirm',
        text: cleanText,
        cwd: request.cwd,
        targetsCwd: targets?.cwd,
        workspaceId: targets?.workspaceId,
        terminalId: targetTerminalId,
        autoEnter: true,
        autoFocus,
        title: request.title,
        ticketKey: request.ticketKey,
        confirmBypass: true,
      });
      await sendWithPayload('type', payload);
      return;
    }
    const payload = buildDeliverSendRequest({
      mode: 'launch',
      strategy: 'quick',
      text: cleanText,
      cwd: request.cwd,
      targetsCwd: targets?.cwd,
      workspaceId: targets?.workspaceId,
      agent,
      autoFocus,
      title: request.title,
      ticketKey: request.ticketKey,
      confirmBypass: true,
    });
    await sendWithPayload('launch', { ...payload, surface: launchSurface });
  };

  const copyPrompt = async (): Promise<void> => {
    if (!cleanText) return;
    let copied = false;
    try {
      if (onCopyText) {
        const res = await onCopyText(cleanText);
        copied = res !== false;
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(cleanText);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (copied) setCopiedPrompt(true);
  };

  const availableModes = targets?.modes ?? [];
  const canLaunch = availableModes.includes('launch') && Boolean(targets?.workspaceId);
  const terminals = targets?.terminals ?? [];
  const canType = availableModes.includes('type') && terminals.length > 0 && canSendTextSafely;
  const isGitProject = targets !== null ? targets.isGitProject !== false : true;
  const canWorktree = Boolean(targets?.workspaceId) && isGitProject;
  const concurrentWorktrees = targets?.concurrentWorktrees ?? 0;
  const concurrencyLevel = worktreeConcurrencyLevel(concurrentWorktrees);
  const concurrencyWarning = formatConcurrencyWarning(concurrentWorktrees, isZh ? 'zh' : 'en');
  const noTarget = targets !== null && !canLaunch && !(availableModes.includes('type') && terminals.length > 0) && !canWorktree;
  const isRelayFailed = relayErrorDetail !== null;
  const effectiveReason: ConfirmRequiredReason | undefined = isRelayFailed ? 'relay_failed' : request.confirmReason;
  const banner = reasonBannerText(effectiveReason, isZh, relayErrorDetail);
  const showMultilineTypeNote = !canSendTextSafely && (terminals.length > 0 || effectiveReason === 'multiline_relay_unavailable');

  return (
    <section
      className="orca-subview orca-delivery-subview"
      data-testid="orca-delivery-modal"
      data-orca-step="confirm"
      aria-labelledby="orca-delivery-title"
    >
      {/* 段 1：吸顶头栏 */}
      <header className="orca-subview-header orca-delivery-header">
        <button
          ref={backRef}
          type="button"
          className="ms-btn is-outline is-icon is-sm orca-subview-back"
          data-testid="orca-delivery-back"
          aria-label={t('返回', 'Back')}
          title={t('返回', 'Back')}
          onClick={cancel}
          disabled={sending}
        >
          <Icon name="arrow-left" />
        </button>
        <h2 id="orca-delivery-title" className="orca-subview-title orca-delivery-title">
          {formatHeaderTitle(request, isZh)}
        </h2>
        {hasRestoredDraft && (
          <button
            type="button"
            className="ms-btn is-ghost is-sm"
            data-testid="orca-delivery-reset-draft"
            onClick={resetDraft}
            disabled={sending}
          >
            {t('恢复原模板', 'Reset draft')}
          </button>
        )}
      </header>

      <div className="orca-subview-body orca-delivery-body">
        {/* 段 2：原因 / 恢复横幅（条件） */}
        {banner && (
          <Callout tone="info" compact testId="orca-delivery-reason">
            {banner}
          </Callout>
        )}

        {isRelayFailed && (
          <div
            className="orca-relay-recovery"
            role="group"
            aria-label={t('续写失败恢复操作', 'Relay failure recovery actions')}
            data-testid="orca-delivery-relay-recovery"
          >
            <button
              type="button"
              className="ms-btn is-primary is-sm"
              data-testid="orca-delivery-relay-new-terminal"
              disabled={sending || cleanText === '' || !canLaunch}
              onClick={() => void send('launch')}
            >
              {t('新开会话发送', 'Send in new session')}
            </button>
            <button
              type="button"
              className="ms-btn is-sm"
              data-testid="orca-delivery-relay-copy"
              disabled={cleanText === ''}
              onClick={() => void copyPrompt()}
            >
              {copiedPrompt ? t('已复制提示词', 'Copied') : t('复制提示词', 'Copy prompt')}
            </button>
            <button
              type="button"
              className="ms-btn is-sm"
              data-testid="orca-delivery-relay-retry"
              disabled={sending || cleanText === '' || (!terminalId && !request.suggestedTerminalId && !request.ticketKey)}
              onClick={() => void retryRelay()}
            >
              {t('重试', 'Retry')}
            </button>
          </div>
        )}

        {/* 段 3：核心决策区（提至首屏顶部） */}
        <div className="orca-field orca-decision-section" data-testid="orca-delivery-decision">
          <span className="orca-field-label">{t('派发目标', 'Dispatch Target')}</span>
          {targetsError && (
            <Callout tone="danger" compact testId="orca-delivery-targets-error">
              {t('无法读取可用目标：', 'Could not load targets: ')}{targetsError}
            </Callout>
          )}
          {noTarget && (
            <Callout tone="danger" compact testId="orca-delivery-targets-error">
              {t('当前工作区没有可用的送达目标。', 'The current workspace has no delivery target.')}
            </Callout>
          )}

          <div className="orca-choice-list" role="radiogroup" aria-label={t('送达方式', 'Delivery mode')}>
            <label
              className={`orca-choice${mode === 'launch' ? ' is-selected' : ''}`}
              data-testid="orca-delivery-mode-launch"
              data-available={canLaunch ? 'true' : 'false'}
            >
              <input
                type="radio"
                name="orca-delivery-mode"
                checked={mode === 'launch'}
                disabled={!canLaunch || sending}
                onChange={() => setMode('launch')}
              />
              <span className="orca-choice-title">{t('新会话', 'New session')}</span>
              <span className="orca-choice-desc">
                {canLaunch
                  ? t('在当前工作区新开智能体会话并自动提交提示词（多行安全）。', 'Opens a new agent session in this workspace and submits the prompt (multi-line safe).')
                  : t('不可用：当前工作区无法启动智能体。', 'Unavailable: this workspace cannot launch an agent.')}
              </span>
            </label>

            <label
              className={`orca-choice${mode === 'ticket-worktree' ? ' is-selected' : ''}`}
              data-testid="orca-delivery-mode-worktree"
              data-available={canWorktree ? 'true' : 'false'}
              title={!isGitProject ? t('仅 Git 仓库支持 Ticket Worktree', 'Ticket Worktree requires a Git repository') : undefined}
            >
              <input
                type="radio"
                name="orca-delivery-mode"
                checked={mode === 'ticket-worktree'}
                disabled={!canWorktree || sending}
                onChange={() => {
                  setMode('ticket-worktree');
                  setSetupDecision(null);
                }}
              />
              <span className="orca-choice-title">Ticket Worktree</span>
              <span className="orca-choice-desc">
                {!isGitProject
                  ? t('仅 Git 仓库支持 Ticket Worktree', 'Ticket Worktree requires a Git repository')
                  : canWorktree
                    ? t('为该工单创建或跳转独立 Git worktree 与会话并行推进。', 'Creates or jumps to an isolated Git worktree and session for this ticket.')
                    : t('不可用：当前工作区未就绪。', 'Unavailable: workspace is not ready.')}
              </span>
            </label>

            {canSendTextSafely && (
              <label
                className={`orca-choice${mode === 'type' ? ' is-selected' : ''}`}
                data-testid="orca-delivery-mode-type"
                data-available={canType ? 'true' : 'false'}
              >
                <input
                  type="radio"
                  name="orca-delivery-mode"
                  checked={mode === 'type'}
                  disabled={!canType || sending}
                  onChange={() => setMode('type')}
                />
                <span className="orca-choice-title">{t('已有终端（单行）', 'Existing terminal (single-line)')}</span>
                <span className="orca-choice-desc">
                  {terminals.length > 0 && availableModes.includes('type')
                    ? t('向已打开的空闲终端发送单行命令。', 'Sends a single-line prompt to an open idle terminal.')
                    : t('不可用：当前工作区没有打开的终端。', 'Unavailable: this workspace has no open terminal.')}
                </span>
              </label>
            )}
          </div>

          {showMultilineTypeNote && (
            <p className="orca-field-hint orca-multiline-note" data-testid="orca-delivery-multiline-note">
              {t(
                '当前提示词为多行或含待填项，已隐藏单行终端选项，请通过新会话或 Ticket Worktree 发送。',
                'Single-line existing terminal is hidden for multi-line or placeholder prompts; use New session or Ticket Worktree.',
              )}
            </p>
          )}

          {/* 联动参数 2 列网格（<360px 折单列，补齐 ticket-worktree 的 Surface 下拉，不夹带 D3 模型选择） */}
          {(mode === 'launch' || mode === 'ticket-worktree') && (
            <div className="orca-decision-grid" data-testid="orca-delivery-params-grid">
              {mode === 'ticket-worktree' && concurrencyWarning && (
                <div className="orca-decision-span-full">
                  <Callout
                    tone={concurrencyLevel === 'high' ? 'danger' : 'warning'}
                    compact
                    testId="orca-delivery-concurrency-warning"
                  >
                    {concurrencyWarning}
                  </Callout>
                </div>
              )}

              <div className="orca-field">
                <label className="orca-field-label" htmlFor="orca-delivery-agent">
                  {t('Agent', 'Agent')}
                </label>
                <AgentSelector
                  id="orca-delivery-agent"
                  testId="orca-delivery-agent"
                  value={agent}
                  agents={agentCatalog?.agents ?? []}
                  available={Boolean(agentCatalog?.available)}
                  locale={locale}
                  disabled={sending}
                  fallbackHint={agentCatalog?.detail}
                  onChange={setAgent}
                />
              </div>

              <div className="orca-field">
                <label className="orca-field-label" htmlFor="orca-delivery-surface">
                  {t('会话形态', 'Surface')}
                </label>
                <select
                  id="orca-delivery-surface"
                  className="orca-input"
                  data-testid="orca-delivery-surface"
                  value={launchSurface}
                  disabled={sending}
                  onChange={(event) => setLaunchSurface(event.target.value as LaunchSurfaceSetting)}
                >
                  <option value="auto">{t('跟随 Orca 设置（自动）', 'Follow Orca (Auto)')}</option>
                  <option value="chat">{t('Chat 会话', 'Chat session')}</option>
                  <option value="terminal">{t('终端会话', 'Terminal session')}</option>
                </select>
              </div>

              {mode === 'ticket-worktree' && (
                <div className="orca-field orca-decision-span-full">
                  <label className="orca-field-label" htmlFor="orca-delivery-base-branch">
                    {t('基线分支（留空默认项目主分支）', 'Base branch (leave blank for project default)')}
                  </label>
                  <input
                    id="orca-delivery-base-branch"
                    className="orca-input"
                    data-testid="orca-delivery-base-branch"
                    value={baseBranch}
                    placeholder={t('默认分支（留空省略）', 'Project default branch')}
                    onChange={(event) => setBaseBranch(event.target.value)}
                    spellCheck={false}
                    disabled={sending}
                  />
                  {!baseBranchCheck.ok && (
                    <Callout tone="danger" compact testId="orca-delivery-base-branch-error">
                      {baseBranchCheck.reason}
                    </Callout>
                  )}
                </div>
              )}
            </div>
          )}

          {mode === 'type' && canType && (
            <div className="orca-decision-grid" data-testid="orca-delivery-params-grid">
              <div className="orca-field orca-decision-span-full">
                <label className="orca-field-label" htmlFor="orca-delivery-terminal">
                  {t('终端', 'Terminal')}
                </label>
                <select
                  id="orca-delivery-terminal"
                  className="orca-input"
                  data-testid="orca-delivery-terminal"
                  value={terminalId}
                  onChange={(event) => setTerminalId(event.target.value)}
                >
                  {terminals.map((terminal) => (
                    <option key={terminal.id} value={terminal.id}>
                      {terminal.title ? `${terminal.id} · ${terminal.title}` : terminal.id}
                    </option>
                  ))}
                </select>
                <label className="orca-check">
                  <input
                    type="checkbox"
                    data-testid="orca-delivery-auto-enter"
                    checked={autoEnter}
                    onChange={(event) => setAutoEnter(event.target.checked)}
                  />
                  {t('输入后自动回车提交', 'Press Enter after typing')}
                </label>
              </div>
            </div>
          )}

          <div className="orca-decision-toggles">
            <label className="orca-check">
              <input
                type="checkbox"
                data-testid="orca-delivery-auto-focus"
                checked={autoFocus}
                onChange={(event) => setAutoFocus(event.target.checked)}
              />
              {t('派发后自动切焦到目标会话', 'Auto-focus target session after dispatch')}
            </label>
            {onSaveWorkspaceOverride && (
              <label className="orca-check">
                <input
                  type="checkbox"
                  data-testid="orca-delivery-save-override"
                  checked={saveAsWorkspaceDefault}
                  onChange={(event) => setSaveAsWorkspaceDefault(event.target.checked)}
                />
                {t('将本次目标 / Agent / 会话形态保存为工作区预设', 'Save target / Agent / Surface as workspace preset')}
              </label>
            )}
            {workspaceOverride && onResetWorkspaceOverride && (
              <div className="orca-field-row">
                <span className="orca-field-hint">
                  {t('当前工作区已启用派发预设', 'Workspace dispatch preset active')}
                </span>
                <button
                  type="button"
                  className="ms-btn is-ghost is-sm"
                  data-testid="orca-delivery-reset-override"
                  onClick={() => void onResetWorkspaceOverride()}
                >
                  {t('恢复跟随全局', 'Reset to global')}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* 段 4：Worktree 未决 setup 确认条（条件，紧贴核心决策区下方，G4） */}
        {setupDecision && (
          <div
            ref={setupDialogRef}
            className="orca-confirm-strip"
            role="alertdialog"
            tabIndex={-1}
            aria-labelledby="orca-wt-setup-title"
            data-testid="worktree-setup-alertdialog"
          >
            <div id="orca-wt-setup-title" className="orca-confirm-title">
              {t('该项目的 setup 脚本需要确认', 'Project setup script needs a decision')}
            </div>
            <p className="orca-confirm-desc">
              {t(
                `创建 ${setupDecision.worktreeName || 'Ticket Worktree'} 前，Orca 需要你决定如何处理项目的 setup 脚本（绝不会静默跳过）。`,
                `Before creating ${setupDecision.worktreeName || 'Ticket Worktree'}, Orca requires a decision on the project's setup script (never skipped silently).`,
              )}
            </p>
            <div className="orca-decision-actions">
              <button
                type="button"
                className="ms-btn is-primary is-sm"
                data-testid="worktree-setup-skip-btn"
                disabled={sending}
                onClick={() => void sendWorktree({ setupSkip: true })}
              >
                {t('跳过 setup 脚本创建', 'Skip setup & create')}
              </button>
              <button
                type="button"
                className="ms-btn is-sm"
                data-testid="worktree-setup-orca-btn"
                disabled={sending}
                onClick={() => {
                  setSetupDecision(null);
                  setSendError(t('请在 Orca 中完成 setup 脚本决策后再创建工作树。', 'Please resolve the setup script decision in Orca first.'));
                }}
              >
                {t('在 Orca 中处理', 'Handle in Orca')}
              </button>
            </div>
          </div>
        )}

        {/* 段 5：提示词限高/可折叠预览区（#69 微调 2：3 行预览用 margin 防 WebKit 第 4 行露头，展开随 scrollHeight 自增高） */}
        <div className="orca-field orca-prompt-section" data-testid="orca-delivery-prompt-section">
          <div className="orca-field-row orca-prompt-header">
            <label className="orca-field-label" htmlFor={promptExpanded ? 'orca-delivery-text' : undefined}>
              {t('提示词', 'Prompt')}
            </label>
            <div className="orca-prompt-header-meta">
              <span className="orca-field-hint" data-testid="orca-delivery-placeholder-count">
                {placeholderCount > 0
                  ? t(`共 ${placeholderCount} 处【待填】`, `${placeholderCount} slot(s) to fill in`)
                  : `${text.length} ${t('字', 'chars')}`}
              </span>
              <button
                type="button"
                className="ms-btn is-ghost is-sm orca-prompt-toggle-btn"
                data-testid="orca-delivery-prompt-toggle"
                aria-expanded={promptExpanded}
                onClick={() => {
                  if (!promptExpanded) focusEditorOnExpandRef.current = true;
                  setPromptExpanded((prev) => !prev);
                }}
              >
                <span>{promptExpanded ? t('收起', 'Collapse') : t('展开编辑', 'Edit')}</span>
                <Icon name={promptExpanded ? 'chevron-up' : 'chevron-down'} size={14} />
              </button>
            </div>
          </div>

          {promptExpanded ? (
            <div className="orca-highlight-editor orca-delivery-editor">
              <pre className="orca-highlight-layer" aria-hidden="true">{renderHighlighted(text)}{'\n'}</pre>
              <textarea
                ref={editorRef}
                id="orca-delivery-text"
                className="orca-highlight-input orca-delivery-textarea"
                data-testid="orca-delivery-text"
                rows={5}
                value={text}
                onChange={(event) => handleTextChange(event.target.value)}
                spellCheck={false}
              />
            </div>
          ) : (
            <button
              type="button"
              className="orca-prompt-preview-box"
              data-testid="orca-delivery-prompt-preview"
              title={t('点击展开编辑完整提示词', 'Click to expand and edit prompt')}
              onClick={() => {
                focusEditorOnExpandRef.current = true;
                setPromptExpanded(true);
              }}
            >
              <span className="orca-prompt-preview-text">
                {cleanText ? renderHighlighted(text) : t('（提示词为空，点击输入）', '(Empty prompt — click to enter)')}
              </span>
            </button>
          )}

          <p className="orca-field-hint orca-delivery-ws-line">
            {t('工作区：', 'Workspace: ')}
            <code className="orca-path">{targets?.cwd || request.cwd || t('（未选择）', '(none)')}</code>
          </p>
        </div>

        {/* 段 6：错误 Callout + 320px 单行并排吸底主动作栏（36px） */}
        {sendError && (
          <Callout tone="danger" compact testId="orca-delivery-error">
            {t('未送达：', 'Not delivered: ')}{sendError}
          </Callout>
        )}

        <div className="orca-subview-actions orca-delivery-actions">
          <button type="button" className="ms-btn orca-delivery-cancel-btn" data-testid="orca-delivery-cancel" onClick={cancel} disabled={sending}>
            {t('取消', 'Cancel')}
          </button>
          <button
            type="button"
            className="ms-btn is-primary orca-delivery-send-btn"
            data-testid="orca-delivery-send"
            disabled={
              sending
              || cleanText === ''
              || (mode === 'launch'
                ? !canLaunch
                : mode === 'ticket-worktree'
                  ? (!canWorktree || !baseBranchCheck.ok)
                  : !canType)
            }
            onClick={() => void send()}
          >
            {sending ? t('派发中…', 'Dispatching…') : (
              <>
                <Icon name="play" size={16} />
                <span>{t('确认派发', 'Confirm Dispatch')}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
}

export default DeliveryModal;
