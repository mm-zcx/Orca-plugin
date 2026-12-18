// src/desktop-actions.ts —— v0.2 §7.4 的桌面动作（工单 #15）：把一个工作区相对路径交给 Orca 的 `editor.open`，
// 只接受白名单内的文件。它取代了旧的 shell 域 openPath 路由：那是一条静默的系统 `open`，任何路径都能丢给 OS；
// `editor.open` 只开 Orca 自己的编辑器标签，而且这里再加四道闸，让 `.env`、密钥与工作区之外的东西连边都摸不到。
//
// 四道闸（规范 §7.4 `editor.open` 行，顺序即执行顺序）：
//   ② 相对路径格式护栏：拒绝前导 `/`、Windows 盘符、`..`、`.`、反斜杠、空片段、控制字符、长度 > 1,024；
//   ④ 路径白名单：`.scratch/**/*.md`（探索目录、本地 Markdown 工单、handoff）、根目录 `AGENTS.md` / `CLAUDE.md` /
//      `GLOSSARY.md`、`docs/agents/**`、`docs/adr/**`、工作区内技能 `.claude` / `.agents` / `.agent` 下 `skills/<name>/SKILL.md`；
//      用户级技能（`~/.claude/skills`、`~/.agents/skills`）永远不在这里出现，由面板内置阅读器 `deck.skills.readDoc` 承接；
//   ③ `fs.realpath` 落在规范工作区根内且为普通文件（防符号链接越界）；
//   ① `cwd` 必须命中宿主 `workspace.list` 的本地工作区，拿到 `workspaceId` 才调 `editor.open`。
//
// 禁区：不调 `commands.run`、不调任何 host-admin 接口、不 spawn `orca` CLI；绝不静默调起系统 `open`。
// 宿主拒绝（`unavailable`、`action_failed` 等）如实回报，面板据此给出提示并附「复制工作区相对路径」。
import fs from 'node:fs/promises';
import path from 'node:path';
import type { OrcaWorkerApi } from 'orca/worker';
import type {
  ApiErr,
  ApiErrorCode,
  ApiOk,
  ApiResult,
  DesktopOpenFileData,
  DesktopOpenFileRequest,
} from './deck-contract.d.ts';
import type { LocalOrcaWorkspace, OpenChecksRequest, OpenChecksResult } from './orca-types.ts';

/** 规范 §7.4 ②：相对路径长度上限。 */
export const EDITOR_OPEN_MAX_PATH_LENGTH = 1_024;

const SKILL_FILE = 'SKILL.md';
const ROOT_DOC_FILES: ReadonlySet<string> = new Set(['AGENTS.md', 'CLAUDE.md', 'GLOSSARY.md']);
const DOCS_PARENT = 'docs';
const DOCS_DIRS: ReadonlySet<string> = new Set(['agents', 'adr']);
const SCRATCH_DIR = '.scratch';
const WORKSPACE_SKILL_DIRS: ReadonlySet<string> = new Set(['.claude', '.agents', '.agent']);
// 与 skill-installer.ts 的 SKILL_NAME_PATTERN 同族，另放宽大小写与下划线：别的工具装进工作区的技能目录名也要能读。
const SKILL_DIR_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const WINDOWS_DRIVE = /^[A-Za-z]:/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export const DESKTOP_OPEN_FILE_MESSAGES = Object.freeze({
  notObject: '请求体必须是 JSON 对象',
  missingCwd: '缺少工作区目录（cwd）',
  missingPath: '缺少要打开的文件路径（path）',
  format: '只接受工作区相对路径（不含前导 /、盘符、..、.、反斜杠或控制字符，长度 ≤ 1,024）',
  whitelist:
    '仅限白名单内的文件：.scratch 探索目录下的 Markdown、AGENTS.md / CLAUDE.md / GLOSSARY.md、docs/agents、docs/adr 与工作区内技能的 SKILL.md',
  missing: '文件不存在',
  notFile: '不是普通文件',
  escapes: '指向工作区之外的位置，已被拒绝',
  cwdMissing: '工作区目录不存在或不是有效目录',
  notListed: '不是 Orca 已打开的本地工作区，无法在编辑器中打开',
  truncated: '（工作区列表已截断）',
  hostUnsupported: '当前宿主不支持 editor.open（需要桌面版 Orca）',
  hostUnavailable: 'Orca 桌面编辑器当前不可用',
  noPermission: '插件缺少 workspace:write 权限，无法在编辑器中打开文件',
});

