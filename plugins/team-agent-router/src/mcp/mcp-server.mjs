import crypto from 'node:crypto';
import fsSync, { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PROTOCOL_VERSION = '2024-11-05';
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(['2025-06-18', '2025-03-26', DEFAULT_PROTOCOL_VERSION]);
export const DEFAULT_ENDPOINT_DIR = path.join(os.homedir(), '.orca', 'team-agent-router');
export const IPC_DISCOVERY_SCHEMA_VERSION = 1;
const DISCOVERY_FILE_NAME = 'worker-ipc.json';
const DATA_DIR_POINTER_FILE = 'data-dir.json';
const SERVER_INFO = { name: 'team-agent-router', version: '0.4.0' };

export class WorkerUnavailableError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WorkerUnavailableError';
    this.code = code;
  }
}

const NON_IDEMPOTENT_WRITES = new Set([
  'tar_dispatch',
  'tar_prompt_manage',
  'tar_config',
  'tar_skillopt',
  'tar_skillopt_apply',
]);

export const TOOL_DEFINITIONS = [
  {
    name: 'tar_catalog_search',
    description: '中文/英文倒排检索活跃团队成员名录（内置 7 角色兜底 + 用户导入包），返回每个成员推荐的 (agent, model, effort, worktreeMode) 四元组。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        division: { type: 'string' },
        listDivisions: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        detail: { type: 'string', enum: ['compact', 'full'] },
      },
    },
  },
  {
    name: 'tar_resolve_member',
    description: '单成员或 tasks[1..20] 动态 DAG 批量解析：生成 Kahn 拓扑波次、文件写冲突矩阵、只读 Workspace File Manifest 与 Orca 四元组路由规格 (agent, model, effort, worktreeMode)。',
    inputSchema: {
      type: 'object',
      properties: {
        agentKey: { type: 'string' },
        taskDescription: { type: 'string' },
        track: { type: 'string', enum: ['deep', 'balanced', 'execution'] },
        agent: { type: 'string', description: '可选显式指定 Orca Agent（如 claude / codex / dsh / gemini）' },
        model: { type: 'string', description: '可选显式指定模型 ID（如 glm-5.4[1m] / glm-5.3-flash[1m] / gpt-6-astra）' },
        effort: { type: 'string', enum: ['auto', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
        worktreeMode: { type: 'string', enum: ['current', 'new-child'] },
        workspace: { type: 'string' },
        files: { type: 'array', items: { type: 'string' } },
        constraints: { type: 'array', items: { type: 'string' } },
        acceptanceCriteria: { type: 'array', items: { type: 'string' } },
        dependencyContext: { type: 'string' },
        enableWriteTools: { type: 'boolean' },
        manifestMode: { type: 'string', enum: ['auto', 'force', 'off'] },
        tasks: {
          type: 'array',
          description: '批量动态 DAG 子任务（1..20 项）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              agentKey: { type: 'string' },
              taskDescription: { type: 'string' },
              track: { type: 'string' },
              agent: { type: 'string' },
              model: { type: 'string' },
              effort: { type: 'string' },
              worktreeMode: { type: 'string', enum: ['current', 'new-child'] },
              dependsOn: { type: 'array', items: { type: 'string' } },
              files: { type: 'array', items: { type: 'string' } },
              enableWriteTools: { type: 'boolean' },
              workspaceMode: { type: 'string', enum: ['inherit', 'share', 'branch'] },
            },
            required: ['id', 'taskDescription'],
          },
        },
      },
    },
  },
  {
    name: 'tar_dispatch',
    description: '按 (agent, model, effort, worktreeMode) 四元组通过 Orca 原生 CLI（agent launch / worktree create / orchestration worker-start）派发一名团队成员执行子任务。',
    inputSchema: {
      type: 'object',
      properties: {
        agentKey: { type: 'string' },
        taskDescription: { type: 'string' },
        track: { type: 'string', enum: ['deep', 'balanced', 'execution'] },
        agent: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string', enum: ['auto', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
        worktreeMode: { type: 'string', enum: ['current', 'new-child'] },
        dispatchMode: { type: 'string', enum: ['launch', 'worktree'] },
        supervised: { type: 'boolean', description: 'true 时通过 orca orchestration worker-start 受监管派发' },
        fromHandle: { type: 'string', description: '可选协调者终端/会话句柄（受监管派发时透传 --from）' },
        taskTitle: { type: 'string', description: '可选受监管任务短标题（透传 --task-title）' },
        dependsOn: { type: 'array', items: { type: 'string' }, description: '可选上游依赖任务 ID 列表（透传 --deps）' },
        environment: { type: 'string', description: '可选目标 Orca 环境（默认 local）' },
        workspaceId: { type: 'string' },
        workspace: { type: 'string' },
        files: { type: 'array', items: { type: 'string' } },
        constraints: { type: 'array', items: { type: 'string' } },
        acceptanceCriteria: { type: 'array', items: { type: 'string' } },
        dependencyContext: { type: 'string' },
      },
      required: ['taskDescription'],
    },
  },
  {
    name: 'tar_prompt_manage',
    description: '列出、预览、导入（目录/Markdown/.tar-pack.json/ZIP）、启停、重载、删除提示词源，读取人设或导出单角色 L2 覆写。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'preview', 'import', 'toggle', 'remove', 'reload', 'read_persona', 'export_override'] },
        path: { type: 'string' },
        mode: { type: 'string', enum: ['link', 'snapshot'] },
        namespace: { type: 'string' },
        label: { type: 'string' },
        sourceId: { type: 'string' },
        enabled: { type: 'boolean' },
        agentKey: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'tar_config',
    description: '读取/更新 (agent, model, effort, worktreeMode) 三轨路由配置，或动态探测本机 Orca 已安装 Agent 与模型目录（discover / auto_recommend）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'set', 'discover', 'auto_recommend'] },
        patch: { type: 'object' },
        forceRefresh: { type: 'boolean' },
      },
      required: ['action'],
    },
  },
  {
    name: 'tar_status',
    description: '查看 Team Agent Router 运行态、当前工作区模式、三轨 (agent/model/effort) 配置、本机模型探针摘要、活跃派发任务与 SkillOpt 状态。',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
      },
    },
  },
  {
    name: 'tar_skillopt',
    description: 'SkillLens $0 增量诊断与 SkillOpt 暂存区管理（harvest / list_proposals / get_proposal / stage_proposal / reject_proposal）。仅限暂存，绝不落盘。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['harvest', 'list_proposals', 'get_proposal', 'stage_proposal', 'reject_proposal'],
        },
        windowDays: { type: 'integer', minimum: 1, maximum: 30 },
        minTriggers: { type: 'integer', minimum: 1 },
        maxTargets: { type: 'integer', minimum: 1, maximum: 5 },
        runId: { type: 'string' },
        proposalId: { type: 'string' },
        status: { type: 'string' },
        targetType: { type: 'string', enum: ['skill', 'prompt'] },
        assetClass: { type: 'string' },
        targetName: { type: 'string' },
        memberKey: { type: 'string' },
        baseContent: { type: 'string' },
        candidateContent: { type: 'string' },
        evalJudge: { type: 'object' },
        availableSuccessCount: { type: 'integer', minimum: 0 },
        proposalKind: { type: 'string', enum: ['refinement', 'incubation'] },
        sourcePath: { type: 'string' },
        notes: { type: 'string' },
        reason: { type: 'string' },
        schedule: { type: 'string' },
        timezone: { type: 'string' },
        agent: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'tar_skillopt_apply',
    description: '【特权工具 — 严禁授予自动化】按 A/B/C/D 四级写权限执行已过 Gate 的 SkillOpt 提案采纳落盘（adopt）、无损回滚（rollback）或上游漂移检测（check_drift）。adopt / rollback 受执行期一次性审批令牌门禁保护：必须携带由 Team Agent Router 面板签发的 approvalToken，令牌缺失、过期或不匹配时请求将被拒绝。check_drift 为只读操作，无需令牌。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['adopt', 'rollback', 'check_drift'] },
        runId: { type: 'string' },
        proposalId: { type: 'string' },
        scope: { type: 'string' },
        workspace: { type: 'string' },
        approvalToken: { type: 'string', description: '由 Team Agent Router 面板签发的一次性审批令牌（adopt/rollback 经 MCP 调用时必需）' },
      },
      required: ['action'],
    },
  },
];

