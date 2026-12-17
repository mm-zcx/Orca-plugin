/**
 * src/__tests__/mcp-surface.test.ts —— 精简后的 MCP 面（v0.2 §6.7 / §6.8）
 *
 * 走真正的 stdio 握手（initialize → tools/list → resources/list）穿过已构建的 bundle，
 * 把服务端实际报出的工具名、描述、inputSchema、serverInfo 与 Resources 逐项对照已提交的冻结 fixture
 * `fixtures/mcp-tools-v0.2.json`。fixture 就是契约：面一变，这里红，fixture 必须有意识地重新生成。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { bundledServerLaunch, handshake, PLUGIN_ROOT, startMcpClient, type McpToolSpec, type RpcMessage } from './mcp-test-client.ts';

interface FrozenTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface FrozenSurface {
  serverInfo: { name: string; version: string };
  serverCapabilities: Record<string, unknown>;
  tools: FrozenTool[];
  resources: unknown[];
}

const FIXTURE = path.join(PLUGIN_ROOT, 'src', '__tests__', 'fixtures', 'mcp-tools-v0.2.json');
const BUNDLE = path.join(PLUGIN_ROOT, 'bundle', 'mcp-server.mjs');

/** v0.2 §6.7：5 读 + 4 远端写 + 1 WorkRoute 上报 + suggest_next_steps。 */
const EXPECTED_TOOLS = [
  'deck_context',
  'deck_issue_create',
  'deck_issue_get',
  'deck_issue_list',
  'deck_issue_patch',
  'deck_issue_report',
  'deck_map_link',
  'deck_map_plan_create',
  'deck_map_snapshot',
  'deck_work_route',
  'suggest_next_steps',
];

const EXPECTED_SERVER_NAME = 'orca-mattpocock-deck';
/** 旧宿主名：描述与 inputSchema 描述里都不许再出现。 */
const OLD_HOST = /antigravity/i;

async function readFixture(): Promise<FrozenSurface> {
  return JSON.parse(await fs.readFile(FIXTURE, 'utf8')) as FrozenSurface;
}

function projectTools(tools: McpToolSpec[] | undefined): FrozenTool[] {
  assert.ok(Array.isArray(tools), 'tools/list returned a tool array');
  return tools
    .map((tool) => ({ name: tool.name, description: tool.description ?? '', inputSchema: tool.inputSchema ?? {} }))
    .sort(byName);
}

/** `resources/list` 的有效资源：v0.2 不声明 resources 能力，所以 Method not found 与空表等价，都是 0。 */
function effectiveResources(message: RpcMessage): unknown[] {
  if (message.error !== undefined) {
    assert.equal(message.error.code, -32601, `resources/list failed for a reason other than "not supported": ${JSON.stringify(message.error)}`);
    return [];
  }
  return (message.result?.resources ?? []).slice().sort((a, b) => String((a as { uri?: string }).uri).localeCompare(String((b as { uri?: string }).uri)));
}

async function withDataDir<T>(run: (dataDir: string) => Promise<T>): Promise<T> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mpd-surface-'));
  try {
    return await run(dataDir);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

/** Code-unit order, not locale order: the fixture must sort the same way on every machine. */
function byName<T extends { name: string }>(a: T, b: T): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const CHILD_ENV = (dataDir: string): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, HOME: dataDir });

test('mcp surface: the committed bundle answers the real stdio handshake with exactly the frozen surface', async () => {
  const fixture = await readFixture();
  await withDataDir(async (dataDir) => {
    const mcp = await startMcpClient(CHILD_ENV(dataDir), bundledServerLaunch(dataDir));
    try {
      const init = await handshake(mcp, 'mpd-surface');
      assert.deepEqual(init.result?.serverInfo, fixture.serverInfo);
      assert.deepEqual(init.result?.capabilities, fixture.serverCapabilities);

      const listed = await mcp.send('tools/list');
      assert.equal(listed.error, undefined, JSON.stringify(listed.error));
      assert.deepEqual(projectTools(listed.result?.tools), fixture.tools);

      const resources = await mcp.send('resources/list');
      assert.deepEqual(effectiveResources(resources), fixture.resources);
      assert.equal(Object.hasOwn(init.result?.capabilities ?? {}, 'resources'), false, 'the server must not declare a resources capability');
    } finally {
      await mcp.close();
    }
  });
});

test('mcp surface: the manifest launch line serves the same surface as the committed bundle', async () => {
  const fixture = await readFixture();
  await withDataDir(async (dataDir) => {
    // The worker copies the bundle into the data directory; the inline launch script imports it from there.
    await fs.copyFile(BUNDLE, path.join(dataDir, 'mcp-server.mjs'));
    const mcp = await startMcpClient({ ...CHILD_ENV(dataDir), ORCA_MPD_DATA_DIR: dataDir });
    try {
      const init = await handshake(mcp, 'mpd-surface-manifest');
      assert.deepEqual(init.result?.serverInfo, fixture.serverInfo);
      const listed = await mcp.send('tools/list');
      assert.deepEqual(projectTools(listed.result?.tools), fixture.tools);
    } finally {
      await mcp.close();
    }
  });
});

