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
const SERVER_INFO = { name: 'team-agent-router', version: '0.5.0' };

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
]);

export const TOOL_DEFINITIONS = [
  {
    name: 'tar_catalog_search',
    description: '只读 CJK BM25F 角色名录检索（L0 内置角色 + L1 导入包 + L2/L3 覆写），返回 Role Persona 摘要与推荐四元组 (agent, model, effort, workspaceIsolation)。',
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
    description: '纯顾问编排规划器（单任务或 tasks[1..20] 批量 DAG）：校验依赖与写冲突矩阵、结合本机跨工作区活跃并发与双粒度冷却执行同波配额扣减与溢出分流（输出 concurrencySerializationEdges[] 与每任务紧凑 task.failover / 预编译 --retry-of 备用模板 / 5 行 failoverPlaybook）、按 Q3=B 保真规则产出 fidelityAdjustments[]、在 <dataDir>/plans/<planId>/<taskId>.md（0600）原子物化标准 --spec-file（首行纯标题 + 第 2 行 TAR-META v2），并返回 environmentCapability 与由 Coordinator 亲自执行的 orca orchestration 命令模板。绝不代调 worker-start。',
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
    description: '读写三轨路由与备用链配置（deep / balanced / execution）、并发与 Agent 全局策略、实时探测 Orca Agent 目录（discover / auto_recommend），以及双粒度临时冷却管理（cooldown_set 经服务端分类器校验并按 dispatchId 幂等去重、cooldown_clear 立即恢复）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['get', 'set', 'discover', 'auto_recommend', 'cooldown_set', 'cooldown_clear'],
        },
        patch: { type: 'object' },
        forceRefresh: { type: 'boolean' },
        agent: { type: 'string', description: 'cooldown_set / cooldown_clear 目标 Orca Agent ID' },
        model: { type: 'string', description: '可选具体模型 ID（用于模型级冷却或失败上下文）' },
        failureKind: { type: 'string', description: 'Coordinator 结构化失败类型（如 usageLimitReached / providerUnavailable / providerResponseFailed / modelUnavailable）' },
        detailText: { type: 'string', description: '原始错误详情文本（用于校验 429/过载/余额不足/模型限流）' },
        httpStatus: { type: 'integer', description: '可选 HTTP 状态码（如 429 / 401 / 402 / 529）' },
        resetsAt: {
          oneOf: [{ type: 'string' }, { type: 'number' }],
          description: '可选 Provider 返回的额度重置时间（ISO 字符串或 epoch 毫秒/秒）',
        },
        dispatchId: { type: 'string', description: '可选 Orca dispatch_id（用于幂等去重，避免重复递增退避阶梯）' },
        planId: { type: 'string', description: '可选 TAR planId 审计关联键' },
        reasonKind: {
          type: 'string',
          enum: ['manual', 'usage_limit', 'rate_limit_429', 'model_unavailable', 'auth_or_billing', 'cli_missing'],
          description: '手动/显式冷却原因分类',
        },
        scope: { type: 'string', enum: ['agent', 'model'], description: '手动模式冷却粒度（默认 agent）' },
        preset: { type: 'string', enum: ['15m', '30m', '60m', 'manual'], description: '手动熔断时长预设（默认 30m；manual 需人工恢复）' },
        ttlMs: { type: 'integer', minimum: 60000, description: '可选显式冷却毫秒数（钳位至 1m..24h）' },
        message: { type: 'string', description: '简明可读原因摘要（<= 240 字符）' },
        key: { type: 'string', description: 'cooldown_clear 指定完整键（如 agent:claude 或 model:claude:claude-opus-4-6）' },
        includeModels: { type: 'boolean', description: 'cooldown_clear 清除整 Agent 时是否连带清除该 Agent 下模型级冷却' },
        all: { type: 'boolean', description: 'cooldown_clear 设为 true 时清除全部活跃冷却并重置退避历史' },
      },
      required: ['action'],
    },
  },
  {
    name: 'tar_status',
    description: '只读健康与编排态势快照：view="routing_health" 仅返回极简实时并发水位、双粒度冷却与可用 Agent 健康快照（供重试或下波前低 Token 查询）；view="full"（默认）额外返回 run-list / worker-list / agents.list、Role Roster 计数与 Skill Projection 就绪度。',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        view: {
          type: 'string',
          enum: ['full', 'routing_health'],
          description: '默认 "full"；传 "routing_health" 仅返回 probedAt / hostKind / concurrency / cooldowns / availableAgents 极简健康快照。',
        },
      },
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

export function isWriteCall(tool, args = {}) {
  if (!NON_IDEMPOTENT_WRITES.has(tool)) return false;
  if (tool === 'tar_config' && (args.action === 'get' || args.action === 'discover')) return false;
  if (tool === 'tar_prompt_manage' && (args.action === 'list' || args.action === 'read_persona' || args.action === 'preview')) {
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