export function resolveEndpointDir() {
  for (const name of ['ORCA_TAR_ENDPOINT_DIR', 'ORCA_TAR_DATA_DIR']) {
    const raw = process.env[name];
    if (typeof raw === 'string' && raw.trim()) {
      return path.resolve(raw.trim());
    }
  }
  const realHome = typeof process.env.ORCA_TAR_REAL_HOME === 'string' && process.env.ORCA_TAR_REAL_HOME.trim()
    ? path.resolve(process.env.ORCA_TAR_REAL_HOME.trim())
    : os.homedir();
  const baseDir = path.join(realHome, '.orca', 'team-agent-router');
  try {
    const raw = fsSync.readFileSync(path.join(baseDir, DATA_DIR_POINTER_FILE), 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (typeof parsed?.dataDir === 'string' && parsed.dataDir.trim()) {
      return path.resolve(parsed.dataDir.trim());
    }
  } catch {
    // Missing or invalid pointer falls back to default dir
  }
  return baseDir;
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export async function readDiscovery(endpointDir = resolveEndpointDir()) {
  let raw;
  try {
    raw = await fs.readFile(path.join(endpointDir, DISCOVERY_FILE_NAME), 'utf8');
  } catch (err) {
    throw new WorkerUnavailableError(
      'WORKER_UNAVAILABLE',
      'Team Agent Router Worker 未运行。请先在 Orca 中启用 Team Agent Router 插件或打开其右侧面板唤醒 Worker。',
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    throw new WorkerUnavailableError('DISCOVERY_INVALID', 'Team Agent Router Worker 发现文件（worker-ipc.json）已损坏，请在 Orca 中刷新面板以重建。');
  }

  const schemaVersion = parsed?.schemaVersion ?? IPC_DISCOVERY_SCHEMA_VERSION;
  if (schemaVersion !== IPC_DISCOVERY_SCHEMA_VERSION) {
    throw new WorkerUnavailableError(
      'WORKER_VERSION_INCOMPATIBLE',
      `Team Agent Router Worker 与 MCP Server 版本不兼容（发现文件 schemaVersion=${String(schemaVersion)}，MCP Server 仅支持 ${IPC_DISCOVERY_SCHEMA_VERSION}）。请将 Team Agent Router 插件与 MCP Server 更新到同一版本后重试。`,
    );
  }

  if (!parsed || typeof parsed.port !== 'number' || typeof parsed.token !== 'string') {
    throw new WorkerUnavailableError('DISCOVERY_INVALID', 'Team Agent Router Worker 发现文件（worker-ipc.json）格式无效，请在 Orca 中刷新面板以重建。');
  }

  const pid = parsed.pid;
  if (Number.isInteger(pid) && pid > 0 && !isPidAlive(pid)) {
    throw new WorkerUnavailableError(
      'WORKER_UNAVAILABLE',
      'Team Agent Router Worker 进程未运行，请在 Orca 中打开或刷新面板以唤醒。',
    );
  }
  return parsed;
}

function isWriteCall(tool, args = {}) {
  if (!NON_IDEMPOTENT_WRITES.has(tool)) return false;
  if (tool === 'tar_config' && (args.action === 'get' || args.action === 'discover')) return false;
  if (tool === 'tar_prompt_manage' && (args.action === 'list' || args.action === 'read_persona' || args.action === 'preview')) {
    return false;
  }
  if (tool === 'tar_skillopt' && (args.action === 'list_proposals' || args.action === 'get_proposal')) {
    return false;
  }
  if (tool === 'tar_skillopt_apply' && args.action === 'check_drift') {
    return false;
  }
  return true;
}

function postIpc(discovery, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        host: '127.0.0.1',
        port: discovery.port,
        path: '/ipc/v1/tar.exec',
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${discovery.port}`,
          Authorization: `Bearer ${discovery.token}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: 120_000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          try {
            const parsed = JSON.parse(text);
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300 && parsed.ok) {
              resolve(parsed.data);
            } else {
              reject(new Error(parsed?.error || `IPC HTTP ${res.statusCode}`));
            }
          } catch {
            reject(new Error(`Invalid IPC response (HTTP ${res.statusCode})`));
          }
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('IPC request timed out'));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function callWorkerTool(tool, args) {
  let discovery;
  try {
    discovery = await readDiscovery();
  } catch (err) {
    return { ok: false, code: err?.code || 'WORKER_UNAVAILABLE', error: err?.message || String(err) };
  }

  try {
    return await postIpc(discovery, {
      tool,
      args: args && typeof args === 'object' ? args : {},
      requestId: crypto.randomUUID(),
    });
  } catch (err) {
    // A refused connection never sent the request, so a retry cannot duplicate side effects.
    if (err?.code === 'ECONNREFUSED') {
      return {
        ok: false,
        code: 'WORKER_UNAVAILABLE',
        error: `Team Agent Router Worker 未监听 IPC 端口（${err.message}）。请在 Orca 中打开或刷新面板以唤醒。`,
      };
    }
    if (isWriteCall(tool, args)) {
      return {
        ok: false,
        code: 'WRITE_DISCONNECTED_AFTER_SEND',
        error: `写操作 ${tool} 发送后与 Worker 断连（${err?.message || err}）。为防止重复副作用，严禁自动重试，请先调用 tar_status 核对实际状态。`,
      };
    }
    return {
      ok: false,
      code: 'IPC_ERROR',
      error: `调用 Team Agent Router Worker 失败：${err?.message || err}`,
    };
  }
}

function sendMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleJsonRpc(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    sendMessage({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request: expected a JSON-RPC request object' },
    });
    return;
  }
  const { id, method, params } = msg;

  if (method === 'notifications/initialized' || id === undefined) return;

  if (method === 'initialize') {
    const requestedVersion = typeof params?.protocolVersion === 'string'
      ? params.protocolVersion.trim()
      : '';
    const clientVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
      ? requestedVersion
      : DEFAULT_PROTOCOL_VERSION;
    sendMessage({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: clientVersion,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    });
    return;
  }

  if (method === 'ping') {
    sendMessage({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    sendMessage({ jsonrpc: '2.0', id, result: { tools: TOOL_DEFINITIONS } });
    return;
  }

  if (method === 'tools/call') {
    const toolName = String(params?.name || '').trim();
    const toolArgs = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    const result = await callWorkerTool(toolName, toolArgs);
    sendMessage({
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        isError: result?.ok === false,
      },
    });
    return;
  }

  sendMessage({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  });
}

function sendParseError() {
  sendMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
}

function sendInternalError(msg, err) {
  if (!msg || typeof msg !== 'object' || msg.id === undefined || msg.id === null) return;
  sendMessage({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: `Internal error: ${err?.message || err}` } });
}

function isDirectRun() {
  const argvEntry = process.argv[1];
  if (!argvEntry) return false;
  try {
    const selfPath = realpathSync(fileURLToPath(import.meta.url));
    const entryPath = realpathSync(path.resolve(argvEntry));
    return process.platform === 'win32'
      ? selfPath.toLowerCase() === entryPath.toLowerCase()
      : selfPath === entryPath;
  } catch {
    return false;
  }
}

export function startMcpStdioServer() {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let newlineIdx;
    while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);
      if (!line) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        sendParseError();
        continue;
      }
      handleJsonRpc(parsed).catch((err) => sendInternalError(parsed, err));
    }
  });
}

if (isDirectRun()) {
  startMcpStdioServer();
}
