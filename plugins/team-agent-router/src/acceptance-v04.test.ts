import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import { parseTarMetaFromSpec } from './core/brief-builder.js'
import { loadConfig } from './core/config.js'
import { getDiscoveryFilePath } from './core/ipc-server.js'
import { MIGRATION_SCHEMA_VERSION, getMigrationStatePath } from './core/migration.js'
import {
  MATT_DECK_MANIFEST_FILE,
  TAR_MANIFEST_FILE,
  hashTree,
} from './core/skill-projection.js'
import {
  WATERMARK_SCHEMA_VERSION,
  harvestOrcaObservations,
  readWatermark,
} from './core/skillopt/harvester.js'
import { adoptProposal, rollbackProposal } from './core/skillopt/overlay-manager.js'
import { stageProposal } from './core/skillopt/proposal-store.js'
import * as workerMod from './worker'

const env = process.env as Record<string, string | undefined>
const exists = (p: string): Promise<boolean> => fs.access(p).then(() => true, () => false)
const wait = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms))

const ISOLATED_ENV_KEYS = [
  'ORCA_TAR_DATA_DIR',
  'ORCA_TAR_ENDPOINT_DIR',
  'ORCA_TAR_REAL_HOME',
  'ORCA_TAR_SKILLS_DIR',
  'ORCA_TAR_DISABLE_IPC',
  'ORCA_TAR_DISABLE_CLI_PROBE',
  'ORCA_TAR_DISABLE_CLI_DISPATCH',
  'ORCA_TAR_DISABLE_SKILL_SYNC',
  'ORCA_TAR_INSTALLED_AGENTS',
  'ORCA_TAR_NAV_ACK_MS',
  'ORCA_TAR_NAV_TTL_MS',
  'ORCA_CLI_COMMAND',
  'FAKE_CLI_LOG',
] as const

type EnvKey = (typeof ISOLATED_ENV_KEYS)[number]

const PASSING_JUDGE = {
  rubricVersion: 'skilllens-3dim-v1',
  independentJudge: true,
  baselineScores: { failureMechanismEncoding: 2, actionableSpecificity: 2, highRiskBlacklist: 2 },
  candidateScores: { failureMechanismEncoding: 4, actionableSpecificity: 4, highRiskBlacklist: 4 },
  abOrderWinner: 'candidate_better',
  baOrderWinner: 'candidate_better',
  addressedFailureIds: ['fail-1'],
  preservedSuccessIds: ['ok-1'],
  regressionRisk: 'low',
  summary: 'Tightened explicit verification checklist for reliable execution.',
}

const LEGACY_TEAM_ON_SKILL = `---
name: team-on
description: "开启当前工作区或全局的 Team Agent Router 团队模式（支持 /team-on 与 /team-on workspace）。"
---

# 开启团队模式（/team-on）

1. 调用 \`tar_session_mode\`：
   - \`/team-on workspace\`：传入 \`action: "on"\`、\`scope: "workspace"\` 与当前工作区路径 \`workspace\`。
   - \`/team-on\`：默认开启当前工作区（有路径时）或 \`scope: "global"\`。
2. 简短确认已开启的作用域，以及当前三轨 Orca Agent 路由配置。
3. 若本条消息附带了任务描述，立即按 \`team-router\` 技能开始规划并派发。
`

const LEGACY_TEAM_OFF_SKILL = `---
name: team-off
description: "关闭当前工作区或全局的 Team Agent Router 团队模式。"
---

# 关闭团队模式（/team-off）

1. 调用 \`tar_session_mode(action="off", scope="workspace", workspace=...)\`（或 \`scope="global"\`）。
2. 简短确认已退出团队模式，恢复常规单 Agent 对话（仍可随时用 \`@builtin/<slug>\` 单轮点名）。
`

function makeSkillDoc(name: string, extraLine = ''): string {
  return [
    '---',
    `name: ${name}`,
    `description: Skill ${name} used for Team Agent Router v0.4 acceptance tests.`,
    '---',
    '',
    `# ${name}`,
    '',
    ...Array.from({ length: 10 }, (_, i) => `- Rule ${i + 1}: validate inputs deterministically before editing files.`),
    ...(extraLine ? [extraLine] : []),
    '',
  ].join('\n')
}