test('mcp surface: the frozen fixture is the v0.2 contract — 11 tools, no status-bar tools, no old-host wording', async () => {
  const fixture = await readFixture();
  const names = fixture.tools.map((tool) => tool.name);
  assert.deepEqual(names, [...EXPECTED_TOOLS].sort(byText));
  assert.deepEqual(names, names.slice().sort(byText), 'the fixture is stored sorted by name');
  assert.equal(names.length, 11);
  assert.equal(fixture.serverInfo.name, EXPECTED_SERVER_NAME);
  assert.deepEqual(fixture.resources, []);
  assert.equal(Object.hasOwn(fixture.serverCapabilities, 'resources'), false);
  assert.equal(Object.hasOwn(fixture.serverCapabilities, 'tools'), true);
  for (const tool of fixture.tools) {
    assert.equal(tool.name.startsWith('deck_status_'), false, `${tool.name} is a withdrawn status-bar tool`);
    assert.ok(tool.description.length > 0, `${tool.name} has a description`);
    assert.equal((tool.inputSchema as { type?: string }).type, 'object', `${tool.name} has an object inputSchema`);
  }
  const withdrawnTools = fixture.tools.filter((tool) => ['deck_status_bar', 'deck_status_refresh', 'deck_status_prefs'].includes(tool.name));
  assert.deepEqual(withdrawnTools, []);
  // Descriptions and every inputSchema description: no old-host wording anywhere in the surface.
  assert.equal(OLD_HOST.test(JSON.stringify(fixture)), false);
  for (const tool of fixture.tools) {
    assert.equal(OLD_HOST.test(tool.description), false, `${tool.name}.description names the old host`);
    const schemaText = JSON.stringify(tool.inputSchema);
    assert.equal(OLD_HOST.test(schemaText), false, `${tool.name}.inputSchema names the old host`);
  }
});

test('mcp surface: suggest_next_steps keeps its plain-text fallback with zero IPC', async () => {
  await withDataDir(async (dataDir) => {
    // No sidecar in this data directory: any deck_* tool would be unreachable, so a pass here proves zero IPC.
    const mcp = await startMcpClient(CHILD_ENV(dataDir), bundledServerLaunch(dataDir));
    try {
      await handshake(mcp, 'mpd-suggest');
      const accepted = await mcp.send('tools/call', {
        name: 'suggest_next_steps',
        arguments: {
          items: [
            { intro: '整理交付清单', prompt: '请把本次交付整理成清单', reason: '改动已全部合并', gain: '交接更清楚', cost: '再花十分钟', priority: 3 },
            { intro: '跑一遍回归', prompt: '请跑一遍回归测试', reason: '测试刚修好', gain: '能确认没退化', cost: '多等几分钟', priority: 9 },
            { intro: '更新说明文档', prompt: '请更新说明文档', reason: '接口上一轮刚改', gain: '别人能看懂', cost: '要重读代码', priority: 6 },
          ],
        },
      });
      assert.equal(accepted.error, undefined, JSON.stringify(accepted.error));
      assert.notEqual(accepted.result?.isError, true);
      // v0.2 §6.8: `下一步建议（共 N 条，按推荐度排序）：` + one `[分值] 标题 — 理由` line per item, highest score first.
      assert.equal(
        accepted.result?.content?.[0]?.text,
        '下一步建议（共 3 条，按推荐度排序）：\n[9] 跑一遍回归 — 测试刚修好\n[6] 更新说明文档 — 接口上一轮刚改\n[3] 整理交付清单 — 改动已全部合并',
      );
      const structured = accepted.result?.structuredContent as { ok: boolean; items: Array<{ intro: string; priority: number }>; counts: unknown };
      assert.equal(structured.ok, true);
      assert.deepEqual(structured.items.map((item) => [item.priority, item.intro]), [[9, '跑一遍回归'], [6, '更新说明文档'], [3, '整理交付清单']]);

      // The refusal path is unchanged: too few items answers a refusal, never the list header.
      const refused = await mcp.send('tools/call', {
        name: 'suggest_next_steps',
        arguments: { items: [{ intro: '只有一条', prompt: '请做这一条', reason: '没有别的了', gain: '省事', cost: '没有', priority: 5 }] },
      });
      const refusedStructured = refused.result?.structuredContent as { ok: boolean };
      assert.equal(refusedStructured.ok, false);
      assert.equal(String(refused.result?.content?.[0]?.text).startsWith('下一步建议（共'), false);
    } finally {
      await mcp.close();
    }
  });
});
