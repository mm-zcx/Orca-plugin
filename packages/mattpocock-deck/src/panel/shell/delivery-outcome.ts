// The decisions of the delivery view (T4), free of React so they run in Node tests: which target is
// preselected, what goes on the wire for `deck.deliver.send`, and how the worker's answer maps onto
// the outcome the calling feature awaits.
import type {
  DeliverMode,
  DeliverSendRequest,
  DeliverSendResult,
  DeliverTargetsData,
  FocusOutcome,
} from '../../../../../plugins/mattpocock-deck/src/orca-types.ts';
import type { DeliverPromptMode, PromptDeliveryOutcome } from './feature-props.ts';

/** A thrown error as one readable line (a `DeckRpcError` carries the worker's message). */
export function failureText(err: unknown): string {
  if (err && typeof err === 'object') {
    const record = err as { message?: unknown };
    if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
  }
  return String(err);
}

/**
 * Preselects a target: the caller's preference when the host offers it, else the host default, else
 * the first mode the host lists. Without targets (still loading) it is `launch`, as v0.1 showed.
 */
export function pickInitialMode(targets: DeliverTargetsData | null, preferred: DeliverPromptMode | undefined): DeliverMode {
  const available = targets?.modes ?? [];
  if (available.length === 0) return 'launch';
  if (preferred === 'new-session' && available.includes('launch')) return 'launch';
  if ((preferred === 'send' || preferred === 'context') && available.includes('type')) return 'type';
  return available.includes(targets?.defaultMode ?? 'launch') ? (targets?.defaultMode ?? 'launch') : (available[0] ?? 'launch');
}

export interface DeliverSendInput {
  readonly mode: DeliverMode;
  /** The trimmed prompt text. */
  readonly text: string;
  /** The workspace the caller named; wins over the host's (which may be absent, i.e. `null`). */
  readonly cwd?: string;
  readonly targetsCwd?: string | null;
  readonly workspaceId?: string | null;
  readonly agent?: string;
  readonly terminalId?: string;
  readonly autoEnter?: boolean;
  readonly autoFocus?: boolean;
  readonly title?: string;
  readonly ticketKey?: string;
  readonly strategy?: DeliverSendRequest['strategy'];
  readonly confirmBypass?: boolean;
}

/** The `deck.deliver.send` payload: launch sends an agent, type sends a terminal and the enter flag. */
export function buildDeliverSendRequest(input: DeliverSendInput): DeliverSendRequest {
  return {
    mode: input.mode,
    ...(input.strategy ? { strategy: input.strategy } : {}),
    ...(input.cwd || input.targetsCwd ? { cwd: input.cwd || (input.targetsCwd ?? '') } : {}),
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    ...(input.mode === 'launch' && input.agent?.trim() ? { agent: input.agent.trim() } : {}),
    ...(input.mode === 'type' && input.terminalId ? { terminalId: input.terminalId } : {}),
    text: input.text,
    ...(input.title ? { title: input.title } : {}),
    ...(input.ticketKey ? { ticketKey: input.ticketKey } : {}),
    ...(input.mode === 'type' ? { enter: input.autoEnter === true } : {}),
    ...(typeof input.autoFocus === 'boolean' ? { autoFocus: input.autoFocus } : {}),
    ...(input.confirmBypass === true ? { confirmBypass: true } : {}),
  };
}

/**
 * The outcome of an accepted send: a launch (or any answer the worker did not type) started a new
 * session, a typed answer was entered into a terminal. `null` when the worker refused.
 */
export function deliveryOutcomeOf(result: DeliverSendResult | null | undefined, mode: DeliverMode): PromptDeliveryOutcome | null {
  if (!result || result.ok !== true) return null;
  const via = result.mode === 'type' || mode === 'type' ? 'message' : 'new-session';
  return {
    ok: true,
    via,
    ...(result.launchKind ? { launchKind: result.launchKind } : {}),
    ...(result.terminalId ? { id: result.terminalId } : {}),
    ...(result.focused !== undefined ? { focused: result.focused } : {}),
    ...(result.focusOutcome ? { focusOutcome: result.focusOutcome } : {}),
    ...(result.jumpedBusy ? { jumpedBusy: true } : {}),
  };
}

/** Why a refused send failed, in the worker's words; `undefined` when the result is not a refusal. */
export function deliveryFailureText(result: DeliverSendResult | null | undefined, fallback: string): string | undefined {
  if (!result || result.ok === true) return undefined;
  return result.detail || fallback;
}

/** Spec §4.7：`terminal.focus` 返回值到人类可读 Toast 文案的映射。 */
export function focusOutcomeMessage(outcome: FocusOutcome | undefined, isZh: boolean): string | null {
  if (outcome === 'preempted') {
    return isZh ? '已派发，但焦点被其他操作接管' : 'Dispatched, but focus was preempted by another action';
  }
  if (outcome === 'terminal_exited') {
    return isZh ? '终端已退出，请重新派发' : 'Terminal exited; please dispatch again';
  }
  return null;
}
