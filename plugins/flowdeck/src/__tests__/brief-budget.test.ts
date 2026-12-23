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
  COORDINATOR_PROMPT_MAX_BYTES,
  COORDINATOR_PROMPT_MAX_CHARS,
  FLOWDECK_META_MAX_BYTES,
  PATH_B_ROLE_BRIEF_MAX_BYTES,
  READONLY_GUARDRAIL_LINE,
  READONLY_MANIFEST_MAX_BYTES,
  READONLY_MANIFEST_MAX_FILES,
  ROLE_BRIEF_MAX_PERSONA_BYTES,
  SPEC_FILE_MAX_BYTES,
  buildPathBRoleBrief,
  buildPlanSpecFile,
  collectWorkspaceManifest,
  createConfigStore,
  createPromptRegistry,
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

        // 2. Compact `coordinator-pack.md` ceiling: <= min(16_000, 1_500 + 850 * N)
        const packMd = await fs.readFile(res.coordinatorPackPath!, 'utf8')
        const ceiling = maxCoordinatorPackChars(ticketCount)
        assert.ok(
          packMd.length <= ceiling,
          `N=${ticketCount} coordinator-pack.md chars ${packMd.length} > ceiling ${ceiling}`,
        )
        if (ticketCount === 5) {
          assert.ok(packMd.length <= 5_750, `5-ticket coordinator-pack.md ${packMd.length} > 5750`)
        }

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
