import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { DepartmentIndex, DemandTicketInput } from '../orca-types.ts'
import {
  createConfigStore,
  createPromptRegistry,
  matchTicketAssignment,
  setDepartmentScopeInIndex,
} from '../routing/index.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..', '..')

const ZH_DESIGN_TERMS = [
  '视觉设计',
  '视觉令牌',
  '视觉贴合',
  '视觉升级',
  '界面设计',
  '交互设计',
  '交互原型',
  'UI设计',
  'UX设计',
  '设计系统',
  '设计稿',
  '配色',
  '排版',
  '品牌视觉',
  'Surface Tier',
  'UI',
  'UX',
]

const EN_DESIGN_TERMS = ['visual design system', 'typography', 'color tokens']

function makeIndex(withEn: boolean): DepartmentIndex {
  return {
    schemaVersion: 1,
    departments: [
      {
        id: 'design',
        roleKey: 'dept/design',
        name: '设计部',
        scopeTerms: ZH_DESIGN_TERMS,
        ...(withEn ? { scopeTermsEn: EN_DESIGN_TERMS } : {}),
        members: [],
      },
    ],
    other: [],
  }
}

const SPEC_27_TICKETS: readonly DemandTicketInput[] = [
  { ticketKey: '145', title: '[U1] 宿主视觉令牌、五层 Surface Tier、卡片网格与 4 条新构建门禁' },
  { ticketKey: '146', title: '[U2] Worker 运行态作用域推送、共享紧急度计数与 Preset 持久化 RPC 底座' },
  { ticketKey: '147', title: '[U3] Workbench 导航返回栈、卡片式工单/子票墙、零假状态派发与 Preset UI 闭环' },
  { ticketKey: '148', title: '[U4] WorkRoute 实时同步守卫、跨视图行内 Takeover 与诚实卡片操作闭环' },
  { ticketKey: '149', title: '[U5] 78 格同屏验收矩阵、宽屏卡片网格校验、零假状态 E2E 与真机 Experience Pass' },
]

