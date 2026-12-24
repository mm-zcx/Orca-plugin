/**
 * ADR-0010 §4.4 Mandatory CI Budget Gate (`brief-budget.test.ts`):
 * Stress-tests 1-, 5-, 10-, and 20-ticket DAGs with oversized 15 KiB third-party Role Personas
 * and 20 KiB ticket bodies to guarantee every hard volume ceiling, 0-byte persona leakage
 * into `coordinator-pack.md`, UTF-8 integrity, `FLOWDECK-META v3` / legacy `TAR-META v1|v2`
 * compatibility, and `Q1=B` zero-empty-role invariant.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { DemandTicketInput, OrcaAgentCatalog } from '../orca-types.ts'
import {
  COORDINATOR_HANDBOOK_HEADING,
  COORDINATOR_HANDBOOK_ITEMS,
  COORDINATOR_HANDBOOK_MAX_CHARS,
  COORDINATOR_PACK_ABS_MAX_CHARS,
  COORDINATOR_PACK_BASE_CHARS,
  COORDINATOR_PACK_PER_TICKET_CHARS,
  COORDINATOR_PROMPT_MAX_BYTES,
  COORDINATOR_PROMPT_MAX_CHARS,
  EMBEDDED_FAILOVER_IRON_RULES,
  FLOWDECK_META_MAX_BYTES,
  PATH_B_ROLE_BRIEF_MAX_BYTES,
  READONLY_GUARDRAIL_LINE,
  READONLY_MANIFEST_MAX_BYTES,
  READONLY_MANIFEST_MAX_FILES,
  ROLE_BRIEF_MAX_PERSONA_BYTES,
  SMART_ROUTING_OFF_FORBIDDEN_RE,
  SPEC_FILE_MAX_BYTES,
  buildCoordinatorPack,
  buildCoordinatorPrompt,
  buildPathBRoleBrief,
  buildPlanSpecFile,
  collectWorkspaceManifest,
  createConfigStore,
  createPromptRegistry,
  formatCoordinatorHandbookSection,
  formatFlowDeckMetaComment,
  maxCoordinatorPackChars,
  normalizeFlowDeckConfigV1,
  parseSpecMeta,
  planDemandExecution,
  truncatePersonaMarkdown,
  utf8ByteLength,
} from '../routing/index.ts'

const PERSONA_SENTINEL = 'UNIQUE_OVERSIZED_PERSONA_BODY_SECRET_TOKEN_987654'

function buildOversized15KiBPersona(): string {
  const sections: string[] = [
    '# Mega Specialist Persona',
    `Core instruction sentinel: ${PERSONA_SENTINEL} 🚀 中文边界安全测试。`,
  ]
  for (let i = 1; i <= 25; i += 1) {
    sections.push(
      `## Section ${i}: Deep Domain Rules\n` +
        `Detailed guidance for module ${i} with CJK chars 架构契约边界验证与性能剖析说明 and emoji 🎯. `.repeat(10),
    )
  }
  const body = sections.join('\n\n')
  assert.ok(utf8ByteLength(body) >= 15_000, `expected >= 15 KiB persona, got ${utf8ByteLength(body)} B`)
  return body
}

function buildOversized20KiBTicketBody(ticketKey: string): string {
  const head = `## 背景与目标\n这是工单 #${ticketKey} 的核心前置约束与上下文。`
  const middle = `冗长历史讨论记录与中间日志片段（工单 #${ticketKey}）🚀 测试多字节字符边界。`.repeat(300)
  const tail = `\n## 最终验收条款\n- 验收项 A: 工单 #${ticketKey} 必须保留尾部验收标准。`
  const full = `${head}\n\n${middle}\n\n${tail}`
  assert.ok(utf8ByteLength(full) >= 20_000, `expected >= 20 KiB ticket body, got ${utf8ByteLength(full)} B`)
  return full
}

function makeBudgetCatalog(): OrcaAgentCatalog {
  return {
    probedAt: 1_700_000_000_000,
    source: 'test',
    agents: [
      {
        id: 'claude',
        name: 'Claude',
        isDefault: true,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'claude-opus-4-7',
            resolvedModel: 'claude-opus-4-7',
            label: 'Opus',
            description: 'Heavy',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [{ value: 'high', label: 'High' }, { value: 'low', label: 'Low' }],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'antigravity',
        name: 'Antigravity',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'gemini-4-neon',
            resolvedModel: 'gemini-4-neon',
            label: 'Neon',
            description: 'Balanced',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [{ value: 'high', label: 'High' }],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'dsh',
        name: 'DSH',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'deepseek-chat',
            resolvedModel: 'deepseek-chat',
            label: 'DSH',
            description: 'Backup',
            isDefault: true,
            defaultEffort: 'medium',
            efforts: [{ value: 'medium', label: 'Medium' }],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'codex',
        name: 'Codex',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'gpt-5-codex',
            resolvedModel: 'gpt-5-codex',
            label: 'Codex',
            description: 'Backup 3',
            isDefault: true,
            defaultEffort: 'medium',
            efforts: [{ value: 'medium', label: 'Medium' }],
            effortsKnown: true,
          },
        ],
      },
    ],
  }
}

describe('brief-budget: ADR-0010 §4.1–§4.4 hard ceilings & 1/5/10/20-ticket stress tests', () => {
  it('truncates 15 KiB persona cleanly at Markdown heading boundaries <= 3,072 B with intact UTF-8 and pointer', () => {
    const huge = buildOversized15KiBPersona()
    const fakePath = '/tmp/packs/mega/mega-specialist.md'
    const res = truncatePersonaMarkdown(huge, fakePath)
    assert.equal(res.truncated, true)
    assert.ok(utf8ByteLength(res.text) <= ROLE_BRIEF_MAX_PERSONA_BYTES)
    assert.ok(res.text.includes(fakePath))
    assert.ok(!res.text.includes('\uFFFD'), 'truncated UTF-8 must contain zero replacement characters')
  })

  it('clamps FLOWDECK-META v3 <= 1,024 B and parses both FLOWDECK-META v3 and legacy TAR-META v1|v2', () => {
    const formatted = formatFlowDeckMetaComment({
      planId: 'plan_'.repeat(30),
      ticketKey: '115',
      roleKey: 'custom-pack/'.repeat(20),
      track: 'deep',
      isolation: 'new-child',
      writeTools: true,
      plannedPrimary: 'claude',
      selectedAgent: 'antigravity',
      selectedModel: 'very-long-model-name-'.repeat(25),
      selectedEffort: 'high',
      routingDecision: 'spilled_over',
      hopIndex: 1,
    })
    assert.ok(utf8ByteLength(formatted.line) <= FLOWDECK_META_MAX_BYTES)
    const parsedV3 = parseSpecMeta(`# [#115] Title\n${formatted.line}\nBody`)
    assert.equal(parsedV3?.format, 'flowdeck')
    assert.equal(parsedV3?.v, 3)
    assert.equal(parsedV3?.ticketKey, '115')
    assert.equal(parsedV3?.hopIndex, 1)

    // Backward compatibility with legacy TAR-META v1 & v2
    const parsedTarV1 = parseSpecMeta(
      '# [Arch] Legacy\n<!-- TAR-META: {"v":1,"planId":"p1","planTaskId":"t1","roleKey":"builtin/architect","plannedAgent":"claude"} -->\n',
    )
    assert.equal(parsedTarV1?.format, 'tar')
    assert.equal(parsedTarV1?.v, 1)
    assert.equal(parsedTarV1?.selectedAgent, 'claude')

    const parsedTarV2 = parseSpecMeta(
      '# [Arch] Legacy\n<!-- TAR-META: {"v":2,"planId":"p2","planTaskId":"t2","roleKey":"builtin/architect","plannedPrimaryAgent":"claude","selectedAgent":"dsh","hopIndex":1} -->\n',
    )
    assert.equal(parsedTarV2?.format, 'tar')
    assert.equal(parsedTarV2?.v, 2)
    assert.equal(parsedTarV2?.selectedAgent, 'dsh')
    assert.equal(parsedTarV2?.plannedPrimary, 'claude')
  })

  it('clamps Path B standalone Role Brief strictly <= 8,192 B with 15 KiB persona + 20 KiB ticket body', () => {
    const brief = buildPathBRoleBrief({
      ticketKey: '901',
      title: 'Stress test Path B single ticket brief',
      body: buildOversized20KiBTicketBody('901'),
      url: 'https://github.com/mm-zcx/Orca-plugin/issues/901',
      smartRoutingEffective: true,
      roleKey: 'mega/specialist',
      roleName: 'Mega Specialist',
      personaMarkdown: buildOversized15KiBPersona(),
      personaPath: '/packs/mega/specialist.md',
      writeTools: true,
    })
    assert.ok(brief.bytes <= PATH_B_ROLE_BRIEF_MAX_BYTES, `Path B brief ${brief.bytes} > ${PATH_B_ROLE_BRIEF_MAX_BYTES}`)
    assert.equal(brief.personaTruncated, true)
    assert.equal(brief.bodyTruncated, true)
    assert.ok(brief.markdown.includes('flowdeck_context'))
    assert.ok(brief.markdown.includes('flowdeck_issue_get(key="901", body="full")'))
    assert.ok(brief.markdown.includes('/packs/mega/specialist.md'))
    assert.ok(!brief.markdown.includes('\uFFFD'))
  })

  it('clamps readonly spec & Path B brief within ceilings with a full <= 2,048 B workspace map, 15 KiB persona, and 20 KiB body', async () => {
    assert.equal(READONLY_MANIFEST_MAX_FILES, 80)
    assert.equal(READONLY_MANIFEST_MAX_BYTES, 2_048)

    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
    const map = await collectWorkspaceManifest(repoRoot, {
      title: '[U1] 宿主视觉令牌、五层 Surface Tier、卡片网格与 4 条新构建门禁',
      body: 'Part of #144（规格：`docs/specs/flowdeck-ux-flow-and-ui-fit.md`）。完成 FlowDeck 面板的宿主视觉贴合底座。',
      labels: ['ready-for-agent'],
      files: [],
    })
    assert.equal(map.source, 'workspace-map')
    assert.ok(map.totalBytes <= READONLY_MANIFEST_MAX_BYTES)
    assert.notEqual(map.truncatedReason, 'maxBytes')

    const spec = buildPlanSpecFile({
      planId: 'plan_ro_budget',
      ticketKey: '145',
      title: 'Stress readonly spec with workspace map',
      body: buildOversized20KiBTicketBody('145'),
      smartRoutingEffective: true,
      roleKey: 'mega/reviewer',
      roleName: 'Mega Reviewer',
      personaMarkdown: buildOversized15KiBPersona(),
      personaPath: '/packs/mega/reviewer.md',
      writeTools: false,
      workspaceManifest: map,
    })
    assert.ok(spec.bytes <= SPEC_FILE_MAX_BYTES, `readonly spec ${spec.bytes} > ${SPEC_FILE_MAX_BYTES}`)
    assert.ok(spec.markdown.includes('## 只读工作区地图'))
    assert.ok(spec.markdown.includes(READONLY_GUARDRAIL_LINE))
    assert.ok(!spec.markdown.includes('\uFFFD'))

    const pathB = buildPathBRoleBrief({
      ticketKey: '145',
      title: 'Stress readonly Path B brief with workspace map',
      body: buildOversized20KiBTicketBody('145'),
      smartRoutingEffective: true,
      roleKey: 'mega/reviewer',
      roleName: 'Mega Reviewer',
      personaMarkdown: buildOversized15KiBPersona(),
      personaPath: '/packs/mega/reviewer.md',
      writeTools: false,
      workspaceManifest: map,
    })
    assert.ok(pathB.bytes <= PATH_B_ROLE_BRIEF_MAX_BYTES, `readonly Path B ${pathB.bytes} > ${PATH_B_ROLE_BRIEF_MAX_BYTES}`)
    assert.ok(pathB.markdown.includes('## 只读工作区地图'))
    assert.ok(pathB.markdown.includes(READONLY_GUARDRAIL_LINE))
    assert.ok(!pathB.markdown.includes('\uFFFD'))
  })

  for (const ticketCount of [1, 5, 10, 20] as const) {
    it(`passes all ADR-0010 volume ceilings & zero-persona-leakage for N=${ticketCount} tickets with 15 KiB persona + 20 KiB bodies`, async () => {
      const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), `fd-stress-${ticketCount}-`))
      const tmpPack = await fs.mkdtemp(path.join(os.tmpdir(), `fd-megapack-${ticketCount}-`))
      try {
        // Install an oversized 15 KiB third-party persona that matches our tickets
        await fs.writeFile(
          path.join(tmpPack, 'mega-specialist.md'),
          `---\nname: Mega Specialist\ndescription: Handles stress mega workflow tasks\ntrack: execution\nwriteTools: true\n---\n${buildOversized15KiBPersona()}\n`,
          'utf8',
        )

        const configStore = createConfigStore({ dataDir: tmpData })
        const registry = createPromptRegistry({ dataDir: tmpData, configStore })
        const imported = await registry.importSource({
          sourcePath: tmpPack,
          mode: 'snapshot',
          namespace: 'mega',
        })
        assert.equal(imported.ok, true)

        const cfg = normalizeFlowDeckConfigV1({
          ...(await configStore.load()),
          routing: {
            tracks: {
              deep: {
                agent: 'claude',
                model: 'claude-opus-4-7',
                effort: 'high',
                workspaceIsolation: 'current',
                fallbacks: [
                  { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
                  { agent: 'dsh', model: 'deepseek-chat', effort: 'medium' },
                  { agent: 'codex', model: 'gpt-5-codex', effort: 'medium' },
                ],
              },
              balanced: {
                agent: 'claude',
                model: 'claude-opus-4-7',
                effort: 'high',
                workspaceIsolation: 'current',
                fallbacks: [
                  { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
                  { agent: 'dsh', model: 'deepseek-chat', effort: 'medium' },
                  { agent: 'codex', model: 'gpt-5-codex', effort: 'medium' },
                ],
              },
              execution: {
                agent: 'claude',
                model: 'claude-opus-4-7',
                effort: 'low',
                workspaceIsolation: 'new-child',
                fallbacks: [
                  { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
                  { agent: 'dsh', model: 'deepseek-chat', effort: 'medium' },
                  { agent: 'codex', model: 'gpt-5-codex', effort: 'medium' },
                ],
              },
            },
          },
        })

        // Build multi-wave DAG of N tickets (waves of up to 4 tickets each)
        const tickets: DemandTicketInput[] = []
        for (let i = 1; i <= ticketCount; i += 1) {
          const key = String(1000 + i)
          const deps = i > 4 ? [String(1000 + i - 4)] : []
          tickets.push({
            ticketKey: key,
            title: i % 3 === 0 ? '修一下这个问题' : `Stress mega workflow task ${i}`,
            body: buildOversized20KiBTicketBody(key),
            deps,
            files: [`src/mod-${i}/index.ts`],
          })
        }

        const res = await planDemandExecution(
          {
            cwd: tmpData,
            objective:
              'Very long stress test objective for FlowDeck deterministic precomputation engine '.repeat(4),
            tickets,
            forceOrchestration: true, // force Path A even for N=1 to verify coordinator pack
          },
          {
            dataDir: tmpData,
            config: cfg,
            hostKind: 'local',
            isGitRepo: true,
            agentCatalog: makeBudgetCatalog(),
            promptRegistry: registry,
          },
        )

        assert.equal(res.ok, true)
        assert.equal(res.executionPath, 'path_a')

        // 1. Coordinator Startup Prompt hard ceiling (<= 512 chars AND <= 768 bytes, path intact)
        const prompt = res.coordinatorPrompt!
        assert.ok(
          prompt.length <= COORDINATOR_PROMPT_MAX_CHARS,
          `N=${ticketCount} prompt chars ${prompt.length} > ${COORDINATOR_PROMPT_MAX_CHARS}`,
        )
        assert.ok(
          utf8ByteLength(prompt) <= COORDINATOR_PROMPT_MAX_BYTES,
          `N=${ticketCount} prompt bytes ${utf8ByteLength(prompt)} > ${COORDINATOR_PROMPT_MAX_BYTES}`,
        )
        assert.ok(prompt.includes(res.coordinatorPackPath!), 'coordinator-pack.md path must never be truncated')
        assert.ok(prompt.includes('手册在包的第 4 节'), 'coordinator startup prompt must point to Section 4 handbook')

        // 2. Compact `coordinator-pack.md` ceiling: <= min(16_000, 4_200 + 850 * N)
        const packMd = await fs.readFile(res.coordinatorPackPath!, 'utf8')
        const ceiling = maxCoordinatorPackChars(ticketCount)
        assert.ok(
          packMd.length <= ceiling,
          `N=${ticketCount} coordinator-pack.md chars ${packMd.length} > ceiling ${ceiling}`,
        )
        if (ticketCount === 5) {
          const maxPackChars5 = maxCoordinatorPackChars(5)
          assert.ok(
            packMd.length <= maxPackChars5,
            `5-ticket coordinator-pack.md ${packMd.length} > ${maxPackChars5}`,
          )
        }

        // Fixed 4-section order: Section 1 < Section 2 < Section 3 < Section 4
        const idx1 = packMd.indexOf('## 1. 计划自检结果')
        const idx2 = packMd.indexOf('## 2. 集成分支与启动命令')
        const idx3 = packMd.indexOf('## 3. 容灾 5 步铁律')
        const idx4 = packMd.indexOf(COORDINATOR_HANDBOOK_HEADING)
        assert.ok(idx1 >= 0, 'Section 1 missing')
        assert.ok(idx2 > idx1, 'Section 2 must follow Section 1')
        assert.ok(idx3 > idx2, 'Section 3 must follow Section 2')
        assert.ok(idx4 > idx3, 'Section 4 handbook must follow Section 3 iron rules')

        // 3. ZERO Role Persona body bytes leaked into coordinator-pack.md
        assert.ok(
          !packMd.includes(PERSONA_SENTINEL),
          `N=${ticketCount} persona body leaked into coordinator-pack.md!`,
        )

        // 4. Core commands & 5-Step Failover Iron Rules NEVER truncated
        assert.ok(packMd.includes('run-create'))
        assert.ok(packMd.includes('task-create'))
        assert.ok(packMd.includes('worker-start'))
        assert.ok(packMd.includes('circuit_broken'))
        assert.ok(packMd.includes('flowdeck_routing(action="cooldown_set"'))
        // retry-2 / retry-3 MUST NOT be inlined in coordinator-pack.md (only in plan.json)
        assert.ok(!packMd.includes('retry-2'))
        assert.ok(!packMd.includes('retry-3'))

        // 5. plan.json v3 holds full retry-1..3 recipes
        const planJson = JSON.parse(await fs.readFile(res.planJsonPath!, 'utf8'))
        assert.equal(planJson.schemaVersion, 3)
        assert.equal(planJson.tasks.length, ticketCount)
        assert.equal(planJson.tasks[0].retryRecipes.length, 3)

        // 6. Every materialized `specs/<key>.md` obeys <= 12,288 B, FLOWDECK-META <= 1,024 B, Q1=B non-empty role
        for (const task of res.tasks ?? []) {
          assert.ok(task.roleKey.length > 0, `Q1=B violation: empty roleKey for ticket ${task.ticketKey}`)
          const specText = await fs.readFile(task.specPath!, 'utf8')
          const specBytes = utf8ByteLength(specText)
          assert.ok(
            specBytes <= SPEC_FILE_MAX_BYTES,
            `N=${ticketCount} ticket #${task.ticketKey} spec ${specBytes} B > ${SPEC_FILE_MAX_BYTES} B`,
          )
          assert.ok(specText.startsWith(`# [#${task.ticketKey}]`), 'Line 1 must retain [#key] prefix')
          const lines = specText.split('\n')
          assert.ok(utf8ByteLength(lines[1]) <= FLOWDECK_META_MAX_BYTES, 'FLOWDECK-META line > 1,024 B')
          const meta = parseSpecMeta(specText)
          assert.equal(meta?.v, 3)
          assert.equal(meta?.ticketKey, task.ticketKey)
          assert.ok(specText.includes('flowdeck_context'))
          assert.ok(specText.includes('worker_done'))
          assert.ok(!specText.includes('\uFFFD'), `UTF-8 corruption in spec #${task.ticketKey}`)
        }
      } finally {
        await fs.rm(tmpData, { recursive: true, force: true })
        await fs.rm(tmpPack, { recursive: true, force: true })
      }
    })
  }
})

describe('T7: coordinator handbook (Section 4), updated budget, trimming priority & startup prompt', () => {
  it('sets base budget to 4,200 while keeping 850/ticket and 16,000 cap unchanged', () => {
    assert.equal(COORDINATOR_PACK_BASE_CHARS, 4_200)
    assert.equal(COORDINATOR_PACK_PER_TICKET_CHARS, 850)
    assert.equal(COORDINATOR_PACK_ABS_MAX_CHARS, 16_000)
    assert.equal(COORDINATOR_HANDBOOK_MAX_CHARS, 2_400)
    assert.equal(maxCoordinatorPackChars(1), 5_050)
    assert.equal(maxCoordinatorPackChars(5), 8_450)
    assert.equal(maxCoordinatorPackChars(10), 12_700)
    assert.equal(maxCoordinatorPackChars(20), 16_000)
  })

  it('embeds 15 single-line handbook items <= 2,400 chars with T1 item-7 & acceptance-install item-13 and 0 routing keywords', () => {
    assert.equal(COORDINATOR_HANDBOOK_ITEMS.length, 15)
    COORDINATOR_HANDBOOK_ITEMS.forEach((line, idx) => {
      assert.ok(line.startsWith(`${idx + 1}. `), `handbook item ${idx + 1} must start with "${idx + 1}. "`)
      assert.equal(line.includes('\n'), false, `handbook item ${idx + 1} must be a single line`)
    })

    const sec = formatCoordinatorHandbookSection()
    assert.equal(sec.trimmed, false)
    const fullText = sec.lines.join('\n')
    assert.ok(
      fullText.length <= COORDINATOR_HANDBOOK_MAX_CHARS,
      `handbook section ${fullText.length} chars > ${COORDINATOR_HANDBOOK_MAX_CHARS}`,
    )

    // Item 7 rewritten per T1 finding #2: check run-current for THIS run's id (not merely empty)
    const item7 = COORDINATOR_HANDBOOK_ITEMS[6]
    assert.ok(item7.includes('run-current'), 'item 7 must mention run-current')
    assert.ok(item7.includes('没有这次运行的 id'), 'item 7 must check for this run id')
    assert.ok(item7.includes('run-create'), 'item 7 must note run-create does not unbind other runs')

    // Item 11 dependency install command & directory
    const item11 = COORDINATOR_HANDBOOK_ITEMS[10]
    assert.ok(item11.includes('cd packages/flowdeck && npm ci'))
    assert.ok(item11.includes('EUSAGE'))

    // Item 13 acceptance-install checklist (commands for coordinator; plugin itself never calls install)
    const item13 = COORDINATOR_HANDBOOK_ITEMS[12]
    assert.ok(item13.includes('orca plugin inspect'))
    assert.ok(item13.includes('orca plugin list'))
    assert.ok(item13.includes('orca plugin install'))
    assert.ok(item13.includes('--approve'))
    assert.ok(item13.includes('flowdeck_context'))

    // Must remain routing-token-free so smartRouting=false packs stay clean
    assert.equal(SMART_ROUTING_OFF_FORBIDDEN_RE.test(fullText), false)
  })

  it('fixes the 4-section order with Section 4 directly after Section 3 in both smartRouting ON and OFF modes', () => {
    const baseInput = {
      planId: 'plan_order_check',
      objective: 'Verify fixed 4-section coordinator pack layout',
      workspaceDir: '/tmp/repo',
      hostKind: 'local' as const,
      planJsonPath: '/tmp/data/plans/plan_order_check/plan.json',
      integrationBranch: 'integrate/t7-order',
      baseCommit: '6dfe9fc',
      concurrencyCeiling: 2,
      runCreateCommand: "orca orchestration run-create --objective 'Verify layout' --json --environment local",
      tasks: [
        {
          ticketKey: '168',
          taskTitle: '[#168] T7 handbook',
          wave: 0,
          track: 'execution' as const,
          roleKey: 'builtin/implementer',
          roleName: 'Implementer',
          writeTools: true,
          workspaceIsolation: 'new-child' as const,
          selectedAgent: 'claude',
          selectedModel: 'claude-opus-4-7',
          selectedEffort: 'high',
          routingDecision: 'primary' as const,
          hopIndex: 0,
          specFilePath: '/tmp/data/plans/plan_order_check/specs/168.md',
          effectiveDependsOn: [],
          taskCreateCommand: "orca orchestration task-create --run <run_id> --task-title '[#168] T7 handbook' --json",
          workerStartCommand:
            'orca orchestration worker-start --task-id <task_168> --worktree new-child --base-branch integrate/t7-order --spec-file /tmp/data/plans/plan_order_check/specs/168.md --json',
          retryRecipes: [],
        },
      ],
    }

    const packOn = buildCoordinatorPack({ ...baseInput, smartRoutingEffective: true })
    const on1 = packOn.markdown.indexOf('## 1. 计划自检结果')
    const on2 = packOn.markdown.indexOf('## 2. 集成分支与启动命令')
    const on3 = packOn.markdown.indexOf('## 3. 容灾 5 步铁律')
    const on4 = packOn.markdown.indexOf('## 4. 协调者手册')
    assert.ok(on1 >= 0 && on2 > on1 && on3 > on2 && on4 > on3, 'ON mode must follow fixed 1->2->3->4 order')
    assert.equal(packOn.markdown.slice(on3, on4).includes(EMBEDDED_FAILOVER_IRON_RULES[4]), true)
    assert.equal(packOn.markdown.slice(on4).includes(COORDINATOR_HANDBOOK_ITEMS[14]), true)

    const packOff = buildCoordinatorPack({ ...baseInput, smartRoutingEffective: false })
    const off1 = packOff.markdown.indexOf('## 1. 计划自检结果')
    const off2 = packOff.markdown.indexOf('## 2. 集成分支与启动命令')
    const off3 = packOff.markdown.indexOf('## 3. 执行纪律')
    const off4 = packOff.markdown.indexOf('## 4. 协调者手册')
    assert.ok(off1 >= 0 && off2 > off1 && off3 > off2 && off4 > off3, 'OFF mode must follow fixed 1->2->3->4 order')
    assert.equal(SMART_ROUTING_OFF_FORBIDDEN_RE.test(packOff.markdown), false)
  })

  it('trims per-ticket fallback details FIRST, trims Section 4 handbook LAST, and NEVER trims Section 3 iron rules', () => {
    const makeTask = (idx: number, padLen: number) => {
      const key = String(700 + idx)
      const longSpec = `/tmp/very-long-workspace-path/${'segment/'.repeat(padLen)}plans/plan_trim/specs/${key}.md`
      const longRetryCmd =
        `orca orchestration worker-start --task-id <task_${key}> --retry-of <prev_dispatch_${key}> --agent antigravity --model gemini-4-neon --effort high --environment local --spec-file ${longSpec} --json`
      const longRecreateCmd =
        `orca orchestration worker-start --task-id <task_${key}> --retry-of <prev_dispatch_${key}> --agent antigravity --worktree new-child --base-branch integrate/t7-trim --environment local --spec-file ${longSpec} --json`
      return {
        ticketKey: key,
        taskTitle: `[#${key}] Trim test ticket ${idx}`,
        wave: idx === 1 ? 0 : 1,
        track: 'execution' as const,
        roleKey: 'builtin/implementer',
        roleName: 'Implementer',
        writeTools: true,
        workspaceIsolation: 'new-child' as const,
        selectedAgent: 'claude',
        selectedModel: 'claude-opus-4-7',
        selectedEffort: 'high',
        routingDecision: 'primary' as const,
        hopIndex: 0,
        specFilePath: longSpec,
        effectiveDependsOn: idx === 1 ? [] : ['701'],
        taskCreateCommand: `orca orchestration task-create --run <run_id> --task-title '[#${key}] Long ticket title ${'x'.repeat(30)}' --json`,
        workerStartCommand: `orca orchestration worker-start --task-id <task_${key}> --worktree new-child --base-branch integrate/t7-trim --spec-file ${longSpec} --json`,
        retryRecipes: [
          {
            hopIndex: 1,
            sourceLayer: 'track_fallback' as const,
            agent: 'antigravity',
            model: 'gemini-4-neon',
            effort: 'high',
            statusAtPlanTime: 'healthy' as const,
            statusNote: null,
            retryCommand: longRetryCmd,
            retryRecreateWorktreeCommand: longRecreateCmd,
            fidelityAdjustments: [],
          },
        ],
        note: `per-ticket note for ${key}`,
      }
    }

    // Case A: Moderate budget overflow -> per-ticket fallback details trimmed FIRST; full 15-item handbook & all 5 iron rules preserved
    const moderatePack = buildCoordinatorPack({
      planId: 'plan_trim_moderate',
      objective: 'Verify fallback details trimmed before handbook',
      workspaceDir: '/tmp/repo',
      hostKind: 'local',
      smartRoutingEffective: true,
      planJsonPath: '/tmp/plans/plan_trim_moderate/plan.json',
      integrationBranch: 'integrate/t7-trim',
      baseCommit: '6dfe9fc',
      concurrencyCeiling: 2,
      runCreateCommand: "orca orchestration run-create --objective 'Moderate trim' --json --environment local",
      tasks: [makeTask(1, 20), makeTask(2, 20)],
    })
    assert.ok(moderatePack.chars <= moderatePack.maxChars, `moderate ${moderatePack.chars} > ${moderatePack.maxChars}`)
    assert.equal(moderatePack.trimStageApplied, 1, 'moderate overflow should stop at Stage 1 (fallback details trimmed)')
    const modIdx2 = moderatePack.markdown.indexOf('## 2. 集成分支与启动命令')
    const modIdx3 = moderatePack.markdown.indexOf('## 3. 容灾 5 步铁律')
    const modSec2 = moderatePack.markdown.slice(modIdx2, modIdx3)
    assert.equal(modSec2.includes('retry-recreate'), false, 'per-ticket retry-recreate fallback detail must be trimmed first')
    assert.ok(modSec2.includes('plan.json'), 'trimmed retries must point to plan.json')
    for (const rule of EMBEDDED_FAILOVER_IRON_RULES) {
      assert.ok(moderatePack.markdown.includes(rule), `iron rule must never be trimmed: ${rule}`)
    }
    for (const item of COORDINATOR_HANDBOOK_ITEMS) {
      assert.ok(moderatePack.markdown.includes(item), `handbook item must stay intact during Stage 1: ${item}`)
    }

    // Case B: Extreme budget overflow -> all per-ticket fallback details dropped, handbook trimmed LAST, ALL 5 iron rules preserved verbatim
    const extremeTasks = Array.from({ length: 20 }, (_, i) => makeTask(i + 1, 40))
    const extremePack = buildCoordinatorPack({
      planId: 'plan_trim_extreme',
      objective: 'Verify handbook trimmed last and iron rules never trimmed',
      workspaceDir: '/tmp/repo',
      hostKind: 'local',
      smartRoutingEffective: true,
      planJsonPath: '/tmp/plans/plan_trim_extreme/plan.json',
      integrationBranch: 'integrate/t7-trim',
      baseCommit: '6dfe9fc',
      concurrencyCeiling: 4,
      runCreateCommand: "orca orchestration run-create --objective 'Extreme trim' --json --environment local",
      tasks: extremeTasks,
    })
    assert.ok(extremePack.chars <= extremePack.maxChars, `extreme ${extremePack.chars} > ${extremePack.maxChars}`)
    assert.equal(extremePack.trimStageApplied, 3)
    const extIdx2 = extremePack.markdown.indexOf('## 2. 集成分支与启动命令')
    const extIdx3 = extremePack.markdown.indexOf('## 3. 容灾 5 步铁律')
    const extIdx4 = extremePack.markdown.indexOf('## 4. 协调者手册')
    const extSec2 = extremePack.markdown.slice(extIdx2, extIdx3)
    assert.equal(extSec2.includes('retry-1'), false, 'all per-ticket retry-1 must be trimmed before handbook')
    assert.equal(extSec2.includes('retry-recreate'), false, 'all per-ticket retry-recreate must be trimmed before handbook')
    assert.ok(extIdx3 > extIdx2 && extIdx4 > extIdx3, 'Section 4 must stay after Section 3 even after trimming')
    assert.ok(
      extremePack.markdown.slice(extIdx4).includes('协调者手册因预算裁剪'),
      'handbook should be trimmed last when even Stage 3a exceeds maxChars',
    )
    assert.equal(
      extremePack.markdown.slice(extIdx4).includes(COORDINATOR_HANDBOOK_ITEMS[14]),
      false,
      'tail handbook items should be trimmed under extreme overflow',
    )
    for (const rule of EMBEDDED_FAILOVER_IRON_RULES) {
      assert.ok(extremePack.markdown.includes(rule), `iron rule must NEVER be trimmed under extreme overflow: ${rule}`)
    }
  })

  it('includes 「手册在包的第 4 节」 in coordinator startup prompt across normal, terse, and fallback variants', () => {
    const shortPath = '/Users/dev/.orca/flowdeck/plans/plan_123/coordinator-pack.md'
    const normal = buildCoordinatorPrompt({
      objective: '完成 T7 协调者手册与预算',
      coordinatorPackPath: shortPath,
      ticketCount: 5,
      waveCount: 2,
    })
    assert.ok(normal.prompt.includes('手册在包的第 4 节'))
    assert.ok(normal.prompt.includes(shortPath))
    assert.ok(normal.chars <= COORDINATOR_PROMPT_MAX_CHARS)
    assert.ok(normal.bytes <= COORDINATOR_PROMPT_MAX_BYTES)

    const longPath = `/Users/dev/${'nested-dir/'.repeat(30)}coordinator-pack.md`
    const terse = buildCoordinatorPrompt({
      objective: '超长目标说明测试文本'.repeat(40),
      coordinatorPackPath: longPath,
      ticketCount: 12,
      waveCount: 4,
    })
    assert.ok(terse.prompt.includes('手册在包的第 4 节'))
    assert.ok(terse.prompt.includes(longPath))
    assert.ok(terse.chars <= COORDINATOR_PROMPT_MAX_CHARS)
    assert.ok(terse.bytes <= COORDINATOR_PROMPT_MAX_BYTES)

    const ultraLongPath = `/Users/dev/${'deep/'.repeat(85)}coordinator-pack.md`
    const fallback = buildCoordinatorPrompt({
      objective: '超长目标',
      coordinatorPackPath: ultraLongPath,
      ticketCount: 20,
      waveCount: 5,
    })
    assert.ok(fallback.prompt.includes('手册在包的第 4 节'))
    assert.ok(fallback.prompt.includes(ultraLongPath))
    assert.ok(fallback.chars <= COORDINATOR_PROMPT_MAX_CHARS)
    assert.ok(fallback.bytes <= COORDINATOR_PROMPT_MAX_BYTES)
  })
})
