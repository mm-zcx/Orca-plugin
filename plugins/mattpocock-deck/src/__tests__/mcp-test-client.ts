/**
 * src/__tests__/mcp-test-client.ts —— 测试用 MCP stdio 客户端（不是测试文件，不带 `.test.`）
 *
 * 直接按 orca-plugin.json 里 `contributes.mcpServers[0]` 的 command / args 拉起真正的 MCP 进程，
 * 所以握手、工具表与数据目录解析走的就是宿主启动它的那条路径，而不是测试自己拼的命令行。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MCP_TIMEOUT_MS = 15_000;

/** One JSON-RPC message as the MCP SDK writes it to stdout (only the fields the tests read). */
export interface RpcMessage {
  id?: number;
  result?: {
    protocolVersion?: string;
    serverInfo?: { name?: string; version?: string };
    capabilities?: Record<string, unknown>;
    tools?: McpToolSpec[];
    resources?: unknown[];
    content?: Array<{ type?: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code?: number; message?: string; data?: unknown };
}

export interface McpToolSpec {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

/** A launch line: an executable plus its argv, as a manifest `mcpServers` entry or a direct bundle path. */
export interface McpLaunch {
  command: string;
  args: string[];
}

export interface McpClient {
  /** The launch the child was started with. */
  readonly command: string;
  readonly args: readonly string[];
  send(method: string, params?: unknown): Promise<RpcMessage>;
  notify(method: string, params?: unknown): void;
  close(): Promise<void>;
}

/** The manifest's MCP launch line: command plus the `-e` inline script that finds mcp-server.mjs. */
export async function readManifestMcpLaunch(): Promise<McpLaunch> {
  const manifest = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as {
    contributes: { mcpServers: Array<{ command: string; args: string[] }> };
  };
  const server = manifest.contributes.mcpServers[0];
  if (!server) throw new Error('orca-plugin.json declares no mcpServers entry');
  return { command: server.command, args: [...server.args] };
}

/** The committed bundle started directly (the same file the worker copies into the data directory). */
export function bundledServerLaunch(dataDir: string): McpLaunch {
  const server = path.join(PLUGIN_ROOT, 'bundle', 'mcp-server.mjs');
  return { command: 'node', args: [server, '--plugin-root', dataDir, '--data-dir', dataDir] };
}

/**
 * Starts an MCP server over stdio — by default the way the host does (the manifest launch line).
 * `env` is the child's whole environment: pass exactly what the case needs so a missing
 * `ORCA_MPD_DATA_DIR` really is missing.
 */
export async function startMcpClient(env: NodeJS.ProcessEnv, launch?: McpLaunch): Promise<McpClient> {
  const resolved = launch ?? (await readManifestMcpLaunch());
  if (resolved.command !== 'node') throw new Error(`unexpected MCP launch command: ${resolved.command}`);
  if (launch === undefined && resolved.args.length !== 2) {
    throw new Error(`unexpected manifest MCP launch: ${resolved.args.join(' ')}`);
  }
  const child = spawn(process.execPath, resolved.args, {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const waiting = new Map<number, (message: RpcMessage) => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  // `close` fires once the child has exited and its stdio handles are gone; `exit` alone leaves them.
  let didClose = false;
  const closed = new Promise<void>((resolve) => {
    child.once('close', () => {
      didClose = true;
      resolve();
    });
  });
  let buffer = '';
  let nextId = 0;
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk.slice(0, 4000);
  });
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    for (let index = buffer.indexOf('\n'); index !== -1; index = buffer.indexOf('\n')) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line === '') continue;
      const message = JSON.parse(line) as RpcMessage;
      if (message.id !== undefined) waiting.get(message.id)?.(message);
    }
  });
  return {
    command: resolved.command,
    args: resolved.args,
    send(method, params) {
      return new Promise<RpcMessage>((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error(`MCP ${method} did not answer in ${MCP_TIMEOUT_MS} ms; stderr: ${stderr.trim()}`));
        }, MCP_TIMEOUT_MS);
        timers.add(timer);
        waiting.set(id, (message) => {
          clearTimeout(timer);
          timers.delete(timer);
          resolve(message);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    async close() {
      child.stdin.end();
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          closed,
          new Promise<void>((resolve) => {
            giveUp = setTimeout(resolve, 2000);
          }),
        ]);
      } finally {
        clearTimeout(giveUp);
        for (const timer of timers) clearTimeout(timer);
        waiting.clear();
      }
      if (!didClose) {
        child.kill();
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        await Promise.race([closed, new Promise<void>((resolve) => setTimeout(resolve, 2000))]);
      }
    },
  };
}

/** `initialize` + `notifications/initialized`, the handshake every caller needs before tools/list. */
export async function handshake(mcp: McpClient, clientName = 'mpd-test'): Promise<RpcMessage> {
  const init = await mcp.send('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: clientName, version: '0' },
  });
  if (init.error !== undefined) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
  mcp.notify('notifications/initialized', {});
  return init;
}