describe('W2-2 English department scope terms (#175)', () => {
  it('assigns an English ticket to the department via scopeTermsEn (goal body hit)', () => {
    const res = matchTicketAssignment({
      ticket: {
        title: '[EN] Restyle the settings page',
        body: '## Goal\nRedo the visual design system of settings',
        labels: ['ready-for-agent'],
      },
      track: 'execution',
      departmentIndex: makeIndex(true),
    })
    assert.equal(res.kind, 'department')
    assert.equal(res.departmentId, 'design')
    assert.ok(res.matchedTerms.includes('visual design system'))
  })

  it('keeps generic engineering tickets on the default role even with scopeTermsEn present', () => {
    const res = matchTicketAssignment({
      ticket: { title: 'Refactor the build pipeline' },
      track: 'execution',
      departmentIndex: makeIndex(true),
    })
    assert.equal(res.kind, 'default')
    assert.equal(res.departmentId, null)
  })

  it('rejects generic engineering words only at generation time (skill docs), not in set_department_scope', async () => {
    // Decision (documented): build/test/fix-style generics are banned by the role-classification
    // skill docs at term-generation time; set_department_scope deliberately applies NO word
    // blacklist because a manually set term is an explicit user decision. Both language files
    // must state that ban.
    const en = await fs.readFile(
      path.join(PLUGIN_ROOT, 'skills', 'role-classification', 'SKILL.md'),
      'utf8',
    )
    const zh = await fs.readFile(
      path.join(PLUGIN_ROOT, 'skills-zh', 'role-classification', 'SKILL.md'),
      'utf8',
    )
    for (const doc of [en, zh]) {
      assert.match(doc, /`build`、`test`、`fix`|`build`, `test`, `fix`/)
      assert.match(doc, /scopeTermsEn/)
    }
  })

  it('regresses nothing without scopeTermsEn: Spec 2.7 assignments on #145–#149 are unchanged', () => {
    const expected: Record<string, 'department' | 'default'> = {
      '145': 'department',
      '146': 'default',
      '147': 'department',
      '148': 'default',
      '149': 'default',
    }
    for (const ticket of SPEC_27_TICKETS) {
      const res = matchTicketAssignment({
        ticket,
        track: 'execution',
        departmentIndex: makeIndex(false),
      })
      assert.equal(
        res.kind,
        expected[ticket.ticketKey],
        `ticket #${ticket.ticketKey} expected ${expected[ticket.ticketKey]}`,
      )
    }
  })

  it('set_department_scope validates input, writes departments.json, and never touches role files', async () => {
    const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-w22-scope-'))
    try {
      const configStore = createConfigStore({ dataDir: tmpData })
      const registry = createPromptRegistry({ dataDir: tmpData, configStore })
      const seed: DepartmentIndex = {
        schemaVersion: 1,
        departments: [
          { id: 'design', roleKey: 'dept/design', name: '设计部', scopeTerms: ['视觉设计'], members: [] },
        ],
        other: [],
      }
      await registry.writeDepartmentIndex(seed)
      const indexPath = path.join(tmpData, 'prompts', 'departments.json')

      const ok = await registry.setDepartmentScope({
        departmentId: 'design',
        scopeTerms: ['视觉设计', '配色', '配色'],
        scopeTermsEn: ['visual design system', 'color tokens'],
      })
      assert.equal(ok.ok, true)
      const saved = JSON.parse(await fs.readFile(indexPath, 'utf8')) as DepartmentIndex
      assert.deepEqual(saved.departments[0].scopeTerms, ['视觉设计', '配色'])
      assert.deepEqual(saved.departments[0].scopeTermsEn, ['visual design system', 'color tokens'])

      // Illegal input: overlong term -> rejected, file unchanged on disk
      const before = await fs.readFile(indexPath, 'utf8')
      const bad = await registry.setDepartmentScope({
        departmentId: 'design',
        scopeTerms: ['ok'],
        scopeTermsEn: ['x'.repeat(41)],
      })
      assert.equal(bad.ok, false)
      assert.match(bad.error ?? '', /40/)
      assert.equal(await fs.readFile(indexPath, 'utf8'), before)

      // Illegal input: empty item -> rejected
      const badEmpty = await registry.setDepartmentScope({
        departmentId: 'design',
        scopeTerms: [''],
        scopeTermsEn: [],
      })
      assert.equal(badEmpty.ok, false)
      assert.match(badEmpty.error ?? '', /空字符串/)

      // Unknown department -> rejected
      const badDept = await registry.setDepartmentScope({
        departmentId: 'nope',
        scopeTerms: [],
        scopeTermsEn: [],
      })
      assert.equal(badDept.ok, false)
      assert.match(badDept.error ?? '', /未找到部门/)

      // Clearing the English group drops the key (back to zh-only behavior)
      const cleared = await registry.setDepartmentScope({
        departmentId: 'design',
        scopeTerms: ['视觉设计'],
        scopeTermsEn: [],
      })
      assert.equal(cleared.ok, true)
      const afterClear = JSON.parse(await fs.readFile(indexPath, 'utf8')) as DepartmentIndex
      assert.equal(afterClear.departments[0].scopeTermsEn, undefined)
      assert.equal('scopeTermsEn' in afterClear.departments[0], false)
    } finally {
      await fs.rm(tmpData, { recursive: true, force: true })
    }
  })

  it('setDepartmentScopeInIndex rejects non-array input and dedupes case-insensitively', () => {
    const index = makeIndex(false)
    const badType = setDepartmentScopeInIndex(index, 'design', 'not-an-array' as unknown as string[], [])
    assert.equal(badType.ok, false)

    const res = setDepartmentScopeInIndex(index, 'design', ['视觉设计'], [
      'Visual Design System',
      'visual design system',
      'TYPOGRAPHY',
    ])
    assert.equal(res.ok, true)
    const dept = res.ok ? res.index.departments.find((d) => d.id === 'design') : null
    assert.ok(dept)
    assert.deepEqual(dept?.scopeTermsEn, ['Visual Design System', 'TYPOGRAPHY'])
  })

  it('keeps both language skill files step-count-equal', async () => {
    const countSteps = (md: string, heading: string) => {
      const section = md.split(heading)[1]?.split(/\n## /)[0] ?? ''
      return (section.match(/^\d+\. /gm) ?? []).length
    }
    const en = await fs.readFile(
      path.join(PLUGIN_ROOT, 'skills', 'role-classification', 'SKILL.md'),
      'utf8',
    )
    const zh = await fs.readFile(
      path.join(PLUGIN_ROOT, 'skills-zh', 'role-classification', 'SKILL.md'),
      'utf8',
    )
    const enSteps = countSteps(en, '## Steps')
    const zhSteps = countSteps(zh, '## 执行步骤')
    assert.equal(enSteps, 6)
    assert.equal(zhSteps, 6)
    assert.equal(enSteps, zhSteps)
  })
})