async function withAcceptanceSandbox(
  fn: (ctx: {
    root: string
    homeDir: string
    dataDir: string
    skillsDir: string
    workspaceDir: string
    setEnv: (values: Partial<Record<EnvKey, string | undefined>>) => void
  }) => Promise<void>,
): Promise<void> {
  const saved = ISOLATED_ENV_KEYS.map((k): [EnvKey, string | undefined] => [k, env[k]])
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tar-acceptance-v04-'))
  const homeDir = path.join(root, 'home')
  const dataDir = path.join(root, 'data')
  const skillsDir = path.join(homeDir, '.agents', 'skills')
  const workspaceDir = path.join(root, 'repo')

  await Promise.all([
    fs.mkdir(homeDir, { recursive: true }),
    fs.mkdir(dataDir, { recursive: true }),
    fs.mkdir(skillsDir, { recursive: true }),
    fs.mkdir(path.join(workspaceDir, '.git'), { recursive: true }),
  ])

  const setEnv = (values: Partial<Record<EnvKey, string | undefined>>) => {
    for (const [k, v] of Object.entries(values) as Array<[EnvKey, string | undefined]>) {
      if (v === undefined) delete env[k]
      else env[k] = v
    }
  }

  setEnv({
    ORCA_TAR_DATA_DIR: dataDir,
    ORCA_TAR_ENDPOINT_DIR: undefined,
    ORCA_TAR_REAL_HOME: homeDir,
    ORCA_TAR_SKILLS_DIR: undefined,
    ORCA_TAR_DISABLE_IPC: '1',
    ORCA_TAR_DISABLE_CLI_PROBE: '1',
    ORCA_TAR_DISABLE_CLI_DISPATCH: '1',
    ORCA_TAR_DISABLE_SKILL_SYNC: undefined,
    ORCA_TAR_INSTALLED_AGENTS: 'claude,claude-agent-teams,antigravity,dsh,hermes',
    ORCA_TAR_NAV_ACK_MS: '60',
    ORCA_TAR_NAV_TTL_MS: '5000',
    ORCA_CLI_COMMAND: undefined,
    FAKE_CLI_LOG: undefined,
  })

  try {
    await fn({ root, homeDir, dataDir, skillsDir, workspaceDir, setEnv })
  } finally {
    for (const [k, v] of saved) setEnv({ [k]: v })
    await fs.rm(root, { recursive: true, force: true })
  }
}

function createHost(workspaceDir: string, options: { hostId?: string; settings?: Record<string, string> } = {}) {
  const hostId = options.hostId ?? 'local'
  return mockHost({
    settings: options.settings,
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-acc-1',
        branch: 'main',
        displayName: 'demo-repo',
        terminals: [],
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-acc-1',
            kind: 'worktree',
            name: 'demo-repo',
            projectId: 'proj-acc-1',
            path: workspaceDir,
            branch: 'main',
            hostId,
          },
        ],
        truncated: false,
      },
      'agents.list': { agents: [] },
      'agent.listSessions': { sessions: [] },
      'statusBar.update': { ok: true },
      'notifications.show': { delivered: true },
      'terminal.focus': { focused: true },
      'workspace.open': { ok: true },
    },
  })
}

async function ipcExec(endpointDir: string, tool: string, args: Record<string, unknown> = {}) {
  const discovery = JSON.parse(await fs.readFile(getDiscoveryFilePath(endpointDir), 'utf8')) as {
    port: number
    token: string
  }
  const res = await fetch(`http://127.0.0.1:${discovery.port}/ipc/v1/tar.exec`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ tool, args }),
  })
  return (await res.json()) as { ok: boolean; data?: Record<string, unknown>; error?: string }
}

