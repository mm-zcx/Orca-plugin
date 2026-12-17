/**
 * plugins/mattpocock-deck/src/navigation-intent.ts —— 15 s 内存导航意图与 300 ms 存活确认握手（Spec §7.1 / §7.2 / M16）
 *
 * Host API 1.10 无 `panels.open` / `panels.reveal`，严禁盲切换右侧栏或越权 CLI 绕过面板契约。
 * 所有涉及面板导航的命令（`open-workroute`、`runChecks` 以及后续 `new-demand` / `run-skill`）统一走此三步握手：
 *   1. 双写：写入 15 s 内存 `pendingNavigationIntent` + `orca.panels.post('deck.navigate', intent)`；
 *   2. 存活确认：300 ms 内收到面板 `deck.intent.ack({ id })` 则清除意图并取消兜底；
 *      若 300 ms 内无 ack 且开启提示态兜底，则保留 15 s 意图并把 `deck-workroute` 切入 `accent` 提示态；
 *      点击提示态触发 `open-workroute` 时直接消费挂起意图的 `view`（不覆盖为 `'workroute'`），并立即退出提示态；
 *   3. 冷启动一次性消费：面板首次拉取 `deck.bootstrap` 时返回尚未过期的意图并立即清空。
 */
import crypto from 'node:crypto';
import type { OrcaWorkerApi } from 'orca/worker';
import type { NavigationIntent, NavigationIntentView } from './orca-types.ts';
import type { StatusBarLocale, StatusBarWorkRouteHint } from './status-bar.ts';

export const NAVIGATION_INTENT_TTL_MS = 15_000;
export const NAVIGATION_ACK_WINDOW_MS = 300;

interface IntentCopy {
  readonly labelZh: string;
  readonly labelEn: string;
  readonly viewZh: string;
  readonly viewEn: string;
}

const INTENT_LABELS: Readonly<Record<NavigationIntentView, IntentCopy>> = {
  workroute: { labelZh: '打开 WorkRoute', labelEn: 'Open WorkRoute', viewZh: 'WorkRoute', viewEn: 'WorkRoute' },
  'new-demand': { labelZh: '新建需求', labelEn: 'New Demand', viewZh: '新建需求', viewEn: 'New Demand' },
  'skill-quick-pick': { labelZh: '运行技能', labelEn: 'Run Skill', viewZh: '运行技能', viewEn: 'Run Skill' },
  checks: { labelZh: '环境检查', labelEn: 'Checks', viewZh: '环境检查', viewEn: 'Checks' },
  board: { labelZh: '工单看板', labelEn: 'Board', viewZh: '工单看板', viewEn: 'Board' },
  'map-v2': { labelZh: '地图 V2', labelEn: 'Map V2', viewZh: '地图 V2', viewEn: 'Map V2' },
  skills: { labelZh: '技能管理', labelEn: 'Skills', viewZh: '技能管理', viewEn: 'Skills' },
  settings: { labelZh: '插件配置', labelEn: 'Settings', viewZh: '插件配置', viewEn: 'Settings' },
};

export function navigationIntentHint(view: NavigationIntentView, locale: StatusBarLocale): StatusBarWorkRouteHint {
  const copy = INTENT_LABELS[view] ?? INTENT_LABELS.workroute;
  return locale === 'en'
    ? { label: copy.labelEn, view: copy.viewEn }
    : { label: copy.labelZh, view: copy.viewZh };
}

export interface NavigationIntentDispatchInput {
  readonly view: NavigationIntentView;
  readonly filter?: string;
  readonly ticketKey?: string;
  /** 是否在 300 ms 无 ack 后驱动 `deck-workroute` 进入 `accent` 提示态（默认 true；`runChecks` 传 false）。 */
  readonly showWorkRouteHint?: boolean;
}

export interface NavigationIntentControllerDeps {
  readonly orca: Pick<OrcaWorkerApi, 'panels'>;
  readonly onHintChange: () => void;
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly ackWindowMs?: number;
  readonly createId?: () => string;
}

export interface NavigationIntentController {
  dispatch(input: NavigationIntentDispatchInput): NavigationIntent;
  /**
   * 对应 `mattpocock-deck.open-workroute`（§7.1 / §7.2）：
   * 若存在未过期挂起意图，则保留并消费该意图的 `view`（而不是覆盖为 `'workroute'`）；否则发起 `'workroute'` 意图。
   */
  openWorkRouteOrConsumePending(): NavigationIntent;
  ack(id: string): boolean;
  consumeForBootstrap(): NavigationIntent | null;
  currentHint(locale: StatusBarLocale): StatusBarWorkRouteHint | null;
  peekPending(): NavigationIntent | null;
  dispose(): void;
}