export interface DesktopActionsDeps {
  readonly orca: Pick<OrcaWorkerApi, 'host'>;
  readonly apiOk: <T>(data: T) => ApiOk<T>;
  readonly apiErr: (code: ApiErrorCode, message: string, opts?: { retryable?: boolean; detail?: Record<string, unknown> }) => ApiErr;
  /** 规范化工作区路径（解析符号链接、按平台统一大小写），与宿主 `workspace.list` 的行比对用。 */
  readonly canonicalKey: (raw: string) => Promise<string>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 规范 §7.4 ② 的格式护栏。返回拒绝原因，格式合格返回 null。
 * 只看形状，不看文件系统：合格的形状才会进白名单判断。
 */
export function desktopPathFormatProblem(relativePath: string): string | null {
  if (relativePath.length === 0) return DESKTOP_OPEN_FILE_MESSAGES.missingPath;
  if (relativePath.length > EDITOR_OPEN_MAX_PATH_LENGTH) return `${DESKTOP_OPEN_FILE_MESSAGES.format}（超长：${relativePath.length} > ${EDITOR_OPEN_MAX_PATH_LENGTH}）`;
  if (CONTROL_CHARS.test(relativePath)) return `${DESKTOP_OPEN_FILE_MESSAGES.format}（含控制字符）`;
  if (relativePath.includes('\\')) return `${DESKTOP_OPEN_FILE_MESSAGES.format}（含反斜杠）`;
  if (relativePath.startsWith('/')) return `${DESKTOP_OPEN_FILE_MESSAGES.format}（前导 /）`;
  if (WINDOWS_DRIVE.test(relativePath)) return `${DESKTOP_OPEN_FILE_MESSAGES.format}（Windows 盘符）`;
  const segments = relativePath.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return `${DESKTOP_OPEN_FILE_MESSAGES.format}（含空片段、. 或 ..）`;
  }
  return null;
}

/**
 * 规范 §7.4 ④ 的路径白名单。输入必须是已通过格式护栏的工作区相对路径。
 * 首段之外的隐藏片段（以 `.` 开头）一律拒绝：`.scratch/.git/x.md`、`docs/adr/.env.md` 都不开。
 */
export function isEditorOpenPath(relativePath: string): boolean {
  if (desktopPathFormatProblem(relativePath) !== null) return false;
  const segments = relativePath.split('/');
  const last = segments[segments.length - 1]!;
  const markdown = (name: string): boolean => name.toLowerCase().endsWith('.md');
  if (segments.slice(1).some((segment) => segment.startsWith('.'))) return false;
  if (segments.length === 1) return ROOT_DOC_FILES.has(segments[0]!);
  const [head, second, third, fourth] = segments as [string, string, string?, string?];
  if (head === DOCS_PARENT && DOCS_DIRS.has(second)) return segments.length >= 3 && markdown(last);
  if (head === SCRATCH_DIR) return segments.length >= 2 && markdown(last);
  if (WORKSPACE_SKILL_DIRS.has(head)) {
    return segments.length === 4 && second === 'skills' && SKILL_DIR_NAME.test(third ?? '') && fourth === SKILL_FILE;
  }
  return false;
}

function isInsideDir(rootDir: string, candidate: string): boolean {
  return candidate !== rootDir && candidate.startsWith(rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep);
}

interface ListedWorkspace {
  id: string;
  path: string;
  hostId: string | null;
}

/** 规范 §7.4 ①：`hostId` 为 `local` 或 null（本机的项目组目录）才算本地工作区；`ssh:` / `runtime:` 不开。 */
function isLocalHostId(hostId: string | null): boolean {
  return hostId === null || hostId === 'local';
}

interface WorkspaceMatch {
  readonly id: string;
  /** The matched workspace root as it is on this disk; the editor path is relative to it, not to `cwd`. */
  readonly rootReal: string;
}

/**
 * `cwd` 命中 `workspace.list` 里的哪一条本地工作区。两侧都用两把钥匙比对：引擎的 `canonicalKey`（分隔符、
 * 大小写归一，并锚到工作区记录所在的根）与 `fs.realpath`（符号链接的目录在 Orca 列表里可能是链接写法）。
 * 任一把相等即命中，按列表顺序取第一条。
 */
async function findLocalWorkspace(
  rows: readonly ListedWorkspace[],
  realCwd: string,
  canonicalKey: (raw: string) => Promise<string>,
): Promise<WorkspaceMatch | null> {
  const cwdKeys = new Set([await canonicalKey(realCwd).catch(() => realCwd), realCwd]);
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id || typeof row.path !== 'string' || !row.path) continue;
    if (!isLocalHostId(row.hostId)) continue;
    const rowReal = await fs.realpath(row.path).catch(() => null);
    const rowKeys = new Set([await canonicalKey(row.path).catch(() => row.path), rowReal ?? row.path]);
    if (rowKeys.size > 0 && Array.from(rowKeys).some((key) => cwdKeys.has(key))) {
      return { id: row.id, rootReal: rowReal ?? realCwd };
    }
  }
  return null;
}

