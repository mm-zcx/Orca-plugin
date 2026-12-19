/**
 * 设置读取与 v0.1 → v0.2 迁移（spec §3.7 / §8.2）。
 *
 *   · `defaultDeliveryMode`：v0.1 的 `'launch'` / `'type'` 在读取时映射为 `'new-terminal'` / `'auto'`，
 *     并把规范化值写回宿主设置（写回失败不影响本次读取）；v0.2 三值原样返回；其余按 `'auto'`。
 *   · `deliveryAutoEnter`：v0.2 默认 `true`，只对未显式设置（非布尔）生效；显式 `false` 保留。
 *   · `defaultAgent`：非空字符串沿用，否则 `'claude'`。
 *
 * 面板仍按 v0.1 的两种送达方式（`launch` / `type`）工作：`'auto'` 沿用 v0.1 `'type'` 的行为，
 * `'new-terminal'` 沿用 `'launch'`，`'ticket-worktree'` 在 Ticket Worktree 切片落地前降级为 `'launch'`。
 * 迁移后的设置值通过 `deck.bootstrap` / `deck.deliver.targets` 的 `delivery.deliveryMode` 透出给面板。
 */
import type { JsonValue } from 'orca';
import type { OrcaWorkerApi } from 'orca/worker';
import type { DeliveryOptions } from './delivery.ts';
import type { DeliverMode, DeliveryModeSetting, EffortLevel, LaunchSurfaceSetting } from './orca-types.ts';

export const DELIVERY_MODE_SETTING_KEY = 'defaultDeliveryMode';
export const DELIVERY_AUTO_ENTER_SETTING_KEY = 'deliveryAutoEnter';
export const DISPATCH_AUTO_FOCUS_SETTING_KEY = 'dispatchAutoFocus';
export const DEFAULT_AGENT_SETTING_KEY = 'defaultAgent';
export const LAUNCH_SURFACE_SETTING_KEY = 'launchSurface';
export const DEFAULT_MODEL_SETTING_KEY = 'defaultModel';
export const DEFAULT_EFFORT_SETTING_KEY = 'defaultEffort';
export const NOTIFICATIONS_ENABLED_SETTING_KEY = 'notificationsEnabled';

