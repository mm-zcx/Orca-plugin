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
  'tar_prompt_manage',
  'tar_config',
  'tar_skillopt',
]);

export const TOOL_DEFINITIONS = [
  {
    name: 'tar_catalog_search',
    description: '只读 CJK BM25F 角色名录检索（L0 内置角色 + L1 导入包 + L2/L3 覆写），返回 Role Persona 摘要与推荐四元组 (agent, model, effort, workspaceIsolation)。不计入 SkillLens 执行触发次数。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        division: { type: 'string' },
        listDivisions: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        detail: { type: 'string', enum: ['compact', 'full'] },
        workspace: { type: 'string' },
      },
    },
  },
  {
    name: 'tar_plan_team',
    description: '纯顾问编排规划器（单任务或 tasks[1..20] 批量 DAG）：校验依赖与写冲突矩阵、本机按需生成 Readonly Workspace Manifest、按 Q3=B 保真规则产出 fidelityAdjustments[]、在 <dataDir>/plans/<planId>/<taskId>.md（0600）原子物化标准 --spec-file（首行纯标题 + 第 2 行 TAR-META），并返回 environmentCapability 与由 Coordinator 亲自执行的 orca orchestration 命令模板。绝不代调 worker-start。',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string', description: '可选目标工作区路径（默认取当前聚焦工作区）' },
        targetServer: { type: 'string', description: '可选配对 Orca 服务器名称/ID（用于生成 --on <server> 远端编排指引）' },
        runId: { type: 'string', description: '可选既有 Orchestration Run ID（透传到命令模板的 --run）' },
        includeInlineBrief: { type: 'boolean', description: '默认 false（返回 specFilePath 与紧凑 briefSummary）；true 时额外内联完整 briefMarkdown' },
        roleKey: { type: 'string', description: '单任务目标角色键（如 builtin/reviewer）' },
        taskTitle: { type: 'string', description: '单任务简洁标题（写入 --spec-file 第 1 行）' },
        taskDescription: { type: 'string', description: '单任务目标描述（与 tasks[] 互斥）' },
        track: { type: 'string', enum: ['deep', 'balanced', 'execution'] },
        agent: { type: 'string', description: '可选显式指定 Orca Agent（如 claude / codex / dsh / gemini / antigravity / opencode / pi）' },
        model: { type: 'string', description: '可选显式指定模型 ID' },
        effort: { type: 'string', enum: ['auto', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'ultracode'] },
        workspaceIsolation: { type: 'string', enum: ['current', 'new-child'] },
        enableWriteTools: { type: 'boolean' },
        files: { type: 'array', items: { type: 'string' } },
        constraints: { type: 'array', items: { type: 'string' } },
        acceptanceCriteria: { type: 'array', items: { type: 'string' } },
        dependencyContext: { type: 'string' },
        manifestMode: { type: 'string', enum: ['auto', 'force', 'off'] },
        tasks: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: '批量 DAG 子任务（1..20 项，与单任务字段互斥）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              roleKey: { type: 'string' },
              taskTitle: { type: 'string' },
              taskDescription: { type: 'string' },
              dependsOn: { type: 'array', items: { type: 'string' } },
              track: { type: 'string', enum: ['deep', 'balanced', 'execution'] },
              agent: { type: 'string' },
              model: { type: 'string' },
              effort: { type: 'string', enum: ['auto', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'ultracode'] },
              workspaceIsolation: { type: 'string', enum: ['current', 'new-child'] },
              enableWriteTools: { type: 'boolean' },
              files: { type: 'array', items: { type: 'string' } },
              constraints: { type: 'array', items: { type: 'string' } },
              acceptanceCriteria: { type: 'array', items: { type: 'string' } },
              dependencyContext: { type: 'string' },
              manifestMode: { type: 'string', enum: ['auto', 'force', 'off'] },
            },
            required: ['id', 'taskDescription'],
          },
        },
      },
    },
  },
  {
    name: 'tar_prompt_manage',
    description: '管理 L1/L2/L3 角色提示词包与覆写（list / preview / import / toggle / enable / disable / remove / reload / read_persona / export_override）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'preview', 'import', 'toggle', 'enable', 'disable', 'remove', 'reload', 'read_persona', 'export_override'],
        },
        path: { type: 'string' },
        mode: { type: 'string', enum: ['link', 'snapshot'] },
        namespace: { type: 'string' },
        label: { type: 'string' },
        sourceId: { type: 'string' },
        enabled: { type: 'boolean' },
        roleKey: { type: 'string' },
        key: { type: 'string' },
        agentKey: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'tar_config',
    description: '读写三轨路由配置（deep / balanced / execution）、分工与角色覆写，以及实时探测本机 Orca Agent 与模型/Effort 目录（discover / auto_recommend）。',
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
    description: '只读健康与编排态势快照：基于 Orca 原生只读 run-list / worker-list / agents.list、Role Roster 计数、Skill Projection 就绪度与 SkillOpt 状态摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
      },
    },
  },
  {
    name: 'tar_skillopt',
    description: 'SkillLens $0 增量诊断、提案暂存与只读上游漂移检测（harvest / list / list_proposals / get / get_proposal / stage_proposal / reject / reject_proposal / check_drift）。严禁经 MCP 落盘采纳或回滚（adopt / rollback 仅限面板人工触发）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['harvest', 'list', 'list_proposals', 'get', 'get_proposal', 'stage_proposal', 'reject', 'reject_proposal', 'check_drift'],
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
        targetPath: { type: 'string' },
        notes: { type: 'string' },
        reason: { type: 'string' },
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
  } catch {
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
  if (
    tool === 'tar_skillopt'
    && (
      args.action === 'list'
      || args.action === 'list_proposals'
      || args.action === 'get'
      || args.action === 'get_proposal'
      || args.action === 'check_drift'
    )
  ) {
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