function hostFailure(deps: DesktopActionsDeps, err: unknown, label: string, relativePath: string): ApiErr {
  const record = isPlainObject(err) ? err : {};
  const code = typeof record.code === 'string' ? record.code : '';
  const rawMessage = typeof record.message === 'string' && record.message.trim() ? record.message.trim() : label;
  const message = rawMessage.split('\n')[0]!.slice(0, 300);
  const detail: Record<string, unknown> = { path: relativePath, ...(code ? { hostCode: code } : {}) };
  if (code === 'unavailable') return deps.apiErr('runtime_unavailable', `${label}：${DESKTOP_OPEN_FILE_MESSAGES.hostUnavailable}（${message}）`, { detail });
  if (code === 'invalid_params' || code === 'invalid_request') return deps.apiErr('invalid_input', `${label}：${message}`, { detail });
  if (code === 'not_permitted' || code === 'capability_denied') return deps.apiErr('internal', `${label}：${DESKTOP_OPEN_FILE_MESSAGES.noPermission}`, { detail });
  return deps.apiErr('internal', `${label}：${message}`, { detail });
}

/**
 * `deck.desktop.openFile` 的全部行为：校验 → 白名单 → 文件系统核对 → 命中本地工作区 → `editor.open`。
 * 成功返回 `{ opened: true, path }`；任何拒绝都是 `ok: false`，`error.message` 说明原因，`error.detail.path` 是被拒的路径，
 * 面板据此附「复制路径」。
 */
export async function openFileInEditor(deps: DesktopActionsDeps, req: unknown): Promise<ApiResult<DesktopOpenFileData>> {
  if (!isPlainObject(req)) return deps.apiErr('invalid_input', DESKTOP_OPEN_FILE_MESSAGES.notObject);
  const cwd = typeof req.cwd === 'string' ? req.cwd : '';
  const relativePath = typeof req.path === 'string' ? req.path : '';
  if (!cwd.trim()) return deps.apiErr('invalid_input', DESKTOP_OPEN_FILE_MESSAGES.missingCwd);
  if (relativePath.length === 0) return deps.apiErr('invalid_input', DESKTOP_OPEN_FILE_MESSAGES.missingPath);

  // ② 格式护栏
  const format = desktopPathFormatProblem(relativePath);
  if (format !== null) return deps.apiErr('invalid_input', `无法在编辑器中打开「${relativePath}」：${format}`, { detail: { path: relativePath, reason: 'format' } });

  // ④ 白名单（先于文件系统：不在白名单里的路径连 stat 都不做）
  if (!isEditorOpenPath(relativePath)) {
    return deps.apiErr('invalid_input', `不允许在编辑器中打开「${relativePath}」：${DESKTOP_OPEN_FILE_MESSAGES.whitelist}`, {
      detail: { path: relativePath, reason: 'whitelist' },
    });
  }

  // ③ 规范工作区根 + realpath 落于根内且为普通文件
  let realCwd: string;
  try {
    realCwd = await fs.realpath(cwd);
  } catch {
    return deps.apiErr('workspace_not_found', `${DESKTOP_OPEN_FILE_MESSAGES.cwdMissing}：${cwd}`, { detail: { path: relativePath } });
  }
  if (!(await fs.stat(realCwd).catch(() => null))?.isDirectory()) {
    return deps.apiErr('workspace_not_found', `${DESKTOP_OPEN_FILE_MESSAGES.cwdMissing}：${cwd}`, { detail: { path: relativePath } });
  }
  let realTarget: string;
  try {
    realTarget = await fs.realpath(path.join(realCwd, ...relativePath.split('/')));
  } catch {
    return deps.apiErr('invalid_input', `${DESKTOP_OPEN_FILE_MESSAGES.missing}：${relativePath}`, { detail: { path: relativePath, reason: 'missing' } });
  }
  if (!isInsideDir(realCwd, realTarget)) {
    return deps.apiErr('invalid_input', `「${relativePath}」${DESKTOP_OPEN_FILE_MESSAGES.escapes}`, { detail: { path: relativePath, reason: 'escapes' } });
  }
  if (!(await fs.stat(realTarget).catch(() => null))?.isFile()) {
    return deps.apiErr('invalid_input', `「${relativePath}」${DESKTOP_OPEN_FILE_MESSAGES.notFile}`, { detail: { path: relativePath, reason: 'not-file' } });
  }

  // ① 命中宿主的本地工作区
  const label = '在 Orca 编辑器中打开文件失败';
  if (!deps.orca.host.has('editor.open') || !deps.orca.host.has('workspace.list')) {
    return deps.apiErr('runtime_unavailable', `${label}：${DESKTOP_OPEN_FILE_MESSAGES.hostUnsupported}`, { detail: { path: relativePath } });
  }
  let listed: { workspaces?: unknown; truncated?: unknown };
  try {
    listed = (await deps.orca.host.call('workspace.list')) as { workspaces?: unknown; truncated?: unknown };
  } catch (err) {
    return hostFailure(deps, err, `${label}（读取 Orca 工作区列表失败）`, relativePath);
  }
  const rows = Array.isArray(listed?.workspaces) ? (listed.workspaces as readonly ListedWorkspace[]) : [];
  const listed_truncated = listed?.truncated === true;
  const match = await findLocalWorkspace(rows, realCwd, deps.canonicalKey);
  if (!match) {
    return deps.apiErr('workspace_not_found', `${label}：「${cwd}」${DESKTOP_OPEN_FILE_MESSAGES.notListed}${listed_truncated ? DESKTOP_OPEN_FILE_MESSAGES.truncated : ''}`, {
      detail: { path: relativePath, reason: 'workspace-not-listed' },
    });
  }

  // 宿主调用：唯一一处，参数就是规范 §6.7 的 `{ workspaceId, path }`。`path` 以命中的工作区根为基准：
  // `cwd` 就是那一条时与请求一致；`cwd` 是其子目录时补上前缀，宿主才找得到同一个文件。
  const editorPath = isInsideDir(match.rootReal, realTarget)
    ? path.relative(match.rootReal, realTarget).split(path.sep).join('/')
    : relativePath;
  try {
    await deps.orca.host.call('editor.open', { workspaceId: match.id, path: editorPath });
  } catch (err) {
    return hostFailure(deps, err, label, relativePath);
  }
  return deps.apiOk<DesktopOpenFileData>({ opened: true, path: editorPath });
}

