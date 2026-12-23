/**
 * Readonly Workspace Map tests (Spec §3, Ticket #165 / T4):
 * - Replays Issue #145 against the real repository and verifies depth-2 directory map,
 *   recursive non-metadata file counts, common prefix once, `src/` coverage per scope root,
 *   mentioned existing file verification, `<= 2,048 B` budget, and no `maxBytes` truncation.
 * - Preserves `exact-files` fast path when all explicit hints are existing files.
 * - Verifies weakest-scope omission rule, fallback all-packages summary, symlink/gitignore
 *   safety, cache key isolation by ticket text, and updated readonly guardrail / renderer.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  READONLY_GUARDRAIL_LINE,
  READONLY_MANIFEST_MAX_BYTES,
  READONLY_MANIFEST_MAX_FILES,
  buildPathBRoleBrief,
  buildPlanSpecFile,
  collectWorkspaceManifest,
  createWorkspaceManifestCache,
  utf8ByteLength,
} from '../routing/index.ts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

const ISSUE_145_TITLE = '[U1] 宿主视觉令牌、五层 Surface Tier、卡片网格与 4 条新构建门禁'
const ISSUE_145_BODY = `## Parent

Part of #144（规格：\`docs/specs/flowdeck-ux-flow-and-ui-fit.md\` 第 1、4、5、7.1 节；映射表与根因见 #140）。

## What to build

完成 FlowDeck 面板的宿主视觉贴合底座与构建门禁升级，彻底消除 12 项硬质感根因，为后续视图切片提供统一的令牌、表面层级与响应式卡片网格能力：

1. 宿主令牌单真源（FD-SC7）：将验证台架与验收脚本使用的 Orca 1.4.318 实测 22 个 \`--orca-*\` 变量抽离为唯一夹具，杜绝 Harness–Host Token Drift；面板必消费宿主变量扩至 10 个（补齐 4 个前景变量），补定义 \`--fd-success\` / \`--fd-info\`。
2. 五层 Surface Tier 与响应式卡片网格：落地「面板底 / 一级卡片 / 凹槽 / 内嵌分组 / 浮层」五层表面规则（相邻两级绝不叠加双层边框）；提供响应式卡片网格样式（窄侧栏 280–380px 单列独立卡片、宽面板 >= 480px 自动 2–3 列卡片墙、同行卡片底栏对齐）。
3. 语义配色、控件与动效：落地五组 WCAG AA 语义配色（在最差底面上文字均 >= 4.5:1）、12/14/16px 字阶、24/28/32/36px 四档控件高度、全站 3px :focus-visible 焦点环、150ms 统一动效与 prefers-reduced-motion 降级；落地自绘静态 <select>（FD-SC1，保留原生弹出）、中性徽章 + 6px 圆点（FD-SC4）、无缝凹槽 3-Tab（FD-SC5）与 8 条例外清单约束。
4. 4 条新 CI 构建门禁：在构建校验脚本中落地「未定义 --fd-* 令牌扫描」「10 个宿主必消费变量校验」「五组语义文字 WCAG 2.1 对比度自动计算（>= 4.5:1）」「台架令牌单真源引用校验」。`

const METADATA_BASENAMES = new Set([
  'package.json',
  'package-lock.json',
  'orca-plugin.json',
  'skills-source.json',
  'tsconfig.json',
  '.gitignore',
  '.npmrc',
])

describe('readonly-workspace-map: Spec §3 / T4 (#165)', () => {
  it('keeps READONLY_MANIFEST budget constants unchanged (80 files / 2,048 B)', () => {
    assert.equal(READONLY_MANIFEST_MAX_FILES, 80)
    assert.equal(READONLY_MANIFEST_MAX_BYTES, 2_048)
  })

  it('generates a bounded depth-2 workspace map for #145 with recursive counts, src/ paths per scope root, <= 2,048 B, and no maxBytes truncation', async () => {
    const res = await collectWorkspaceManifest(REPO_ROOT, {
      title: ISSUE_145_TITLE,
      body: ISSUE_145_BODY,
      labels: ['ready-for-agent'],
      files: [],
      manifestMode: 'auto',
    })

    assert.equal(res.injected, true)
    assert.equal(res.skippedScan, false)
    assert.equal(res.source, 'workspace-map')
    assert.equal(res.sourceKind, 'map')
    assert.equal(res.truncated, false)
    assert.notEqual(res.truncatedReason, 'maxBytes')
    assert.equal(res.truncatedReason, null)
    assert.ok(
      res.totalBytes <= READONLY_MANIFEST_MAX_BYTES,
      `expected totalBytes <= ${READONLY_MANIFEST_MAX_BYTES}, got ${res.totalBytes}`,
    )

    // Selects both flowdeck scope roots
    assert.ok(res.scopeRoots.includes('packages/flowdeck'), `expected packages/flowdeck in ${JSON.stringify(res.scopeRoots)}`)
    assert.ok(res.scopeRoots.includes('plugins/flowdeck'), `expected plugins/flowdeck in ${JSON.stringify(res.scopeRoots)}`)
    assert.equal(res.omittedScopes.length, 0)

    // Has depth-2 directory map lines with recursive file counts & common prefix written once
    assert.ok(res.mapLines.length > 0, 'expected non-empty directory mapLines')
    const pkgSrcLine = res.mapLines.find((l) => l.startsWith('packages/flowdeck/src/'))
    const pluginSrcLine = res.mapLines.find((l) => l.startsWith('plugins/flowdeck/src/'))
    assert.ok(pkgSrcLine, `expected packages/flowdeck/src/ map line in ${JSON.stringify(res.mapLines)}`)
    assert.ok(pluginSrcLine, `expected plugins/flowdeck/src/ map line in ${JSON.stringify(res.mapLines)}`)
    assert.match(pkgSrcLine!, /panel\/\d+/, 'packages/flowdeck/src/ line should show panel/<count>')
    assert.match(pkgSrcLine!, /engine\/\d+/, 'packages/flowdeck/src/ line should show engine/<count>')
    assert.match(pluginSrcLine!, /routing\/\d+/, 'plugins/flowdeck/src/ line should show routing/<count>')
    // Common prefix appears only once on the depth-2 line
    assert.equal(pkgSrcLine!.split('packages/flowdeck/src/').length - 1, 1)

    // Every scope root has at least one `src/` path in both mapLines and files
    for (const root of res.scopeRoots) {
      assert.ok(
        res.mapLines.some((l) => l.startsWith(`${root}/src/`)),
        `expected mapLines to include ${root}/src/`,
      )
      assert.ok(
        res.files.some((f) => f.startsWith(`${root}/src/`)),
        `expected files to include at least one ${root}/src/ entry path`,
      )
    }

    // Verified ticket-mentioned file is included
    assert.ok(
      res.files.includes('docs/specs/flowdeck-ux-flow-and-ui-fit.md'),
      `expected mentioned spec file in ${JSON.stringify(res.files)}`,
    )

    // Metadata files are not listed
    for (const f of res.files) {
      assert.ok(!METADATA_BASENAMES.has(path.posix.basename(f)), `unexpected metadata file ${f}`)
    }
    for (const line of res.mapLines) {
      assert.ok(!line.includes('package-lock.json'), `unexpected metadata in mapLine: ${line}`)
      assert.ok(!line.includes('package.json'), `unexpected metadata in mapLine: ${line}`)
    }
  })

  it('preserves exact-files fast path when all hints are existing workspace files', async () => {
    const hints = [
      'plugins/flowdeck/src/routing/budgets.ts',
      'plugins/flowdeck/src/routing/workspace-manifest.ts',
    ]
    const res = await collectWorkspaceManifest(REPO_ROOT, {
      title: ISSUE_145_TITLE,
      body: ISSUE_145_BODY,
      files: hints,
      manifestMode: 'auto',
    })

    assert.equal(res.source, 'exact-files')
    assert.equal(res.sourceKind, 'exact-files')
    assert.equal(res.skippedScan, true)
    assert.equal(res.injected, false)
    assert.equal(res.truncated, false)
    assert.equal(res.truncatedReason, null)
    assert.deepEqual(res.mapLines, [])
    assert.deepEqual(res.files, hints)
  })

  it('drops the weakest scope root(s) when over budget and emits a single omission-rule line within maxBytes', async () => {
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-map-omit-'))
    try {
      const makePkg = async (rel: string, name: string, desc: string, subdirs: string[]) => {
        const dir = path.join(tmpWs, rel)
        await fs.mkdir(path.join(dir, 'src'), { recursive: true })
        await fs.writeFile(
          path.join(dir, 'package.json'),
          JSON.stringify({ name, description: desc, main: 'src/index.ts' }),
          'utf8',
        )
        await fs.writeFile(path.join(dir, 'src', 'index.ts'), 'export const x = 1\n', 'utf8')
        for (const sub of subdirs) {
          await fs.mkdir(path.join(dir, 'src', sub), { recursive: true })
          await fs.writeFile(path.join(dir, 'src', sub, 'mod.ts'), 'export const m = 1\n', 'utf8')
        }
      }

      const manySubdirs = Array.from({ length: 10 }, (_, i) => `feature-module-${i + 1}`)
      await makePkg('packages/alpha', 'alpha-engine', 'Primary alpha billing core', manySubdirs)
      await makePkg('packages/beta', 'beta-ui', 'Secondary beta dashboard', manySubdirs)
      await makePkg('packages/gamma', 'gamma-utils', 'Weakest gamma helper misc', manySubdirs)

      // alpha matched by Priority 1 files hint (directory); beta & gamma matched lexically,
      // with beta also matched in title (2x) and gamma only in body (1x).
      const res = await collectWorkspaceManifest(tmpWs, {
        title: 'Refactor alpha and beta rendering pipeline',
        body: 'Also check gamma compatibility notes.',
        files: ['packages/alpha/src'],
        maxBytes: 420,
      })

      assert.equal(res.source, 'workspace-map')
      assert.equal(res.truncated, true)
      assert.equal(res.truncatedReason, 'omittedScopes')
      assert.ok(res.totalBytes <= 420, `expected totalBytes <= 420, got ${res.totalBytes}`)
      // Strongest root (alpha) kept; weakest root (gamma) dropped
      assert.ok(res.scopeRoots.includes('packages/alpha'))
      assert.ok(res.omittedScopes.includes('packages/gamma'))
      assert.ok(res.omissionNotice !== null)
      assert.ok(res.omissionNotice!.startsWith('按与工单的匹配度选取，已省略 '))
      assert.ok(res.omissionNotice!.includes('packages/gamma'))
      assert.ok(!res.omissionNotice!.includes('\n'), 'omission notice must be a single line')
    } finally {
      await fs.rm(tmpWs, { recursive: true, force: true })
    }
  })

  it('falls back to one summary line per package root when no scope matches the ticket', async () => {
    const res = await collectWorkspaceManifest(REPO_ROOT, {
      title: '无关标题零词面重合',
      body: '正文没有提及任何包名或路径。',
      files: [],
      manifestMode: 'auto',
    })

    assert.equal(res.source, 'workspace-map')
    assert.equal(res.injected, true)
    assert.equal(res.truncated, false)
    assert.equal(res.truncatedReason, null)
    assert.ok(res.totalBytes <= READONLY_MANIFEST_MAX_BYTES)
    // One summary line per discovered package root
    assert.equal(res.mapLines.length, res.scopeRoots.length)
    assert.ok(res.scopeRoots.length >= 5)
    for (const root of res.scopeRoots) {
      assert.ok(
        res.mapLines.some((l) => l.startsWith(`${root}/(`)),
        `expected single summary line with recursive count for ${root}`,
      )
    }
  })

  it('ignores non-existent, symlink-escaping, and gitignored paths mentioned in ticket text and isolates cache by ticket context', async () => {
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-map-safe-'))
    const outsideFile = path.join(os.tmpdir(), `fd-map-outside-${Date.now()}.ts`)
    try {
      await fs.writeFile(outsideFile, 'export const secret = 1\n', 'utf8')
      await fs.writeFile(path.join(tmpWs, '.gitignore'), 'ignored-secret.ts\n', 'utf8')
      await fs.writeFile(path.join(tmpWs, 'ignored-secret.ts'), 'export const s = 1\n', 'utf8')
      await fs.mkdir(path.join(tmpWs, 'packages/one/src'), { recursive: true })
      await fs.mkdir(path.join(tmpWs, 'packages/two/src'), { recursive: true })
      await fs.writeFile(path.join(tmpWs, 'packages/one/package.json'), JSON.stringify({ name: 'pkg-one' }), 'utf8')
      await fs.writeFile(path.join(tmpWs, 'packages/two/package.json'), JSON.stringify({ name: 'pkg-two' }), 'utf8')
      await fs.writeFile(path.join(tmpWs, 'packages/one/src/index.ts'), 'export const a = 1\n', 'utf8')
      await fs.writeFile(path.join(tmpWs, 'packages/two/src/index.ts'), 'export const b = 2\n', 'utf8')
      await fs.symlink(outsideFile, path.join(tmpWs, 'packages/one/src/escape.ts')).catch(() => undefined)

      const cache = createWorkspaceManifestCache()
      const r1 = await cache.getOrCollect(tmpWs, {
        title: 'Inspect pkg-one',
        body: 'Check `packages/one/src/missing.ts`, `packages/one/src/escape.ts`, `ignored-secret.ts`, and `../../etc/passwd`.',
      })
      const r2 = await cache.getOrCollect(tmpWs, {
        title: 'Inspect pkg-two',
        body: 'Focus on pkg-two only.',
      })
      const r1Again = await cache.getOrCollect(tmpWs, {
        title: 'Inspect pkg-one',
        body: 'Check `packages/one/src/missing.ts`, `packages/one/src/escape.ts`, `ignored-secret.ts`, and `../../etc/passwd`.',
      })

      assert.equal(cache.size, 2)
      assert.deepEqual(r1.scopeRoots, ['packages/one'])
      assert.deepEqual(r2.scopeRoots, ['packages/two'])
      assert.deepEqual(r1.files, r1Again.files)
      assert.ok(r1.files.includes('packages/one/src/index.ts'))
      assert.ok(!r1.files.some((f) => f.includes('missing.ts') || f.includes('escape.ts') || f.includes('ignored-secret.ts') || f.includes('passwd')))
    } finally {
      await fs.rm(tmpWs, { recursive: true, force: true })
      await fs.rm(outsideFile, { force: true })
    }
  })

  it('uses Spec §3.2 #5 readonly guardrail and renders workspace map without legacy truncation-stop copy', async () => {
    assert.equal(
      READONLY_GUARDRAIL_LINE,
      '- 只读护栏：先用只读工作区地图定位；地图没列到的路径，用检索工具查到再用，禁止凭记忆臆造路径或修改代码。',
    )

    const map = await collectWorkspaceManifest(REPO_ROOT, {
      title: ISSUE_145_TITLE,
      body: ISSUE_145_BODY,
      labels: ['ready-for-agent'],
      files: [],
    })

    const spec = buildPlanSpecFile({
      planId: 'plan_t4_spec',
      ticketKey: '145',
      title: ISSUE_145_TITLE,
      body: ISSUE_145_BODY,
      smartRoutingEffective: true,
      roleKey: 'builtin/researcher',
      writeTools: false,
      workspaceManifest: map,
    })

    assert.ok(spec.markdown.includes('## 只读工作区地图'))
    assert.ok(spec.markdown.includes(READONLY_GUARDRAIL_LINE))
    assert.ok(spec.markdown.includes('docs/specs/flowdeck-ux-flow-and-ui-fit.md'))
    assert.ok(!spec.markdown.includes('缺路径立即回报'))
    assert.ok(!spec.markdown.includes('缺路径请直接回报'))

    const pathB = buildPathBRoleBrief({
      ticketKey: '145',
      title: ISSUE_145_TITLE,
      body: ISSUE_145_BODY,
      smartRoutingEffective: true,
      roleKey: 'builtin/researcher',
      writeTools: false,
      workspaceManifest: {
        ...map,
        truncated: true,
        truncatedReason: 'omittedScopes',
        omittedScopes: ['plugins/team-agent-router'],
        omissionNotice: '按与工单的匹配度选取，已省略 plugins/team-agent-router',
      },
    })

    assert.ok(pathB.markdown.includes('## 只读工作区地图'))
    assert.ok(pathB.markdown.includes('按与工单的匹配度选取，已省略 plugins/team-agent-router'))
    assert.ok(pathB.markdown.includes(READONLY_GUARDRAIL_LINE))
    assert.ok(!pathB.markdown.includes('缺路径立即回报'))
    assert.ok(!pathB.markdown.includes('缺路径请直接回报'))
    assert.ok(utf8ByteLength(pathB.markdown) <= 8_192)
  })
})