describe('§9.2 Core Experience Acceptance Pass (A1–A8)', () => {
  test('A1 · Out-of-the-box skill discovery, legacy /team-on & /team-off retirement, and Deck hashTree immutability', async () => {
    await withAcceptanceSandbox(async ({ homeDir, skillsDir, workspaceDir }) => {
      // Seed a mattpocock-deck managed skill + manifest
      const deckSkillDir = path.join(skillsDir, 'code-review')
      await fs.mkdir(deckSkillDir, { recursive: true })
      await fs.writeFile(path.join(deckSkillDir, 'SKILL.md'), makeSkillDoc('code-review'), 'utf8')
      const deckBeforeHash = await hashTree(deckSkillDir)
      await fs.writeFile(
        path.join(skillsDir, MATT_DECK_MANIFEST_FILE),
        JSON.stringify({
          schemaVersion: 1,
          pluginVersion: '0.3.0',
          skills: { 'code-review': { treeSha256: deckBeforeHash.treeSha256, fileCount: deckBeforeHash.fileCount } },
        }, null, 2),
        'utf8',
      )

      // Seed unmodified v0.3 /team-on and /team-off in canonical root + Claude symlink
      for (const [legacyName, content] of [['team-on', LEGACY_TEAM_ON_SKILL], ['team-off', LEGACY_TEAM_OFF_SKILL]] as const) {
        const dir = path.join(skillsDir, legacyName)
        await fs.mkdir(dir, { recursive: true })
        await fs.writeFile(path.join(dir, 'SKILL.md'), content, 'utf8')
        await fs.mkdir(path.join(homeDir, '.claude', 'skills'), { recursive: true })
        await fs.symlink(`../../.agents/skills/${legacyName}`, path.join(homeDir, '.claude', 'skills', legacyName))
      }

      const host = createHost(workspaceDir)
      const worker = await mountWorker(workerMod, { host })
      try {
        // Wait for async silent activation auto-projection to complete
        let synced = false
        for (let i = 0; i < 40; i += 1) {
          if (await exists(path.join(skillsDir, TAR_MANIFEST_FILE))) {
            synced = true
            break
          }
          await wait(30)
        }
        assert.equal(synced, true, 'activate() should auto-sync bundled skills asynchronously')

        // Verify 3 bundled skills exist and are projected as Managed Symlinks for Claude & Antigravity
        for (const name of ['team-router', 'team-role', 'skillopt-review']) {
          assert.equal(await exists(path.join(skillsDir, name, 'SKILL.md')), true)
          const claudeLink = await fs.readlink(path.join(homeDir, '.claude', 'skills', name))
          const agyLink = await fs.readlink(path.join(homeDir, '.gemini', 'config', 'skills', name))
          assert.equal(claudeLink, `../../.agents/skills/${name}`)
          assert.equal(agyLink, `../../../.agents/skills/${name}`)
        }

        // Verify legacy /team-on & /team-off retired atomically to .tar-skill-backups
        assert.equal(await exists(path.join(skillsDir, 'team-on')), false)
        assert.equal(await exists(path.join(skillsDir, 'team-off')), false)
        const backupRoot = path.join(homeDir, '.agents', '.tar-skill-backups')
        const backupDirs = await fs.readdir(backupRoot)
        assert.ok(backupDirs.length >= 1, 'retired skills must be backed up under .tar-skill-backups')

        // Verify zero startup desktop notifications on silent activation
        const startupNotifs = host.calls.filter((c) => c.method === 'notifications.show')
        assert.equal(startupNotifs.length, 0, 'activate() skill sync must not emit desktop notifications')

        // Verify mattpocock-deck skill hashTree is 100% untouched
        const deckAfterHash = await hashTree(deckSkillDir)
        assert.equal(deckAfterHash.treeSha256, deckBeforeHash.treeSha256)
        assert.equal(deckAfterHash.fileCount, deckBeforeHash.fileCount)
      } finally {
        await worker.deactivate()
      }
    })
  })

  test('A2 · Coordinator native orchestration advisor loop via IPC (0600 spec-file + line-2 TAR-META + orca orchestration commands)', async () => {
    await withAcceptanceSandbox(async ({ dataDir, workspaceDir, setEnv }) => {
      setEnv({ ORCA_TAR_DISABLE_IPC: '0' })
      await fs.writeFile(path.join(workspaceDir, 'README.md'), '# Demo Repo\n', 'utf8')

      const host = createHost(workspaceDir)
      const worker = await mountWorker(workerMod, { host })
      try {
        const searchRes = await ipcExec(dataDir, 'tar_catalog_search', { query: '代码审查 reviewer', limit: 3 })
        assert.equal(searchRes.ok, true)
        const members = (searchRes.data?.members as Array<{ key: string }>) || []
        assert.ok(members.some((r) => r.key === 'builtin/reviewer'))

        const planRes = await ipcExec(dataDir, 'tar_plan_team', {
          workspace: workspaceDir,
          tasks: [
            {
              id: 't1',
              roleKey: 'builtin/reviewer',
              taskTitle: 'Review auth boundaries',
              taskDescription: 'Audit token verification and report defects',
              files: ['README.md'],
            },
            {
              id: 't2',
              roleKey: 'builtin/tester',
              taskTitle: 'Add regression tests',
              taskDescription: 'Add unit tests covering edge cases',
              enableWriteTools: true,
              dependsOn: ['t1'],
            },
          ],
        })
        assert.equal(planRes.ok, true, JSON.stringify(planRes))
        const planData = planRes.data as {
          planId: string
          planDir: string
          tasks: Array<{
            planTaskId: string
            specFilePath: string
            orchestrationCommands: { taskCreate: string; workerStartStandalone: string; workerStartFromTask: string }
          }>
        }

        assert.ok(planData.planId.startsWith('plan_'))
        assert.equal(planData.tasks.length, 2)

        for (const task of planData.tasks) {
          const stat = await fs.stat(task.specFilePath)
          if (process.platform !== 'win32') {
            assert.equal(stat.mode & 0o777, 0o600, 'materialized spec-file must have 0600 permissions')
          }
          const content = await fs.readFile(task.specFilePath, 'utf8')
          const lines = content.split('\n')
          assert.ok(lines[0].startsWith('# ['), 'line 1 must be clean role title heading')
          assert.ok(lines[1].startsWith('<!-- TAR-META:'), 'line 2 must be compact TAR-META comment')
          assert.ok(Buffer.byteLength(lines[1], 'utf8') <= 1024, 'TAR-META line must be <= 1 KiB')
          const parsedMeta = parseTarMetaFromSpec(content)
          assert.equal(parsedMeta?.planId, planData.planId)
          assert.equal(parsedMeta?.planTaskId, task.planTaskId)
          assert.match(task.orchestrationCommands.taskCreate, /orca orchestration task-create/)
          assert.match(task.orchestrationCommands.workerStartStandalone, /orca orchestration worker-start/)
          assert.match(task.orchestrationCommands.workerStartStandalone, /--spec-file/)
        }

        assert.equal(await exists(path.join(planData.planDir, 'plan.json')), true)
      } finally {
        await worker.deactivate()
      }
    })
  })

  test('A3 · Q3=B 3-track x Surface fidelity: worker-start strips dsh/steps down ultracode while local Quick Dispatch uses --surface chat --focus', async () => {
    await withAcceptanceSandbox(async ({ root, dataDir, workspaceDir, setEnv }) => {
      const cliLog = path.join(root, 'fake-cli.ndjson')
      const fakeCli = path.join(root, 'fake-orca.mjs')
      await fs.writeFile(
        fakeCli,
        `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(cliLog)}, JSON.stringify(args) + '\\n');
if (args[0] === 'agent' && args[1] === 'launch') {
  console.log(JSON.stringify({ ok: true, result: { terminalId: 'term-acc-1', sessionId: 'sess-acc-1', surfaceKind: 'chat' } }));
  process.exit(0);
}
console.log(JSON.stringify({ ok: true, result: {} }));
`,
        { mode: 0o755 },
      )

      setEnv({
        ORCA_TAR_DISABLE_IPC: '0',
        ORCA_TAR_DISABLE_CLI_DISPATCH: '0',
        ORCA_CLI_COMMAND: fakeCli,
      })

      const host = createHost(workspaceDir)
      const worker = await mountWorker(workerMod, { host })
      try {
        // Configure deep=claude/ultracode and execution=dsh/deepseek-v4 (matching mock probe in worker.ts)
        await worker.request('router.routing.set', {
          patch: {
            routing: {
              tracks: {
                deep: { agent: 'claude', model: 'claude-opus-4-6', effort: 'ultracode', worktreeMode: 'current' },
                execution: { agent: 'dsh', model: '["deepseek-official","deepseek-v4"]', effort: 'high', worktreeMode: 'current' },
              },
            },
          },
        })

        // Path A: tar_plan_team (worker-start) -> Claude ultracode stepped down + dsh model/effort stripped
        const planRes = await ipcExec(dataDir, 'tar_plan_team', {
          workspace: workspaceDir,
          tasks: [
            { id: 't_claude', roleKey: 'builtin/architect', track: 'deep', taskDescription: 'Design architecture' },
            { id: 't_dsh', roleKey: 'builtin/implementer', track: 'execution', taskDescription: 'Implement module' },
          ],
        })
        assert.equal(planRes.ok, true, JSON.stringify(planRes))
        const plannedTasks = (planRes.data?.tasks as Array<{
          planTaskId: string
          orchestrationCommands: { workerStartStandalone: string }
          routing: { fidelityAdjustments?: Array<{ reason?: string; code?: string }> }
        }>) || []
        const topFidelity = (planRes.data?.fidelityAdjustments as Array<{ taskId?: string; reason?: string; code?: string }>) || []

        const tClaude = plannedTasks.find((t) => t.planTaskId === 't_claude')!
        const tDsh = plannedTasks.find((t) => t.planTaskId === 't_dsh')!
        assert.ok(tClaude && tDsh)
        assert.ok(!tClaude.orchestrationCommands.workerStartStandalone.includes('ultracode'), 'worker-start must step down Claude chat-only ultracode')
        assert.ok(
          (tClaude.routing?.fidelityAdjustments?.length ?? 0) >= 1 || topFidelity.some((a) => a.taskId === 't_claude'),
          'Claude ultracode step-down must be reported in fidelityAdjustments[]',
        )
        assert.ok(!tDsh.orchestrationCommands.workerStartStandalone.includes('--model'), 'worker-start must strip --model for dsh')
        assert.ok(!tDsh.orchestrationCommands.workerStartStandalone.includes('--effort'), 'worker-start must strip --effort for dsh')
        assert.ok(
          (tDsh.routing?.fidelityAdjustments?.length ?? 0) >= 1 || topFidelity.some((a) => a.taskId === 't_dsh'),
          'dsh stripping must be reported in fidelityAdjustments[]',
        )

        // Path B: Panel local Quick Dispatch -> preserves full fidelity with --surface chat --focus
        const qdClaude = (await worker.request('router.quickDispatch', {
          roleKey: 'builtin/architect',
          taskDescription: 'Quick architecture check',
          track: 'deep',
          workspace: workspaceDir,
        })) as { ok: boolean }
        const qdDsh = (await worker.request('router.quickDispatch', {
          roleKey: 'builtin/implementer',
          taskDescription: 'Quick implementation',
          track: 'execution',
          workspace: workspaceDir,
        })) as { ok: boolean }

        assert.equal(qdClaude.ok, true, JSON.stringify(qdClaude))
        assert.equal(qdDsh.ok, true, JSON.stringify(qdDsh))

        const loggedCalls = (await fs.readFile(cliLog, 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as string[])
        const claudeCall = loggedCalls.find((args) => args.includes('claude'))!
        const dshCall = loggedCalls.find((args) => args.includes('dsh'))!

        assert.ok(claudeCall.includes('--surface') && claudeCall.includes('chat') && claudeCall.includes('--focus'))
        assert.ok(claudeCall.includes('ultracode'), 'local Quick Dispatch must preserve Claude ultracode on --surface chat')
        assert.ok(dshCall.includes('--surface') && dshCall.includes('chat') && dshCall.includes('--focus'))
        assert.ok(dshCall.includes('--model') && dshCall.includes('--effort'), 'local Quick Dispatch must preserve dsh --model/--effort on --surface chat')
      } finally {
        await worker.deactivate()
      }
    })
  })

  test('A4 · Q4=B non-local workspace honest degradation (hard-disabled Quick Dispatch + SSH/paired-server plan guardrails)', async () => {
    await withAcceptanceSandbox(async ({ dataDir, workspaceDir, setEnv }) => {
      setEnv({ ORCA_TAR_DISABLE_IPC: '0', ORCA_TAR_DISABLE_CLI_DISPATCH: '0' })

      const host = createHost(workspaceDir, { hostId: 'ssh:devbox' })
      const worker = await mountWorker(workerMod, { host })
      try {
        // Hard-refuse Quick Dispatch on non-local host
        const dispatchRes = (await worker.request('router.quickDispatch', {
          roleKey: 'builtin/reviewer',
          taskDescription: 'Should be refused on SSH host',
          workspace: workspaceDir,
        })) as { ok: boolean; code?: string }
        assert.equal(dispatchRes.ok, false)
        assert.equal(dispatchRes.code, 'REMOTE_HOST_DISPATCH_UNSUPPORTED')

        // tar_plan_team classifies ssh honestly and disables Readonly Manifest
        const sshPlan = await ipcExec(dataDir, 'tar_plan_team', {
          workspace: workspaceDir,
          roleKey: 'builtin/reviewer',
          taskDescription: 'Review remote code',
        })
        assert.equal(sshPlan.ok, true, JSON.stringify(sshPlan))
        const cap = sshPlan.data?.environmentCapability as {
          hostKind: string
          quickDispatchAllowed: boolean
          canScanLocalManifest: boolean
        }
        assert.equal(cap.hostKind, 'ssh')
        assert.equal(cap.quickDispatchAllowed, false)
        assert.equal(cap.canScanLocalManifest, false)

        // SSH refuses new-child isolation
        const sshNewChild = await ipcExec(dataDir, 'tar_plan_team', {
          workspace: workspaceDir,
          roleKey: 'builtin/implementer',
          workspaceIsolation: 'new-child',
          taskDescription: 'Edit remote',
        })
        assert.equal(sshNewChild.data?.ok, false)
        assert.equal(sshNewChild.data?.code, 'SSH_NEW_WORKTREE_FORBIDDEN')
      } finally {
        await worker.deactivate()
      }

      // Paired-server check
      const pairedHost = createHost(workspaceDir, { hostId: 'paired:gpu-box' })
      const pairedWorker = await mountWorker(workerMod, { host: pairedHost })
      try {
        const pairedPlan = await ipcExec(dataDir, 'tar_plan_team', {
          workspace: workspaceDir,
          roleKey: 'builtin/reviewer',
          taskDescription: 'Review on paired host',
          workspaceIsolation: 'current',
        })
        assert.equal(pairedPlan.ok, true, JSON.stringify(pairedPlan))
        const pairedCap = pairedPlan.data?.environmentCapability as { hostKind: string; quickDispatchAllowed: boolean }
        assert.equal(pairedCap.hostKind, 'paired-server')
        assert.equal(pairedCap.quickDispatchAllowed, false)
      } finally {
        await pairedWorker.deactivate()
      }
    })
  })

  test('A5 · SkillLens $0 observation loop: L1 worker-read + TAR-META feeds diagnostics with non-empty targetObservations and coverageReport', async () => {
    await withAcceptanceSandbox(async ({ dataDir, workspaceDir }) => {
      const nowMs = Date.UTC(2026, 11, 19, 14, 0, 0)
      const planId = 'plan_acc_a5'
      const planDir = path.join(dataDir, 'plans', planId)
      await fs.mkdir(planDir, { recursive: true })
      await fs.writeFile(
        path.join(planDir, 'plan.json'),
        JSON.stringify({
          planId,
          createdAt: new Date(nowMs - 3_600_000).toISOString(),
          tasks: [
            {
              planTaskId: 't1',
              roleKey: 'builtin/reviewer',
              track: 'balanced',
              personaSha256: 'sha256-reviewer-acc',
              plannedAgent: 'claude',
              plannedModel: 'claude-sonnet-4-6',
              writeTools: false,
            },
          ],
        }),
        'utf8',
      )

      const specContent = [
        '# [Code Reviewer] Inspect auth module',
        `<!-- TAR-META: ${JSON.stringify({ v: 1, planId, planTaskId: 't1', roleKey: 'builtin/reviewer', track: 'balanced', personaSha256: 'sha256-reviewer-acc', isolation: 'current', writeTools: false, plannedAgent: 'claude', plannedModel: 'claude-sonnet-4-6', plannedEffort: 'high' })} -->`,
        '',
        'Review auth boundaries.',
      ].join('\n')

      const report = await harvestOrcaObservations({
        dataDir,
        windowDays: 7,
        minTriggers: 1,
        now: () => nowMs,
        workspaceDirs: [workspaceDir],
        cliRunner: async (args: string[]) => {
          if (args[0] === 'orchestration' && args[1] === 'worker-list') {
            // Mirror real Orca 1.4.314 `{ ok, result: { workers } }` envelope and `agent/model` format
            return {
              ok: true,
              data: {
                ok: true,
                result: {
                  workers: [
                    {
                      dispatchId: 'ctx_a5_1',
                      runId: 'run_a5_1',
                      taskId: 'task_a5_1',
                      state: 'failed',
                      agent: 'claude/claude-sonnet-4-6',
                      startedAt: new Date(nowMs - 900_000).toISOString(),
                      updatedAt: new Date(nowMs - 600_000).toISOString(),
                      sessionId: 'sess-a5-1',
                    },
                  ],
                },
              },
            }
          }
          if (args[0] === 'orchestration' && args[1] === 'worker-read') {
            // Mirror real Orca 1.4.314 `{ ok, result: { transcript: { messages: [{ blocks }], nextCursor } } }`
            return {
              ok: true,
              data: {
                ok: true,
                result: {
                  dispatchId: 'ctx_a5_1',
                  transcript: {
                    nextCursor: 'cur-a5-1',
                    messages: [
                      {
                        role: 'user',
                        timestamp: nowMs - 850_000,
                        blocks: [{ type: 'text', text: specContent }],
                      },
                      {
                        role: 'assistant',
                        timestamp: nowMs - 700_000,
                        blocks: [
                          { type: 'tool-call', callId: 'tc-1', name: 'bash', input: { command: 'npm test' }, exitCode: 1 },
                          { type: 'tool-result', callId: 'tc-1', isError: true, output: 'AssertionError: expected 401 got 200' },
                        ],
                      },
                    ],
                  },
                },
              },
            }
          }
          return { ok: false, error: 'unsupported' }
        },
        orcaSessions: [
          {
            sessionId: 'sess-a5-1',
            agent: 'claude',
            model: 'claude-sonnet-4-6',
            totalTokens: 12400,
            messageCount: 8,
            updatedAt: new Date(nowMs - 600_000).toISOString(),
          },
        ],
      })

      assert.equal(report.ok, true)
      assert.ok(report.validSessions >= 1)
      assert.ok(report.diagnostics.buckets.length >= 1, 'diagnostics must receive non-empty targetObservations from L1')
      assert.ok(report.diagnostics.buckets.some((b: { targetKey: string }) => b.targetKey === 'prompt:builtin/reviewer'))
      assert.equal(report.coverageReport.orchestrationWorkers.level, 'full')
      assert.equal(report.coverageReport.sessionTokenMetadata.enrichedSessions, 1)
      assert.ok(Array.isArray(report.coverageReport.explicitBlindSpots) && report.coverageReport.explicitBlindSpots.length >= 1)
      const wm = await readWatermark(dataDir)
      assert.equal(wm.schemaVersion, WATERMARK_SCHEMA_VERSION)
    })
  })

  test('A6 · SkillOpt strict Q1=B isolation, 1-click adopt (evolved + zero .tar-origin.json + projection), and secondary force rollback', async () => {
    await withAcceptanceSandbox(async ({ homeDir, dataDir, skillsDir, workspaceDir }) => {
      // Seed Deck skill (must be patch-only)
      const deckDir = path.join(skillsDir, 'tdd')
      await fs.mkdir(deckDir, { recursive: true })
      const deckOriginal = makeSkillDoc('tdd')
      await fs.writeFile(path.join(deckDir, 'SKILL.md'), deckOriginal, 'utf8')
      const deckHash = await hashTree(deckDir)
      await fs.writeFile(
        path.join(skillsDir, MATT_DECK_MANIFEST_FILE),
        JSON.stringify({ schemaVersion: 1, skills: { tdd: { treeSha256: deckHash.treeSha256, fileCount: deckHash.fileCount } } }),
        'utf8',
      )

      const host = createHost(workspaceDir)
      const worker = await mountWorker(workerMod, { host })
      try {
        // Wait for activation sync to register team-role in .tar-skills.json
        for (let i = 0; i < 40; i += 1) {
          if (await exists(path.join(skillsDir, TAR_MANIFEST_FILE))) break
          await wait(30)
        }

        // 1. Deck skill -> global refused with DECK_OWNED_SKILL_PATCH_ONLY; read-only patch allowed & bytes untouched
        const deckCandidate = makeSkillDoc('tdd', '- Added strict red-green-refactor assertion.')
        const deckStage = await stageProposal({
          dataDir,
          runId: 'run-a6-deck',
          proposalId: 'prop-a6-deck',
          targetType: 'skill',
          assetClass: 'A',
          targetName: 'tdd',
          baseContent: deckOriginal,
          candidateContent: deckCandidate,
          evalJudge: PASSING_JUDGE,
          availableSuccessCount: 1,
          skipDynamicReserved: true,
        })
        assert.equal(deckStage.ok, true, JSON.stringify(deckStage))

        const deckGlobal = (await worker.request('router.skilloptApply', {
          action: 'adopt',
          runId: 'run-a6-deck',
          proposalId: 'prop-a6-deck',
          scope: 'global',
        })) as { ok: boolean; code?: string }
        assert.equal(deckGlobal.ok, false)
        assert.equal(deckGlobal.code, 'DECK_OWNED_SKILL_PATCH_ONLY')

        const deckPatch = (await worker.request('router.skilloptApply', {
          action: 'adopt',
          runId: 'run-a6-deck',
          proposalId: 'prop-a6-deck',
          scope: 'patch',
        })) as { ok: boolean; mode?: string }
        assert.equal(deckPatch.ok, true)
        assert.equal(deckPatch.mode, 'patch')
        assert.equal(await fs.readFile(path.join(deckDir, 'SKILL.md'), 'utf8'), deckOriginal)

        // 2. TAR-managed skill (team-role) -> global adopt sets evolved:true, zero .tar-origin.json, refreshes symlinks
        const roleSkillPath = path.join(skillsDir, 'team-role', 'SKILL.md')
        const roleOriginal = await fs.readFile(roleSkillPath, 'utf8')
        const roleCandidate = `${roleOriginal.trimEnd()}\n\n## Verification Rule\n- Always verify target files before editing.\n`
        const roleStage = await stageProposal({
          dataDir,
          runId: 'run-a6-role',
          proposalId: 'prop-a6-role',
          targetType: 'skill',
          assetClass: 'A',
          targetName: 'team-role',
          baseContent: roleOriginal,
          candidateContent: roleCandidate,
          evalJudge: PASSING_JUDGE,
          availableSuccessCount: 1,
          skipDynamicReserved: true,
        })
        assert.equal(roleStage.ok, true, JSON.stringify(roleStage))

        const adoptRes = await adoptProposal({
          dataDir,
          runId: 'run-a6-role',
          proposalId: 'prop-a6-role',
          scope: 'global',
          homeDir,
          globalSkillsDir: skillsDir,
          installedAgents: ['claude', 'antigravity', 'dsh'],
          skipDynamicReserved: true,
        })
        assert.equal(adoptRes.ok, true, JSON.stringify(adoptRes))
        assert.equal(adoptRes.mode, 'global-tar-managed')
        assert.equal(await fs.readFile(roleSkillPath, 'utf8'), roleCandidate)
        assert.equal(await exists(path.join(skillsDir, 'team-role', '.tar-origin.json')), false, 'zero .tar-origin.json allowed')

        const tarManifest = JSON.parse(await fs.readFile(path.join(skillsDir, TAR_MANIFEST_FILE), 'utf8')) as {
          skills: Record<string, { evolved?: boolean }>
        }
        assert.equal(tarManifest.skills['team-role']?.evolved, true)
        assert.equal(await fs.readlink(path.join(homeDir, '.claude', 'skills', 'team-role')), '../../.agents/skills/team-role')

        // Subsequent manual sync must NOT overwrite evolved skill
        await worker.request('router.skillsSync', { action: 'sync', overwriteConflicts: false })
        assert.equal(await fs.readFile(roleSkillPath, 'utf8'), roleCandidate)

        // 3. Hand-edit evolved target -> rollback blocks with TARGET_MODIFIED_SINCE_ADOPT, then force:true restores atomically
        const handEdited = `${roleCandidate}\n<!-- manual user note -->\n`
        await fs.writeFile(roleSkillPath, handEdited, 'utf8')
        const blockedRollback = await rollbackProposal({
          dataDir,
          runId: 'run-a6-role',
          proposalId: 'prop-a6-role',
          homeDir,
          force: false,
          installedAgents: ['claude', 'antigravity'],
        })
        assert.equal(blockedRollback.ok, false)
        assert.equal(blockedRollback.code, 'TARGET_MODIFIED_SINCE_ADOPT')
        assert.ok(typeof blockedRollback.diff === 'string' && blockedRollback.diff.includes('manual user note'))

        const forcedRollback = await rollbackProposal({
          dataDir,
          runId: 'run-a6-role',
          proposalId: 'prop-a6-role',
          homeDir,
          force: true,
          installedAgents: ['claude', 'antigravity'],
        })
        assert.equal(forcedRollback.ok, true)
        assert.equal(await fs.readFile(roleSkillPath, 'utf8'), roleOriginal)
      } finally {
        await worker.deactivate()
      }
    })
  })

  test('A7 · tar-status 300ms ACK handshake (open vs closed panel) and idempotent AGENTS.md opt-in preserving user bytes', async () => {
    await withAcceptanceSandbox(async ({ workspaceDir }) => {
      const existingAgentsMd = '# My Project Rules\r\n\r\nKeep all APIs backwards compatible.\r\n'
      const agentsMdPath = path.join(workspaceDir, 'AGENTS.md')
      await fs.writeFile(agentsMdPath, existingAgentsMd, 'utf8')

      const host = createHost(workspaceDir)
      const worker = await mountWorker(workerMod, { host })
      try {
        // 1. Open panel path: ACK before timeout -> zero guide notifications
        const notifBefore = host.calls.filter((c) => c.method === 'notifications.show').length
        await worker.command('team-router.openStatusTarget')
        const navMsg = worker.posts.filter((m) => m.event === 'router.navigate').at(-1)
        assert.ok(navMsg, 'openStatusTarget must post router.navigate intent')
        const intentId = (navMsg!.payload as { id: string }).id
        const ack = (await worker.request('router.intent.ack', { id: intentId })) as { ok: boolean; acknowledged: boolean }
        assert.equal(ack.acknowledged, true)
        await wait(100)
        const notifAfterAck = host.calls.filter((c) => c.method === 'notifications.show').length
        assert.equal(notifAfterAck, notifBefore, 'acknowledged navigation must emit zero desktop notifications')

        // 2. Closed panel path: no ACK -> after timeout, emits 1 guide notification + bootstrap consumes one-shot intent
        await worker.command('team-router.openStatusTarget')
        await wait(110)
        const notifAfterTimeout = host.calls.filter((c) => c.method === 'notifications.show').length
        assert.equal(notifAfterTimeout, notifBefore + 1, 'unacknowledged navigation must emit exactly 1 guide notification')
        const boot = (await worker.request('router.bootstrap', {})) as { pendingNavigationIntent: { view: string } | null }
        assert.ok(boot.pendingNavigationIntent !== null, 'cold bootstrap must consume pendingNavigationIntent')

        // 3. AGENTS.md Opt-in write -> idempotent repeat write -> remove restores exact CRLF bytes
        const st0 = (await worker.request('router.rulesOptIn', { action: 'status' })) as { state: string }
        assert.equal(st0.state, 'not-installed')

        const w1 = (await worker.request('router.rulesOptIn', { action: 'write' })) as { ok: boolean }
        assert.equal(w1.ok, true)
        const afterWrite1 = await fs.readFile(agentsMdPath, 'utf8')
        assert.ok(afterWrite1.includes('team-agent-router:rules:start v1'))
        assert.ok(afterWrite1.includes('Keep all APIs backwards compatible.'))

        await worker.request('router.rulesOptIn', { action: 'write' })
        assert.equal(await fs.readFile(agentsMdPath, 'utf8'), afterWrite1, 'repeat write must be byte-idempotent')

        const rm = (await worker.request('router.rulesOptIn', { action: 'remove' })) as { ok: boolean }
        assert.equal(rm.ok, true)
        assert.equal(await fs.readFile(agentsMdPath, 'utf8'), existingAgentsMd, 'remove must restore exact original bytes')
      } finally {
        await worker.deactivate()
      }
    })
  })

  test('A8 · Realistic v0.3.0 -> v0.4.0 upgrade migration preserves orphan registry packs, relocates .tar-origin.json, upgrades config/watermark/sessions', async () => {
    await withAcceptanceSandbox(async ({ dataDir, skillsDir, workspaceDir }) => {
      // Seed realistic v0.3.0 dataDir matching live user install
      const packDir = path.join(dataDir, 'prompts', 'packs', 'team-agents', 'design')
      await fs.mkdir(packDir, { recursive: true })
      await fs.writeFile(
        path.join(packDir, 'ux-architect.md'),
        [
          '---',
          'name: UX 架构师',
          'description: 信息架构与交互规划专家',
          'track: deep',
          '---',
          '',
          '# UX 架构师',
          '负责设计清晰的布局骨架。',
        ].join('\n'),
        'utf8',
      )

      await fs.writeFile(
        path.join(dataDir, 'config.json'),
        JSON.stringify({
          version: 4,
          prompts: { fallbackMode: 'always-include', sources: [] },
          selection: { mode: 'self-judge', fallback: 'reject', defaultAgent: 'builtin/implementer' },
          routing: {
            autoInitialized: true,
            defaultAgent: 'claude',
            defaultDispatchMode: 'worktree',
            tracks: {
              deep: { agent: 'claude', model: 'glm-5.4[1m]', effort: 'xhigh', worktreeMode: 'current' },
            },
          },
        }),
        'utf8',
      )

      await fs.writeFile(
        path.join(dataDir, 'prompts', 'registry.json'),
        JSON.stringify({
          schemaVersion: 1,
          sources: [
            {
              id: 'team-agents',
              mode: 'snapshot',
              enabled: true,
              snapshotDir: path.join(dataDir, 'prompts', 'packs', 'team-agents'),
              label: 'team-agents',
              agentCount: 1,
            },
          ],
        }),
        'utf8',
      )

      await fs.writeFile(path.join(dataDir, 'sessions.json'), JSON.stringify({ workspaces: {} }), 'utf8')
      await fs.mkdir(path.join(dataDir, 'skillopt'), { recursive: true })
      await fs.writeFile(
        path.join(dataDir, 'skillopt', 'watermark.json'),
        JSON.stringify({ schemaVersion: 1, lastRunAt: '2026-12-19T14:00:00.000Z', lastEventCount: 100, windowDays: 7 }),
        'utf8',
      )

      // Seed legacy .tar-origin.json sidecar inside ~/.agents/skills/legacy-skill
      const legacySkillDir = path.join(skillsDir, 'legacy-skill')
      await fs.mkdir(legacySkillDir, { recursive: true })
      const legacySkillContent = makeSkillDoc('legacy-skill')
      await fs.writeFile(path.join(legacySkillDir, 'SKILL.md'), legacySkillContent, 'utf8')
      const legacySha = crypto.createHash('sha256').update(legacySkillContent).digest('hex')
      await fs.writeFile(
        path.join(legacySkillDir, '.tar-origin.json'),
        JSON.stringify({
          schemaVersion: 1,
          runId: 'run-v03-1',
          proposalId: 'prop-v03-1',
          targetType: 'skill',
          targetId: 'skill:legacy-skill',
          targetPath: path.join(legacySkillDir, 'SKILL.md'),
          candidateSha256: legacySha,
          status: 'active',
        }),
        'utf8',
      )

      const host = createHost(workspaceDir, { settings: { defaultDispatchMode: 'worktree' } })
      const worker = await mountWorker(workerMod, { host })
      try {
        // 1. Migration state recorded at schemaVersion 4
        const migState = JSON.parse(await fs.readFile(getMigrationStatePath(dataDir), 'utf8')) as {
          schemaVersion: number
          status: string
          upgradedFromV03: boolean
        }
        assert.equal(migState.schemaVersion, MIGRATION_SCHEMA_VERSION)
        assert.equal(migState.status, 'completed')
        assert.equal(migState.upgradedFromV03, true)

        // 2. Orphan registry.json source merged into config.json, selection dropped, defaultDispatchMode -> new-child
        const cfg = await loadConfig(dataDir)
        assert.ok(cfg.prompts.sources.some((s: { id: string }) => s.id === 'team-agents'))
        assert.equal(cfg.defaultWorkspaceIsolation, 'new-child')
        assert.equal('selection' in cfg, false)

        // Imported pack member is discoverable in live roster search!
        const search = (await worker.request('router.roster.search', { query: 'UX 架构师' })) as {
          members: Array<{ key: string }>
        }
        assert.ok(search.members.some((r) => r.key.includes('ux-architect')))

        // 3. Legacy .tar-origin.json relocated to dataDir/skillopt/origins/ and removed from skills dir
        assert.equal(await exists(path.join(legacySkillDir, '.tar-origin.json')), false)
        assert.equal(
          await exists(path.join(dataDir, 'skillopt', 'origins', 'run-v03-1', 'prop-v03-1', 'origin.json')),
          true,
        )

        // 4. sessions.json archived and watermark.json upgraded to schemaVersion 2
        assert.equal(await exists(path.join(dataDir, 'sessions.json')), false)
        assert.equal(await exists(path.join(dataDir, 'sessions.v03.bak.json')), true)
        const wm = await readWatermark(dataDir)
        assert.equal(wm.schemaVersion, WATERMARK_SCHEMA_VERSION)
      } finally {
        await worker.deactivate()
      }
    })
  })
})
