/**
 * ADR-0012 §4 & Spec §7.2 Mandatory CI Budget Gate (`lean-coding-brief-budget.test.ts`):
 * - Verifies differential Role Persona injection across all 7 built-in roles + custom write/readonly roles:
 *     - `implementer` / `tester` / custom `writeTools: true`: `<= 600 B`, TDD red->green precedence, verbatim `shortcut:`
 *     - `reviewer` / `debugger`: `<= 250 B`, over-engineering & missing `shortcut:` trigger check, preserves dual-axis review
 *     - `architect`: `0 B` for `lite`/`full`, `<= 200 B` for `ultra` preserving `/codebase-design` deep-module freedom
 *     - `researcher` / `writer`: `0 B` across ALL levels (even if `writeTools: true` on `writer`)
 *     - `'off'`: `0 B` across ALL roles, byte-identical to v1.0
 * - Verifies `FLOWDECK-META v3` `leanLevel?` presence/omission and `<= 1,024 B` ceiling.
 * - Verifies `coordinator-pack.md` contains `0 B` of Lean Coding discipline prose.
 * - Verifies Path B delivery (`delivery.ts`) differential injection & off-state byte-identity.
 * - Stress-tests 1/5/10/20-ticket DAGs with `leanCoding: true` (`ultra`) + 15 KiB persona + 20 KiB bodies
 *   proving every `ADR-0010` ceiling remains strictly unbroken.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { executeDelivery, parseWorkspaceDispatchPreset, type DeliveryHost } from '../delivery.ts'
import type {
  ActiveLeanCodingLevel,
  DemandTicketInput,
  LocalOrcaWorkspace,
  OrcaAgentCatalog,
} from '../orca-types.ts'
import {
  COORDINATOR_PROMPT_MAX_BYTES,
  COORDINATOR_PROMPT_MAX_CHARS,
  FLOWDECK_META_MAX_BYTES,
  LEAN_CODING_BRIEF_MAX_BYTES_ARCHITECT_ULTRA,
  LEAN_CODING_BRIEF_MAX_BYTES_REVIEWER,
  LEAN_CODING_BRIEF_MAX_BYTES_WRITER,
  PATH_B_ROLE_BRIEF_MAX_BYTES,
  ROLE_BRIEF_MAX_PERSONA_BYTES,
  SPEC_FILE_MAX_BYTES,
  buildLeanCodingDisciplineSection,
  buildPathBRoleBrief,
  buildPlanSpecFile,
  createConfigStore,
  createDefaultFlowDeckConfigV1,
  createPromptRegistry,
  formatFlowDeckMetaComment,
  maxCoordinatorPackChars,
  normalizeFlowDeckConfigV1,
  parseSpecMeta,
  planDemandExecution,
  utf8ByteLength,
} from '../routing/index.ts'

const ACTIVE_LEVELS: readonly ActiveLeanCodingLevel[] = ['lite', 'full', 'ultra']
const PERSONA_SENTINEL = 'UNIQUE_OVERSIZED_PERSONA_BODY_SECRET_TOKEN_LEAN_42'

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
  assert.ok(utf8ByteLength(body) >= 15_000)
  return body
}

function buildOversized20KiBTicketBody(ticketKey: string): string {
  const head = `## 背景与目标\n这是工单 #${ticketKey} 的核心前置约束与上下文。`
  const middle = `冗长历史讨论记录与中间日志片段（工单 #${ticketKey}）🚀 测试多字节字符边界。`.repeat(300)
  const tail = `\n## 最终验收条款\n- 验收项 A: 工单 #${ticketKey} 必须保留尾部验收标准。`
  const full = `${head}\n\n${middle}\n\n${tail}`
  assert.ok(utf8ByteLength(full) >= 20_000)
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

describe('lean-coding-brief-budget: differential Role Persona injection matrix (ADR-0012 §3)', () => {
  const allBuiltinRoles = [
    'builtin/implementer',
    'builtin/tester',
    'builtin/reviewer',
    'builtin/debugger',
    'builtin/architect',
    'builtin/researcher',
    'builtin/writer',
  ] as const

  it('returns exact 0 B for ALL roles when level is "off"', () => {
    for (const roleKey of [...allBuiltinRoles, 'custom/engineer', '']) {
      assert.equal(buildLeanCodingDisciplineSection(roleKey, 'off', { writeTools: true }), '')
      assert.equal(buildLeanCodingDisciplineSection(roleKey, 'off', { writeTools: false }), '')
    }
  })

  it('returns exact 0 B for researcher and writer across lite, full, and ultra (even with writeTools: true)', () => {
    for (const roleKey of ['researcher', 'builtin/researcher', 'custom/researcher', 'writer', 'builtin/writer', 'docs/writer']) {
      for (const level of ACTIVE_LEVELS) {
        assert.equal(
          buildLeanCodingDisciplineSection(roleKey, level, { writeTools: true }),
          '',
          `${roleKey}@${level} must be 0 B`,
        )
      }
    }
  })

  it('returns 0 B for architect at lite/full and <= 200 B at ultra preserving /codebase-design deep-module freedom', () => {
    for (const roleKey of ['architect', 'builtin/architect', 'org/architect']) {
      assert.equal(buildLeanCodingDisciplineSection(roleKey, 'lite'), '')
      assert.equal(buildLeanCodingDisciplineSection(roleKey, 'full'), '')

      const ultra = buildLeanCodingDisciplineSection(roleKey, 'ultra')
      const bytes = utf8ByteLength(ultra)
      assert.ok(bytes > 0, `${roleKey}@ultra must be non-empty`)
      assert.ok(
        bytes <= LEAN_CODING_BRIEF_MAX_BYTES_ARCHITECT_ULTRA,
        `${roleKey}@ultra ${bytes} B > ${LEAN_CODING_BRIEF_MAX_BYTES_ARCHITECT_ULTRA} B`,
      )
      assert.match(ultra, /\/codebase-design/)
      assert.match(ultra, /deep-module/i)
      assert.match(ultra, /premature abstraction/i)
    }
  })

  it('returns <= 250 B for reviewer and debugger across all active levels without suppressing dual-axis review', () => {
    for (const roleKey of ['reviewer', 'builtin/reviewer', 'debugger', 'builtin/debugger']) {
      for (const level of ACTIVE_LEVELS) {
        const text = buildLeanCodingDisciplineSection(roleKey, level)
        const bytes = utf8ByteLength(text)
        assert.ok(bytes > 0, `${roleKey}@${level} must be non-empty`)
        assert.ok(
          bytes <= LEAN_CODING_BRIEF_MAX_BYTES_REVIEWER,
          `${roleKey}@${level} ${bytes} B > ${LEAN_CODING_BRIEF_MAX_BYTES_REVIEWER} B`,
        )
        assert.match(text, /shortcut:/)
        assert.match(text, /Standards\+Spec/i)
        if (level === 'ultra') {
          assert.match(text, /scope\/deps/i)
        }
      }
    }
  })

  it('returns <= 600 B for implementer, tester, and custom writeTools:true roles with TDD precedence & verbatim shortcut:', () => {
    for (const roleKey of ['implementer', 'builtin/implementer', 'tester', 'builtin/tester', 'custom/backend-dev']) {
      for (const level of ACTIVE_LEVELS) {
        const text = buildLeanCodingDisciplineSection(roleKey, level, { writeTools: true })
        const bytes = utf8ByteLength(text)
        assert.ok(bytes > 0, `${roleKey}@${level} must be non-empty`)
        assert.ok(
          bytes <= LEAN_CODING_BRIEF_MAX_BYTES_WRITER,
          `${roleKey}@${level} ${bytes} B > ${LEAN_CODING_BRIEF_MAX_BYTES_WRITER} B`,
        )
        assert.match(text, /minimal necessary code/i)
        assert.match(text, /validations.*error handling.*tests/i)
        // Explicit TDD red->green precedence clause
        assert.match(
          text,
          /when TDD is required, red→green test-first takes precedence; apply minimal-code discipline to the green implementation/i,
        )
        // Exact verbatim shortcut annotation format
        assert.ok(
          text.includes('shortcut: <compromise> — revisit when <trigger>'),
          `${roleKey}@${level} must include verbatim shortcut format`,
        )
        if (level === 'full' || level === 'ultra') {
          assert.match(text, /skipped scope/i)
          assert.match(text, /risks/i)
        }
        if (level === 'ultra') {
          assert.match(text, /Challenge requirement/i)
        }
      }
    }

    // Custom read-only role gets 0 B
    assert.equal(buildLeanCodingDisciplineSection('custom/observer', 'full', { writeTools: false }), '')
  })
})

describe('lean-coding-brief-budget: FLOWDECK-META v3 leanLevel & v1.0 off-state byte-identity', () => {
  it('writes leanLevel ONLY when active (<= 1,024 B) and omits it when off/undefined', () => {
    const offMeta = formatFlowDeckMetaComment({
      planId: 'plan_001',
      ticketKey: '132',
      roleKey: 'builtin/implementer',
      track: 'execution',
      isolation: 'new-child',
      writeTools: true,
      selectedAgent: 'claude',
      leanLevel: 'off',
    })
    const omittedMeta = formatFlowDeckMetaComment({
      planId: 'plan_001',
      ticketKey: '132',
      roleKey: 'builtin/implementer',
      track: 'execution',
      isolation: 'new-child',
      writeTools: true,
      selectedAgent: 'claude',
    })
    assert.equal(offMeta.line, omittedMeta.line, 'off must be byte-identical to omitted leanLevel')
    assert.equal('leanLevel' in offMeta.payload, false)
    assert.equal(parseSpecMeta(`# [#132] T\n${offMeta.line}\n`)?.leanLevel, undefined)

    for (const level of ACTIVE_LEVELS) {
      const activeMeta = formatFlowDeckMetaComment({
        planId: 'plan_'.repeat(25),
        ticketKey: '132',
        roleKey: 'custom-pack/'.repeat(15),
        track: 'execution',
        isolation: 'new-child',
        writeTools: true,
        selectedAgent: 'claude',
        selectedModel: 'super-long-model-name-'.repeat(20),
        leanLevel: level,
      })
      assert.ok(utf8ByteLength(activeMeta.line) <= FLOWDECK_META_MAX_BYTES)
      assert.equal(activeMeta.payload.leanLevel, level)
      const parsed = parseSpecMeta(`# [#132] T\n${activeMeta.line}\n`)
      assert.equal(parsed?.format, 'flowdeck')
      assert.equal(parsed?.v, 3)
      assert.equal(parsed?.leanLevel, level)
    }
  })

  it('keeps buildPlanSpecFile & buildPathBRoleBrief byte-identical when leanCodingLevel is "off" vs omitted', () => {
    const specBase = buildPlanSpecFile({
      planId: 'p1',
      ticketKey: '200',
      title: 'Implement feature',
      body: 'Details here',
      smartRoutingEffective: true,
      roleKey: 'builtin/implementer',
      roleName: 'Implementer',
      writeTools: true,
    })
    const specOff = buildPlanSpecFile({
      planId: 'p1',
      ticketKey: '200',
      title: 'Implement feature',
      body: 'Details here',
      smartRoutingEffective: true,
      leanCodingLevel: 'off',
      roleKey: 'builtin/implementer',
      roleName: 'Implementer',
      writeTools: true,
    })
    assert.equal(specOff.markdown, specBase.markdown)
    assert.equal(specOff.leanDisciplineBytes, 0)

    const briefBase = buildPathBRoleBrief({
      ticketKey: '200',
      title: 'Implement feature',
      body: 'Details here',
      smartRoutingEffective: true,
      roleKey: 'builtin/implementer',
      roleName: 'Implementer',
      writeTools: true,
    })
    const briefOff = buildPathBRoleBrief({
      ticketKey: '200',
      title: 'Implement feature',
      body: 'Details here',
      smartRoutingEffective: true,
      leanCodingLevel: 'off',
      roleKey: 'builtin/implementer',
      roleName: 'Implementer',
      writeTools: true,
    })
    assert.equal(briefOff.markdown, briefBase.markdown)
    assert.equal(briefOff.leanDisciplineBytes, 0)
  })

  it('enforces Path B <= 8,192 B with 15 KiB persona + 20 KiB body + ultra writer discipline (guardrails & lean intact)', () => {
    const brief = buildPathBRoleBrief({
      ticketKey: '902',
      title: 'Stress Path B with Lean Coding ultra',
      body: buildOversized20KiBTicketBody('902'),
      smartRoutingEffective: true,
      leanCodingLevel: 'ultra',
      roleKey: 'builtin/implementer',
      roleName: 'Implementer',
      personaMarkdown: buildOversized15KiBPersona(),
      personaPath: '/packs/mega/implementer.md',
      writeTools: true,
    })
    assert.ok(brief.bytes <= PATH_B_ROLE_BRIEF_MAX_BYTES, `${brief.bytes} > ${PATH_B_ROLE_BRIEF_MAX_BYTES}`)
    assert.ok(brief.leanDisciplineBytes > 0 && brief.leanDisciplineBytes <= LEAN_CODING_BRIEF_MAX_BYTES_WRITER)
    assert.ok(brief.markdown.includes('## Lean Coding (ultra)'))
    assert.ok(brief.markdown.includes('red→green test-first takes precedence'))
    assert.ok(brief.markdown.includes('flowdeck_context'))
    assert.ok(!brief.markdown.includes('\uFFFD'))
  })
})

describe('lean-coding-brief-budget: Path B delivery.ts differential injection & off-state byte-identity', () => {
  it('parses leanCoding & leanCodingLevel from workspace preset and injects differentially in executeDelivery', async () => {
    const preset = parseWorkspaceDispatchPreset(
      JSON.stringify({
        workspacePath: '/tmp/repo',
        leanCoding: true,
        leanCodingLevel: 'ultra',
        updatedAt: 100,
      }),
    )
    assert.equal(preset?.leanCoding, true)
    assert.equal(preset?.leanCodingLevel, 'ultra')

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-deliv-lean-'))
    const wsDir = path.join(tmpDir, 'repo')
    await fs.mkdir(wsDir, { recursive: true })
    try {
      const ws: LocalOrcaWorkspace = {
        id: 'ws-1',
        name: 'repo',
        path: wsDir,
        branch: 'main',
        kind: 'worktree',
        projectId: 'p1',
        hostId: 'local',
      }
      const capturedPrompts: string[] = []
      const mockHost: DeliveryHost = {
        grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:launch'],
        host: {
          has: () => true,
          call: async (method: string, params?: Record<string, unknown>) => {
            if (method === 'agent.launch') {
              capturedPrompts.push(String(params?.prompt ?? ''))
              return { terminalId: `term-${capturedPrompts.length}` }
            }
            if (method === 'terminal.focus') return { focused: true }
            return { ok: true }
          },
        } as unknown as DeliveryHost['host'],
      }

      const rawPrompt = 'Implement ticket #132 changes'

      // 1. Off-state: 100% byte-identical prompt
      const cfgOff = createDefaultFlowDeckConfigV1()
      const resOff = await executeDelivery(
        mockHost,
        { cwd: wsDir, text: rawPrompt, roleKey: 'builtin/implementer', surface: 'terminal' },
        {
          workspaces: [ws],
          config: cfgOff,
          defaultAgent: 'claude',
          defaultMode: 'launch',
          defaultAutoEnter: true,
          enableCliLaunch: false,
          verifyT1: false,
        },
      )
      assert.equal(resOff.ok, true)
      assert.equal(capturedPrompts[0], rawPrompt)

      // 2. Enabled via workspace preset + implementer -> injects ultra writer discipline
      const resImpl = await executeDelivery(
        mockHost,
        { cwd: wsDir, text: rawPrompt, roleKey: 'builtin/implementer', surface: 'terminal' },
        {
          workspaces: [ws],
          config: cfgOff,
          workspaceOverride: { workspacePath: wsDir, leanCoding: true, leanCodingLevel: 'ultra', updatedAt: 1 },
          defaultAgent: 'claude',
          defaultMode: 'launch',
          defaultAutoEnter: true,
          enableCliLaunch: false,
          verifyT1: false,
        },
      )
      assert.equal(resImpl.ok, true)
      assert.ok(capturedPrompts[1].startsWith(rawPrompt))
      assert.ok(capturedPrompts[1].includes('## Lean Coding (ultra)'))
      assert.ok(capturedPrompts[1].includes('red→green test-first takes precedence'))

      // 3. Enabled + researcher -> 0 B injected (prompt unchanged)
      const resRes = await executeDelivery(
        mockHost,
        { cwd: wsDir, text: rawPrompt, roleKey: 'builtin/researcher', surface: 'terminal' },
        {
          workspaces: [ws],
          config: cfgOff,
          workspaceOverride: { workspacePath: wsDir, leanCoding: true, leanCodingLevel: 'ultra', updatedAt: 1 },
          defaultAgent: 'claude',
          defaultMode: 'launch',
          defaultAutoEnter: true,
          enableCliLaunch: false,
          verifyT1: false,
        },
      )
      assert.equal(resRes.ok, true)
      assert.equal(capturedPrompts[2], rawPrompt)

      // 4. One-off level override to 'lite' beats workspace preset 'ultra'
      const resOneOff = await executeDelivery(
        mockHost,
        { cwd: wsDir, text: rawPrompt, roleKey: 'builtin/implementer', leanCodingLevel: 'lite', surface: 'terminal' },
        {
          workspaces: [ws],
          config: cfgOff,
          workspaceOverride: { workspacePath: wsDir, leanCoding: true, leanCodingLevel: 'ultra', updatedAt: 1 },
          defaultAgent: 'claude',
          defaultMode: 'launch',
          defaultAutoEnter: true,
          enableCliLaunch: false,
          verifyT1: false,
        },
      )
      assert.equal(resOneOff.ok, true)
      assert.ok(capturedPrompts[3].includes('## Lean Coding (lite)'))
      assert.ok(!capturedPrompts[3].includes('## Lean Coding (ultra)'))
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('lean-coding-brief-budget: 1/5/10/20-ticket stress tests & 0 B coordinator-pack.md isolation', () => {
  for (const ticketCount of [1, 5, 10, 20] as const) {
    it(`preserves ALL ADR-0010 ceilings and 0 B Lean Coding prose in coordinator-pack.md for N=${ticketCount} tickets (ultra)`, async () => {
      const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), `fd-lean-stress-${ticketCount}-`))
      const tmpPack = await fs.mkdtemp(path.join(os.tmpdir(), `fd-lean-pack-${ticketCount}-`))
      try {
        await fs.writeFile(
          path.join(tmpPack, 'mega-coder.md'),
          `---\nname: Mega Coder\ndescription: Handles stress mega coding tasks\ntrack: execution\nwriteTools: true\n---\n${buildOversized15KiBPersona()}\n`,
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
          modules: { smartRouting: true, leanCoding: true },
          leanCoding: { defaultLevel: 'ultra', bandBridge: false },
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
                ],
              },
            },
          },
        })

        const tickets: DemandTicketInput[] = []
        for (let i = 1; i <= ticketCount; i += 1) {
          const key = String(2000 + i)
          const deps = i > 4 ? [String(2000 + i - 4)] : []
          tickets.push({
            ticketKey: key,
            title: `Stress mega coding task ${i}`,
            body: buildOversized20KiBTicketBody(key),
            deps,
            files: [`src/mod-${i}/index.ts`],
          })
        }

        const res = await planDemandExecution(
          {
            cwd: tmpData,
            objective: 'Lean Coding ultra stress test objective '.repeat(5),
            tickets,
            forceOrchestration: true,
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
        assert.equal(res.effectiveLeanLevel, 'ultra')

        // 1. Coordinator prompt strictly within ADR-0010 bounds & points to Section 4 handbook
        const prompt = res.coordinatorPrompt!
        assert.ok(prompt.length <= COORDINATOR_PROMPT_MAX_CHARS)
        assert.ok(utf8ByteLength(prompt) <= COORDINATOR_PROMPT_MAX_BYTES)
        assert.ok(prompt.includes(res.coordinatorPackPath!))
        assert.ok(prompt.includes('手册在包的第 4 节'))

        // 2. coordinator-pack.md within ceiling, fixed 4-section order, AND 0 B of Lean Coding discipline prose
        const packMd = await fs.readFile(res.coordinatorPackPath!, 'utf8')
        assert.ok(packMd.length <= maxCoordinatorPackChars(ticketCount))
        const idx1 = packMd.indexOf('## 1. 计划自检结果')
        const idx2 = packMd.indexOf('## 2. 集成分支与启动命令')
        const idx3 = packMd.indexOf('## 3. 容灾 5 步铁律')
        const idx4 = packMd.indexOf('## 4. 协调者手册')
        assert.ok(idx1 >= 0 && idx2 > idx1 && idx3 > idx2 && idx4 > idx3)
        assert.ok(!packMd.includes(PERSONA_SENTINEL))
        assert.doesNotMatch(packMd, /## Lean Coding/i)
        assert.doesNotMatch(packMd, /revisit when <trigger>/i)
        assert.doesNotMatch(packMd, /red→green test-first/i)

        // 3. Every materialized spec obeys <= 12,288 B, FLOWDECK-META <= 1,024 B with leanLevel='ultra', and persona <= 3,072 B
        for (const task of res.tasks ?? []) {
          const specText = await fs.readFile(task.specPath!, 'utf8')
          assert.ok(
            utf8ByteLength(specText) <= SPEC_FILE_MAX_BYTES,
            `N=${ticketCount} #${task.ticketKey} spec ${utf8ByteLength(specText)} > ${SPEC_FILE_MAX_BYTES}`,
          )
          const metaLine = specText.split('\n')[1] ?? ''
          assert.ok(utf8ByteLength(metaLine) <= FLOWDECK_META_MAX_BYTES)
          const meta = parseSpecMeta(specText)
          assert.equal(meta?.v, 3)
          assert.equal(meta?.leanLevel, 'ultra')

          // Persona section stays within ROLE_BRIEF_MAX_PERSONA_BYTES
          const personaMatch = /## 角色指令[\s\S]*?(?=\n\n## (?:只读工作区清单|Lean Coding|工单与编排汇报护栏))/.exec(specText)
          if (personaMatch) {
            assert.ok(
              utf8ByteLength(personaMatch[0]) <= ROLE_BRIEF_MAX_PERSONA_BYTES,
              `persona section exceeded ${ROLE_BRIEF_MAX_PERSONA_BYTES} B`,
            )
          }

          // Writer spec includes Lean Coding section and preserves guardrails
          assert.ok(specText.includes('## Lean Coding (ultra)'))
          assert.ok(specText.includes('shortcut: <compromise> — revisit when <trigger>'))
          assert.ok(specText.includes('flowdeck_context'))
          assert.ok(specText.includes('worker_done'))
          assert.ok(!specText.includes('\uFFFD'))
        }
      } finally {
        await fs.rm(tmpData, { recursive: true, force: true })
        await fs.rm(tmpPack, { recursive: true, force: true })
      }
    })
  }
})