/**
 * v0.3 M3：一键切换目标工作区并唤起 Orca 原生右侧栏 PR Checks 面板（复用既有 `workspace:write` 权限）。
 * 仅在用户显式点击「查看 PR Checks」按钮时触发，绝不在后台盲目 toggle。
 */
export async function openOrcaChecksPanel(
  deps: {
    readonly orca: Pick<OrcaWorkerApi, 'host'> & { readonly grantedCapabilities?: readonly string[] };
    readonly workspaces: readonly LocalOrcaWorkspace[];
    readonly focusedWorkspaceId: string | null;
  },
  req?: OpenChecksRequest,
): Promise<OpenChecksResult> {
  if (
    !deps.orca.host.has('commands.run')
    || (Array.isArray(deps.orca.grantedCapabilities) && !deps.orca.grantedCapabilities.includes('workspace:write'))
  ) {
    return {
      ok: false,
      status: 'unavailable',
      message: '当前宿主不支持切换 PR Checks 面板（commands.run 不可用）',
    };
  }

  let targetWorkspaceId = typeof req?.workspaceId === 'string' && req.workspaceId.trim() !== '' ? req.workspaceId.trim() : undefined;
  if (!targetWorkspaceId && typeof req?.cwd === 'string' && req.cwd.trim() !== '') {
    const resolved = path.resolve(req.cwd.trim());
    targetWorkspaceId = deps.workspaces.find((w) => path.resolve(w.path) === resolved)?.id;
  }

  if (
    targetWorkspaceId
    && targetWorkspaceId !== deps.focusedWorkspaceId
    && deps.orca.host.has('workspace.open')
  ) {
    try {
      await deps.orca.host.call('workspace.open', { workspaceId: targetWorkspaceId });
    } catch {
      // 切工作区失败不阻断后续尝试打开 Checks
    }
  }

  try {
    await deps.orca.host.call('commands.run', { action: 'sidebar.checks.toggle' });
    return {
      ok: true,
      status: 'opened',
      ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
      message: '已切换 Orca 右侧栏 PR Checks 面板',
    };
  } catch (err) {
    const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (code === 'unavailable') {
      return { ok: false, status: 'unavailable', message: '仅桌面版 Orca 支持打开 PR Checks 面板' };
    }
    return {
      ok: false,
      status: 'failed',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