export const DELIVERY_MODE_VALUES = ['auto', 'new-terminal', 'ticket-worktree'] as const;
export const LAUNCH_SURFACE_VALUES = ['auto', 'chat', 'terminal'] as const;
export const EFFORT_LEVEL_VALUES = ['', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export const DEFAULT_DELIVERY_MODE_SETTING: DeliveryModeSetting = 'auto';
export const DEFAULT_DELIVERY_AUTO_ENTER = true;
export const DEFAULT_DISPATCH_AUTO_FOCUS = true;
export const DEFAULT_AGENT = 'claude';
export const DEFAULT_LAUNCH_SURFACE: LaunchSurfaceSetting = 'auto';
export const DEFAULT_MODEL = '';
export const DEFAULT_EFFORT: EffortLevel = '';
export const DEFAULT_NOTIFICATIONS_ENABLED = true;

/** v0.1 枚举值到 v0.2 的映射（spec §8.2）。 */
export const DELIVERY_MODE_MIGRATION: Readonly<Record<'launch' | 'type', DeliveryModeSetting>> = Object.freeze({
  launch: 'new-terminal',
  type: 'auto',
});

export function isLegacyDeliveryMode(value: unknown): value is 'launch' | 'type' {
  return value === 'launch' || value === 'type';
}

/** 读旧值自动迁移：`'launch' → 'new-terminal'`、`'type' → 'auto'`；v0.2 三值原样；其余 `'auto'`。 */
export function migrateDeliveryModeSetting(value: unknown): DeliveryModeSetting {
  if (isLegacyDeliveryMode(value)) return DELIVERY_MODE_MIGRATION[value];
  if (value === 'new-terminal' || value === 'auto' || value === 'ticket-worktree') return value;
  return DEFAULT_DELIVERY_MODE_SETTING;
}

/** `deliveryAutoEnter`：显式布尔值保留，未显式设置时取 v0.2 默认 `true`。 */
export function migrateDeliveryAutoEnter(value: unknown): boolean {
  return typeof value === 'boolean' ? value : DEFAULT_DELIVERY_AUTO_ENTER;
}

/** `dispatchAutoFocus`：显式布尔值保留，未显式设置时取 v0.2 默认 `true`（spec §3.7 / §4.4 Step 4）。 */
export function migrateDispatchAutoFocus(value: unknown): boolean {
  return typeof value === 'boolean' ? value : DEFAULT_DISPATCH_AUTO_FOCUS;
}

/** v0.3 `launchSurface`：默认 `'auto'`（遵循 Orca 自身 Chat | CLI 选择）。 */
export function normalizeLaunchSurface(value: unknown): LaunchSurfaceSetting {
  if (value === 'auto' || value === 'chat' || value === 'terminal') return value;
  return DEFAULT_LAUNCH_SURFACE;
}

/** v0.3 `defaultModel`：修剪后的字符串，空串表示 Agent 默认。 */
export function normalizeDefaultModel(value: unknown): string {
  return typeof value === 'string' ? value.trim() : DEFAULT_MODEL;
}

/** v0.3 `defaultEffort`：仅接受枚举值，其余回落空串。 */
export function normalizeEffortLevel(value: unknown): EffortLevel {
  if (
    value === ''
    || value === 'low'
    || value === 'medium'
    || value === 'high'
    || value === 'xhigh'
    || value === 'max'
  ) {
    return value;
  }
  return DEFAULT_EFFORT;
}

/** v0.3 `notificationsEnabled`：未显式设置时默认 `true`。 */
export function normalizeNotificationsEnabled(value: unknown): boolean {
  return typeof value === 'boolean' ? value : DEFAULT_NOTIFICATIONS_ENABLED;
}

/** 设置值到面板送达方式的降级映射（面板载荷不变）。 */
export function toDeliverMode(setting: DeliveryModeSetting): DeliverMode {
  return setting === 'auto' ? 'type' : 'launch';
}

export interface DeliverySettingsSnapshot {
  options: DeliveryOptions;
  /** 读取时是否遇到了 v0.1 旧值（用于写回）。 */
  legacyMode: 'launch' | 'type' | null;
  /** `defaultAgent` 是否由宿主设置显式配置（否则为默认回退 `'claude'`）。 */
  defaultAgentExplicit?: boolean;
}

type SettingsReader = Pick<OrcaWorkerApi, 'settings'>['settings'];

async function readAll(settings: SettingsReader): Promise<Record<string, JsonValue>> {
  try {
    const values = await settings.get();
    return values && typeof values === 'object' ? values : {};
  } catch {
    return {};
  }
}

/** 读设置并迁移；宿主设置不可用时全部取 manifest 默认值。 */
export async function readDeliveryOptions(orca: Pick<OrcaWorkerApi, 'settings'>): Promise<DeliveryOptions> {
  return (await readDeliverySettings(orca)).options;
}

export async function readDeliverySettings(orca: Pick<OrcaWorkerApi, 'settings'>): Promise<DeliverySettingsSnapshot> {
  const values = await readAll(orca.settings);
  const mode = migrateDeliveryModeSetting(values[DELIVERY_MODE_SETTING_KEY]);
  const agent = values[DEFAULT_AGENT_SETTING_KEY];
  const defaultAgentExplicit = typeof agent === 'string' && agent.trim() !== '';
  return {
    options: {
      workspaces: [],
      defaultAgent: defaultAgentExplicit ? agent.trim() : DEFAULT_AGENT,
      defaultMode: toDeliverMode(mode),
      defaultAutoEnter: migrateDeliveryAutoEnter(values[DELIVERY_AUTO_ENTER_SETTING_KEY]),
      dispatchAutoFocus: migrateDispatchAutoFocus(values[DISPATCH_AUTO_FOCUS_SETTING_KEY]),
      deliveryMode: mode,
      launchSurface: normalizeLaunchSurface(values[LAUNCH_SURFACE_SETTING_KEY]),
      defaultModel: normalizeDefaultModel(values[DEFAULT_MODEL_SETTING_KEY]),
      defaultEffort: normalizeEffortLevel(values[DEFAULT_EFFORT_SETTING_KEY]),
      notificationsEnabled: normalizeNotificationsEnabled(values[NOTIFICATIONS_ENABLED_SETTING_KEY]),
    },
    legacyMode: isLegacyDeliveryMode(values[DELIVERY_MODE_SETTING_KEY]) ? values[DELIVERY_MODE_SETTING_KEY] : null,
    defaultAgentExplicit,
  };
}

/** 写入全局默认 Agent 到 Orca 宿主插件设置（严禁写入遗留 `settings.yaml`）。 */
export async function writeDefaultAgentSetting(
  orca: Pick<OrcaWorkerApi, 'settings'>,
  agent: string,
): Promise<string> {
  const trimmed = typeof agent === 'string' ? agent.trim() : '';
  if (!trimmed) {
    throw new Error('agent must be a non-empty string');
  }
  await orca.settings.set(DEFAULT_AGENT_SETTING_KEY, trimmed);
  return trimmed;
}

/**
 * 把迁移后的规范值写回宿主设置，让设置卡片直接显示新枚举。只对 v0.1 旧值触发一次，
 * 写回失败只记一条日志，不影响激活。
 */
export async function writeBackDeliveryMode(
  orca: Pick<OrcaWorkerApi, 'settings'>,
  snapshot: DeliverySettingsSnapshot,
  log: (message: string) => void,
): Promise<boolean> {
  if (!snapshot.legacyMode) return false;
  const migrated = snapshot.options.deliveryMode ?? migrateDeliveryModeSetting(snapshot.legacyMode);
  try {
    await orca.settings.set(DELIVERY_MODE_SETTING_KEY, migrated);
    log(`[deck] migrated defaultDeliveryMode '${snapshot.legacyMode}' -> '${migrated}'`);
    return true;
  } catch (err) {
    log(`[deck] could not write back migrated defaultDeliveryMode: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