export function createNavigationIntentController(deps: NavigationIntentControllerDeps): NavigationIntentController {
  const now = deps.now ?? (() => Date.now());
  const ttlMs = deps.ttlMs ?? NAVIGATION_INTENT_TTL_MS;
  const ackWindowMs = deps.ackWindowMs ?? NAVIGATION_ACK_WINDOW_MS;
  const createId = deps.createId ?? (() => crypto.randomUUID());

  let pending: NavigationIntent | null = null;
  let hintActive = false;
  let ackTimer: NodeJS.Timeout | undefined;
  let expiryTimer: NodeJS.Timeout | undefined;
  let disposed = false;

  const cancelTimers = (): void => {
    if (ackTimer !== undefined) {
      clearTimeout(ackTimer);
      ackTimer = undefined;
    }
    if (expiryTimer !== undefined) {
      clearTimeout(expiryTimer);
      expiryTimer = undefined;
    }
  };

  const notifyHintChange = (): void => {
    if (!disposed) deps.onHintChange();
  };

  const clearState = (notifyIfHintChanged: boolean): void => {
    const wasHint = hintActive;
    cancelTimers();
    pending = null;
    hintActive = false;
    if (notifyIfHintChanged && wasHint) notifyHintChange();
  };

  const expireIfStale = (notifyIfHintChanged: boolean): boolean => {
    if (!pending) return false;
    if (pending.expiresAt > now()) return false;
    clearState(notifyIfHintChanged);
    return true;
  };

  const dispatch = (input: NavigationIntentDispatchInput): NavigationIntent => {
    const wasHint = hintActive;
    cancelTimers();
    hintActive = false;
    const intent: NavigationIntent = {
      id: createId(),
      view: input.view,
      ...(typeof input.filter === 'string' && input.filter !== '' ? { filter: input.filter } : {}),
      ...(typeof input.ticketKey === 'string' && input.ticketKey !== '' ? { ticketKey: input.ticketKey } : {}),
      expiresAt: now() + ttlMs,
    };
    if (disposed) return intent;
    pending = intent;
    if (wasHint) notifyHintChange();

    deps.orca.panels.post('deck.navigate', intent);

    if (input.showWorkRouteHint !== false) {
      ackTimer = setTimeout(() => {
        ackTimer = undefined;
        if (disposed || pending?.id !== intent.id) return;
        if (pending.expiresAt <= now()) {
          clearState(true);
          return;
        }
        hintActive = true;
        notifyHintChange();
      }, Math.max(0, ackWindowMs));
      ackTimer.unref?.();
    }

    expiryTimer = setTimeout(() => {
      expiryTimer = undefined;
      if (disposed || pending?.id !== intent.id) return;
      clearState(true);
    }, Math.max(0, ttlMs));
    expiryTimer.unref?.();

    return intent;
  };

  const openWorkRouteOrConsumePending = (): NavigationIntent => {
    expireIfStale(true);
    if (pending) {
      const existing = pending;
      const wasHint = hintActive;
      // 点击提示态消费挂起意图：保留挂起意图的 view 并立即退出提示态（不再重新进入提示态循环），
      // 同时重发 deck.navigate（面板若可见立即切视图并 ack；若刚打开则由 deck.bootstrap 一次性消费）。
      return dispatch({
        view: existing.view,
        filter: existing.filter,
        ticketKey: existing.ticketKey,
        showWorkRouteHint: !wasHint,
      });
    }
    return dispatch({ view: 'workroute', showWorkRouteHint: true });
  };

  return {
    dispatch,
    openWorkRouteOrConsumePending,
    ack(id: string): boolean {
      if (disposed || typeof id !== 'string' || id === '') return false;
      expireIfStale(true);
      if (!pending || pending.id !== id) return false;
      clearState(true);
      return true;
    },
    consumeForBootstrap(): NavigationIntent | null {
      if (disposed) return null;
      expireIfStale(true);
      if (!pending) return null;
      const consumed = pending;
      clearState(true);
      return consumed;
    },
    currentHint(locale: StatusBarLocale): StatusBarWorkRouteHint | null {
      if (disposed) return null;
      expireIfStale(false);
      if (!hintActive || !pending) return null;
      return navigationIntentHint(pending.view, locale);
    },
    peekPending(): NavigationIntent | null {
      expireIfStale(false);
      return pending ? { ...pending } : null;
    },
    dispose(): void {
      disposed = true;
      cancelTimers();
      pending = null;
      hintActive = false;
    },
  };
}
