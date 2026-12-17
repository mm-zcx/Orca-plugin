/**
 * Worker 侧数据目录解析：v0.2 §8.1 的唯一规则
 *   显式参数（无）→ 环境变量 `ORCA_MPD_DATA_DIR` → 设置 `dataDir` → 默认 `<home>/.orca/mattpocock-deck`
 *
 * 这是 `packages/mattpocock-deck/src/shared/plugin-data-dir.ts`（`resolveDeckDataDir`）的可安装副本：
 * 插件目录是唯一随安装发布的代码，不能反向依赖构建工作区，所以两边各持一份，
 * 由 `packages/mattpocock-deck/tests/deck-data-dir.test.mts` 的对照用例守住一致。
 *
 * MCP 进程读不到宿主设置，manifest 的 MCP 启动行因此只能看环境变量、指针文件和默认目录。Worker 激活时
 * 把「设置这一级」的结果写成指针文件 `<home>/.orca/mattpocock-deck/data-dir.json`，启动行据此跟随，
 * 两边于是按同一条规则（环境变量 → 设置 → 默认）落到同一个目录，修掉 v0.1「只改设置不改环境变量时
 * Worker 与 MCP 分叉」的缺陷。指针读写各有一份：Worker 侧在本文件，MCP 侧在
 * packages/mattpocock-deck/src/mcp/data-dir-pointer.ts 与启动行内联脚本，形状统一为 `{ "dataDir": "<绝对路径>" }`。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { OrcaWorkerApi } from 'orca/worker';

export const DATA_DIR_ENV = 'ORCA_MPD_DATA_DIR';
export const DATA_DIR_SETTING_KEY = 'dataDir';
export const DATA_DIR_POINTER_FILE = 'data-dir.json';
export const DATA_DIR_SEGMENTS = ['.orca', 'mattpocock-deck'] as const;

export type DataDirSource = 'env' | 'setting' | 'default';

export interface DataDirResolution {
  /** 绝对路径（已 `path.resolve`）。 */
  dataDir: string;
  source: DataDirSource;
}

export type EnvLookup = Record<string, string | undefined> | { get(name: string): string | undefined | null };

function readEnv(env: EnvLookup | null | undefined, key: string): string {
  if (!env) return '';
  if (typeof (env as { get?: unknown }).get === 'function') {
    const val = (env as { get(name: string): string | undefined | null }).get(key);
    return typeof val === 'string' ? val.trim() : '';
  }
  const raw = (env as Record<string, string | undefined>)[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

/** 真实主目录：测试与开发用 `ORCA_MPD_REAL_HOME` 注入，否则取系统主目录。 */
export function resolveRealHomeDir(env: EnvLookup | null | undefined = process.env): string {
  const injected = readEnv(env, 'ORCA_MPD_REAL_HOME');
  return injected ? path.resolve(injected) : os.homedir();
}

/** 默认数据目录 `<homeDir>/.orca/mattpocock-deck`。 */
export function defaultDataDir(homeDir: string): string {
  return path.join(homeDir, ...DATA_DIR_SEGMENTS);
}

/** 指针文件路径 `<homeDir>/.orca/mattpocock-deck/data-dir.json`。 */
export function dataDirPointerPath(homeDir: string): string {
  return path.join(defaultDataDir(homeDir), DATA_DIR_POINTER_FILE);
}

/** 设置值展开：`~` → 主目录，`~/x` → `<homeDir>/x`，其余 `path.resolve`；空值返回空串。 */
export function expandDataDirSetting(setting: string | null | undefined, homeDir: string): string {
  const raw = typeof setting === 'string' ? setting.trim() : '';
  if (!raw) return '';
  if (raw === '~') return path.resolve(homeDir);
  if (raw === '~/' || raw === '~\\') return path.resolve(homeDir);
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.resolve(path.join(homeDir, raw.slice(2)));
  return path.resolve(raw);
}

/** 纯规则：环境变量 → 设置 → 默认。 */
export function resolveDataDirRule(options: { env?: EnvLookup | null; setting?: string | null; homeDir: string }): DataDirResolution {
  const injected = readEnv(options.env, DATA_DIR_ENV);
  if (injected) return { dataDir: path.resolve(injected), source: 'env' };
  const fromSetting = expandDataDirSetting(options.setting, options.homeDir);
  if (fromSetting) return { dataDir: fromSetting, source: 'setting' };
  return { dataDir: defaultDataDir(options.homeDir), source: 'default' };
}

/**
 * Worker 激活时解析数据目录。`settings:own` 不可用或读取出错时按未设置处理，落到默认目录。
 */
export async function resolveDataDir(
  orca: Pick<OrcaWorkerApi, 'settings'>,
  env: EnvLookup | null | undefined = process.env,
  homeDir: string = resolveRealHomeDir(env),
): Promise<DataDirResolution> {
  let setting: string | null = null;
  try {
    const custom = await orca.settings.get(DATA_DIR_SETTING_KEY);
    if (typeof custom === 'string') setting = custom;
  } catch {
    // settings:own unavailable: the setting level is skipped
  }
  return resolveDataDirRule({ env, setting, homeDir });
}

/**
 * 把解析结果同步给 MCP 启动行：设置级生效且不是默认目录时写指针；回到默认目录时删指针
 * （设置被清空、或被显式设成默认目录都算）；环境变量级不碰指针——环境变量由启动方自己继承，
 * 测试与开发环境因此绝不会写主目录。
 * 写失败只返回 'failed'，绝不抛错、绝不影响激活。
 */
export async function syncDataDirPointer(resolution: DataDirResolution, homeDir: string): Promise<'written' | 'removed' | 'untouched' | 'failed'> {
  const pointer = dataDirPointerPath(homeDir);
  const base = defaultDataDir(homeDir);
  if (resolution.source === 'setting' && resolution.dataDir !== base) {
    try {
      await fs.mkdir(path.dirname(pointer), { recursive: true });
      const tmp = `${pointer}.${process.pid}.tmp`;
      await fs.writeFile(tmp, `${JSON.stringify({ dataDir: resolution.dataDir })}\n`, 'utf8');
      await fs.rename(tmp, pointer);
      return 'written';
    } catch {
      return 'failed';
    }
  }
  if (resolution.source === 'default' || (resolution.source === 'setting' && resolution.dataDir === base)) {
    try {
      await fs.rm(pointer, { force: true });
      return 'removed';
    } catch {
      return 'failed';
    }
  }
  return 'untouched';
}
