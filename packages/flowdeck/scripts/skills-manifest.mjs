/**
 * skills-manifest.mjs — multi-upstream verify, import and rehash for plugins/flowdeck skill trees:
 *   - Core (mattpocock/skills): skills/ (EN) and skills-zh/ (ZH)
 *   - Optional Skill Packs:     skills-packs/<packId>/{en,zh}/ (e.g. ponytail)
 * verified against packages/flowdeck/skills-source.json (schemaVersion 2).
 * Node built-ins only. Nothing in this script touches the network.
 *
 * Modes
 *   --verify                                                                  CI / release gate (core + all optionalPacks)
 *   --import <dir> [--pack <id>] [--lang en|zh|both] [--version <tag>] [--commit <sha>]
 *                                                                             human-run upgrade from a reviewed local checkout
 *   --rehash [--pack <id>] [--version <tag>] [--commit <sha>]                 rewrite skills-source.json from disk
 *   --root <repo-root>          default: the repo root resolved from this file's own location
 *   --skills-ts <path>          override the matt-skills.ts location
 *
 * Core import NEVER deletes or modifies plugins/flowdeck/skills-packs/.
 * Optional pack import (`--pack <id>`) filters `includedSkills`, strips `excludedSkills` and `plugin.json`,
 * replays the deterministic thin overlay (frontmatter `disable-model-invocation: true`, FlowDeck preambles,
 * broken ref cleanup), and updates only that pack's entry in skills-source.json.
 *
 * Hash definition (reproduced identically by plugins/flowdeck/src/migration/skill-projection.ts):
 *   1. List the regular files under a base directory as POSIX relative paths ("teach/agents/openai.yaml").
 *   2. Sort by that path with the default string comparison (UTF-16 code unit order; JS `sort()`).
 *   3. digest = SHA-256, updated for each file in that order with `path + "\0" + fileBytes + "\0"`
 *      where path is UTF-8 encoded, "\0" is one zero byte and fileBytes are the raw bytes on disk.
 *   4. trees.<lang>.treeSha256      covers every regular file of the tree, meta files included; base = tree dir.
 *      trees.<lang>.skills.<name>   covers only the files under that skill directory; base = the skill dir.
 *      combinedSha256                = SHA-256 of "<en treeSha256>\n<zh treeSha256>\n" (UTF-8).
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PACKAGE_REL = 'packages/flowdeck';
const MANIFEST_REL = `${PACKAGE_REL}/skills-source.json`;
const DEFAULT_CORE_ID = 'mattpocock';
const DEFAULT_UPSTREAM_REPO = 'https://github.com/mattpocock/skills';
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const LANGS = ['en', 'zh'];
const CORE_TREES = {
  en: { dir: 'plugins/flowdeck/skills', srcName: 'skills', metaFiles: ['LICENSE', 'README.md', 'VERSION'] },
  zh: { dir: 'plugins/flowdeck/skills-zh', srcName: 'skills-zh', metaFiles: ['GLOSSARY.md', 'README.md'] },
};
const OPTIONAL_PACKS_ROOT_REL = 'plugins/flowdeck/skills-packs';
// The one place SKILLS_DATA lives since S1 (the vendor/upstream tree is gone); --skills-ts overrides it.
const SKILLS_TS_REL = `${PACKAGE_REL}/src/shared/matt-skills.ts`;

const BROKEN_REF_PATTERNS = [
  { label: '/ponytail-help', re: /(?:^|[\s`"'(\[])\/ponytail-help\b/i },
  { label: '/plugin', re: /(?:^|[\s`"'(\[])\/plugin\b/i },
];

const PACK_DEFAULTS = {
  ponytail: {
    id: 'ponytail',
    moduleKey: 'leanCoding',
    upstreamRepo: 'https://github.com/DietrichGebert/ponytail',
    version: 'v5.4.0',
    commitSha: 'c018488',
    expectedSkillCount: 4,
    expectedModelVisibleCount: 0,
    includedSkills: ['ponytail', 'ponytail-review', 'ponytail-audit', 'ponytail-debt'],
    excludedSkills: ['ponytail-task-to-pr', 'ponytail-gain', 'ponytail-help'],
  },
};

const PACK_OVERLAY_SPECS = {
  ponytail: {
    specVersion: 1,
    forceDisableModelInvocation: true,
    stripBrokenRefs: ['/ponytail-help', '/plugin', 'band'],
    preambles: {
      ponytail: {
        en: [
          '> **FlowDeck Priority**: Explicit `/tdd` (red-green test-first) and explicit `/codebase-design` (intentional deep modules and seams) take precedence over default minimal-diff rules.',
          '> **FlowDeck Scope**: Lean coding discipline applies to green implementation and regular edits without stripping validations, error handling, or tests.',
          '> **FlowDeck Settings**: Manage module state, intensity levels (`lite`/`full`/`ultra`/`off`), and optional read-only hygiene settings in Orca FlowDeck **Environment & Settings** (session `/ponytail lite|full|ultra|off` is ephemeral and writes no disk flag).',
        ].join('\n'),
        zh: [
          '> **FlowDeck 优先级**：显式调用 `/tdd`（红→绿测试先行）与显式调用 `/codebase-design`（有意识的深度模块与接缝设计）优先于默认最小改动规则。',
          '> **FlowDeck 适用范围**：精简编码纪律作用于绿灯实现与常规编辑，绝不删减边界校验、错误处理或回归测试。',
          '> **FlowDeck 设置入口**：模块开关、强度档位（`lite`/`full`/`ultra`/`off`）与只读代码卫生配置均在 Orca FlowDeck **环境与设置（Environment & Settings）** 中管理（会话内 `/ponytail lite|full|ultra|off` 仅作用于当前会话，不落盘标志文件）。',
        ].join('\n'),
      },
      'ponytail-review': {
        en: [
          '> **FlowDeck Division of Labor**: Use `/ponytail-review` for single-axis six-dimension production-risk, cross-caller regression, and minimalism audits.',
          '> **Parallel Standards + Spec Review**: Use FlowDeck `/code-review` when you want dual-axis parallel review against repository coding standards and the originating spec.',
        ].join('\n'),
        zh: [
          '> **FlowDeck 分工声明**：`/ponytail-review` 专注单轴六维生产风险、跨调用点回归与精简度审计。',
          '> **规范 + 规格双轴审查**：需要对照仓库编码规范与原始需求规格做双轴并行评审时，请使用 FlowDeck `/code-review`。',
        ].join('\n'),
      },
    },
  },
};

const USAGE = `usage: node ${PACKAGE_REL}/scripts/skills-manifest.mjs --verify [--root <repo-root>] [--skills-ts <path>]
       node ${PACKAGE_REL}/scripts/skills-manifest.mjs --import <dir> [--pack <id>] [--lang en|zh|both] [--version <tag>] [--commit <sha>] [--root <repo-root>]
       node ${PACKAGE_REL}/scripts/skills-manifest.mjs --rehash [--pack <id>] [--version <tag>] [--commit <sha>] [--root <repo-root>]

Core <dir> mirrors the plugin: <dir>/skills and <dir>/skills-zh.
Pack <dir> accepts <dir>/{en,zh}/<skill>, <dir>/skills/<skill>, or <dir>/<skill>. Default --root: ${DEFAULT_ROOT}`;

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

function computeOverlaySpecSha256(packId) {
  const spec = PACK_OVERLAY_SPECS[packId] || null;
  return sha256Hex(JSON.stringify(spec));
}

function lstatOrNull(abs) {
  try {
    return lstatSync(abs);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function isRegularFile(abs) {
  const st = lstatOrNull(abs);
  return st !== null && st.isFile();
}

function isDirectory(abs) {
  const st = lstatOrNull(abs);
  return st !== null && st.isDirectory();
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function indent(lines) {
  return lines.join('\n  ');
}

function manifestPath(root) {
  return path.join(root, MANIFEST_REL);
}

function parseDisableModelInvocation(skillMdText) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillMdText);
  if (!match || !match[1]) return false;
  return /^\s*disable-model-invocation\s*:\s*true\s*$/m.test(match[1]);
}

function countModelVisibleSkills(treeDir, skillDirs) {
  const visible = [];
  const hidden = [];
  for (const name of skillDirs) {
    const abs = path.join(treeDir, name, 'SKILL.md');
    if (!isRegularFile(abs)) continue;
    const text = readFileSync(abs, 'utf8');
    if (parseDisableModelInvocation(text)) hidden.push(name);
    else visible.push(name);
  }
  return { visible, hidden };
}

function applyPackOverlay(packId, skillName, lang, rawText) {
  const spec = PACK_OVERLAY_SPECS[packId];
  if (!spec) return rawText;

  let text = rawText.replace(/\r\n/g, '\n');
  const fmMatch = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  let frontmatter = '';
  let body = text;

  if (fmMatch) {
    frontmatter = fmMatch[1];
    body = text.slice(fmMatch[0].length);
  } else {
    frontmatter = `name: ${skillName}`;
  }

  if (spec.forceDisableModelInvocation) {
    if (/^\s*disable-model-invocation\s*:/m.test(frontmatter)) {
      frontmatter = frontmatter.replace(/^\s*disable-model-invocation\s*:.*$/m, 'disable-model-invocation: true');
    } else {
      frontmatter = `${frontmatter.replace(/\n+$/, '')}\ndisable-model-invocation: true`;
    }
  }

  if (Array.isArray(spec.stripBrokenRefs) && spec.stripBrokenRefs.length > 0) {
    body = body
      .replace(/\/ponytail-help\b/gi, 'Orca FlowDeck Environment & Settings')
      .replace(/\/plugin\b/gi, 'Orca FlowDeck Environment & Settings')
      .replace(/\bponytail\s+band\b/gi, 'Orca FlowDeck Environment & Settings');
  }

  const preamble = spec.preambles?.[skillName]?.[lang];
  const trimmedBody = body.replace(/^\n+/, '');
  let finalBody = trimmedBody;
  if (preamble && !trimmedBody.startsWith(preamble)) {
    finalBody = `${preamble}\n\n${trimmedBody}`;
  }

  return `---\n${frontmatter}\n---\n\n${finalBody.replace(/\n+$/, '')}\n`;
}

// Walks a tree with lstat only: never follows a symlink, records every non-regular entry as a problem.
function scanTree(absDir, label) {
  const files = [];
  const dirs = [];
  const problems = [];
  if (!isDirectory(absDir)) {
    if (lstatOrNull(absDir) !== null) problems.push(`non-regular ${label}/ (tree root is not a directory)`);
    return { files, dirs, problems, rootMissing: lstatOrNull(absDir) === null };
  }
  walk(absDir, '');
  return { files, dirs, problems, rootMissing: false };

  function walk(dir, relBase) {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => compareText(a.name, b.name));
    for (const entry of entries) {
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) {
        problems.push(`symlink ${label}/${rel}`);
      } else if (st.isDirectory()) {
        dirs.push(rel);
        walk(abs, rel);
      } else if (st.isFile()) {
        files.push({ rel, abs });
      } else {
        problems.push(`non-regular ${label}/${rel} (${fileType(st)})`);
      }
    }
  }
}

function fileType(st) {
  if (st.isFIFO()) return 'fifo';
  if (st.isSocket()) return 'socket';
  if (st.isBlockDevice()) return 'block device';
  if (st.isCharacterDevice()) return 'character device';
  return 'unknown type';
}

// Top level must be exactly the meta files plus skill directories with legal names and a SKILL.md.
function treeStructure(scan, label, metaFiles) {
  const problems = [];
  const meta = new Set(metaFiles);
  const rels = new Set(scan.files.map((f) => f.rel));
  const skillDirs = scan.dirs.filter((d) => !d.includes('/')).sort(compareText);
  for (const name of metaFiles) {
    if (!rels.has(name)) problems.push(`missing ${label}/${name}`);
  }
  for (const { rel } of scan.files) {
    if (!rel.includes('/') && !meta.has(rel)) {
      const hint = metaFiles.length > 0 ? ` (meta files: ${metaFiles.join(', ')})` : ' (no top-level files allowed)';
      problems.push(`unexpected file ${label}/${rel}${hint}`);
    }
  }
  for (const dir of skillDirs) {
    if (!SKILL_NAME_RE.test(dir)) problems.push(`illegal name ${label}/${dir} (must match ${SKILL_NAME_RE})`);
    if (!rels.has(`${dir}/SKILL.md`)) problems.push(`missing ${label}/${dir}/SKILL.md`);
  }
  return { skillDirs, problems };
}

// The hash definition from the header. `files` carry a rel path already relative to `base`.
function digestFiles(files) {
  const hash = createHash('sha256');
  for (const { rel, abs } of [...files].sort((a, b) => compareText(a.rel, b.rel))) {
    hash.update(rel, 'utf8');
    hash.update('\0');
    hash.update(readFileSync(abs));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function combinedSha256(en, zh) {
  return sha256Hex(`${en}\n${zh}\n`);
}

function summarizeTree(scan, skillDirs) {
  const treeSha256 = digestFiles(scan.files);
  const skills = {};
  for (const name of skillDirs) {
    const prefix = `${name}/`;
    const own = scan.files
      .filter((f) => f.rel.startsWith(prefix))
      .map((f) => ({ rel: f.rel.slice(prefix.length), abs: f.abs }));
    skills[name] = { fileCount: own.length, sha256: digestFiles(own) };
  }
  return { fileCount: scan.files.length, treeSha256, skills };
}

function readVersion(abs) {
  return readFileSync(abs, 'utf8').replace(/[\r\n]+$/, '');
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

// Resolves trees.<lang>.dir under the repo root; falls back to the canonical location.
function coreTreeDef(root, recorded, lang) {
  const dirRel = recorded && typeof recorded.dir === 'string' ? recorded.dir : CORE_TREES[lang].dir;
  const dir = path.resolve(root, dirRel);
  if (dir !== root && !dir.startsWith(`${root}${path.sep}`)) {
    throw new Error(`core.trees.${lang}.dir escapes the repo root: ${dirRel}`);
  }
  const metaFiles = recorded && Array.isArray(recorded.metaFiles) ? recorded.metaFiles : CORE_TREES[lang].metaFiles;
  return { lang, dir, dirRel, metaFiles: [...metaFiles], srcName: CORE_TREES[lang].srcName };
}

function packTreeDef(root, packId, recorded, lang) {
  const defaultRel = `${OPTIONAL_PACKS_ROOT_REL}/${packId}/${lang}`;
  const dirRel = recorded && typeof recorded.dir === 'string' ? recorded.dir : defaultRel;
  const dir = path.resolve(root, dirRel);
  if (dir !== root && !dir.startsWith(`${root}${path.sep}`)) {
    throw new Error(`optionalPacks[${packId}].trees.${lang}.dir escapes the repo root: ${dirRel}`);
  }
  return { lang, dir, dirRel, metaFiles: [] };
}

function manifestV2Problems(m) {
  const out = [];
  if (!m || typeof m !== 'object' || Array.isArray(m)) return ['not an object'];
  if (m.schemaVersion !== 2) out.push(`schemaVersion ${m.schemaVersion} (expected 2)`);
  if (!m.core || typeof m.core !== 'object' || Array.isArray(m.core)) {
    out.push('core must be an object');
  } else {
    if (typeof m.core.version !== 'string' || !m.core.version) out.push('core.version must be a non-empty string');
    if (!Number.isInteger(m.core.expectedSkillCount) || m.core.expectedSkillCount < 0) {
      out.push('core.expectedSkillCount must be a non-negative integer');
    }
    if (!Number.isInteger(m.core.expectedModelVisibleCount) || m.core.expectedModelVisibleCount < 0) {
      out.push('core.expectedModelVisibleCount must be a non-negative integer');
    }
    for (const lang of LANGS) {
      const t = m.core.trees && m.core.trees[lang];
      if (!t || typeof t !== 'object' || typeof t.dir !== 'string' || !Array.isArray(t.metaFiles) || !t.skills || typeof t.skills !== 'object') {
        out.push(`core.trees.${lang} is incomplete`);
      }
    }
    if (typeof m.core.combinedSha256 !== 'string') out.push('core.combinedSha256 must be a string');
  }
  if (!Array.isArray(m.optionalPacks)) {
    out.push('optionalPacks must be an array');
  } else {
    const seen = new Set();
    for (const pack of m.optionalPacks) {
      if (!pack || typeof pack !== 'object' || Array.isArray(pack)) {
        out.push('optionalPacks entry must be an object');
        continue;
      }
      if (typeof pack.id !== 'string' || !SKILL_NAME_RE.test(pack.id)) {
        out.push(`optionalPacks entry has invalid id: ${pack.id}`);
        continue;
      }
      if (seen.has(pack.id)) out.push(`duplicate optionalPacks id: ${pack.id}`);
      seen.add(pack.id);
      if (typeof pack.moduleKey !== 'string' || !pack.moduleKey) out.push(`optionalPacks[${pack.id}].moduleKey missing`);
      if (typeof pack.upstreamRepo !== 'string' || !pack.upstreamRepo) out.push(`optionalPacks[${pack.id}].upstreamRepo missing`);
      if (typeof pack.version !== 'string' || !pack.version) out.push(`optionalPacks[${pack.id}].version missing`);
      if (typeof pack.commitSha !== 'string' || !pack.commitSha) out.push(`optionalPacks[${pack.id}].commitSha missing`);
      if (!Number.isInteger(pack.expectedSkillCount) || pack.expectedSkillCount < 0) {
        out.push(`optionalPacks[${pack.id}].expectedSkillCount must be a non-negative integer`);
      }
      if (!Number.isInteger(pack.expectedModelVisibleCount) || pack.expectedModelVisibleCount < 0) {
        out.push(`optionalPacks[${pack.id}].expectedModelVisibleCount must be a non-negative integer`);
      }
      if (!Array.isArray(pack.includedSkills)) out.push(`optionalPacks[${pack.id}].includedSkills must be an array`);
      if (!Array.isArray(pack.excludedSkills)) out.push(`optionalPacks[${pack.id}].excludedSkills must be an array`);
      if (typeof pack.overlaySpecSha256 !== 'string' || !pack.overlaySpecSha256) {
        out.push(`optionalPacks[${pack.id}].overlaySpecSha256 must be a non-empty string`);
      }
      for (const lang of LANGS) {
        const t = pack.trees && pack.trees[lang];
        if (!t || typeof t !== 'object' || typeof t.dir !== 'string' || !t.skills || typeof t.skills !== 'object') {
          out.push(`optionalPacks[${pack.id}].trees.${lang} is incomplete`);
        }
      }
      if (typeof pack.combinedSha256 !== 'string') out.push(`optionalPacks[${pack.id}].combinedSha256 must be a string`);
    }
  }
  return out;
}

function loadManifestOrNull(root, { allowV1Upgrade = false } = {}) {
  const abs = manifestPath(root);
  if (!isRegularFile(abs)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(abs, 'utf8'));
  } catch (err) {
    throw new Error(`${MANIFEST_REL} is not valid JSON: ${err.message}`);
  }
  if (allowV1Upgrade && parsed && parsed.schemaVersion === 1) {
    return {
      schemaVersion: 2,
      updatedAt: parsed.updatedAt || today(),
      core: {
        id: DEFAULT_CORE_ID,
        upstreamRepo: parsed.upstreamRepo || DEFAULT_UPSTREAM_REPO,
        version: parsed.version || '',
        expectedSkillCount: parsed.expectedSkillCount || 0,
        expectedModelVisibleCount: 0,
        trees: parsed.trees || {},
        combinedSha256: parsed.combinedSha256 || '',
      },
      optionalPacks: [],
    };
  }
  const problems = manifestV2Problems(parsed);
  if (problems.length > 0) throw new Error(`${MANIFEST_REL} is not a schemaVersion 2 manifest: ${problems.join('; ')}`);
  return parsed;
}

function loadManifest(root) {
  const manifest = loadManifestOrNull(root);
  if (!manifest) throw new Error(`missing ${MANIFEST_REL}; run --rehash first`);
  return manifest;
}

function writeManifest(root, manifest) {
  const target = manifestPath(root);
  const tmp = `${target}.${process.pid}.tmp`;
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(tmp, target);
}

function buildCoreEntry(existingCore, defs, scans, structures, version) {
  const trees = {};
  for (const lang of LANGS) {
    const summary = summarizeTree(scans[lang], structures[lang].skillDirs);
    trees[lang] = {
      dir: defs[lang].dirRel,
      metaFiles: defs[lang].metaFiles,
      fileCount: summary.fileCount,
      treeSha256: summary.treeSha256,
      skills: summary.skills,
    };
  }
  const visEn = countModelVisibleSkills(defs.en.dir, structures.en.skillDirs);
  return {
    id: (existingCore && typeof existingCore.id === 'string' && existingCore.id) || DEFAULT_CORE_ID,
    upstreamRepo: (existingCore && typeof existingCore.upstreamRepo === 'string' && existingCore.upstreamRepo) || DEFAULT_UPSTREAM_REPO,
    version,
    expectedSkillCount: structures.en.skillDirs.length,
    expectedModelVisibleCount: visEn.visible.length,
    trees,
    combinedSha256: combinedSha256(trees.en.treeSha256, trees.zh.treeSha256),
  };
}

function buildPackEntry(packId, existingPack, defs, scans, structures, overrides = {}) {
  const defaults = PACK_DEFAULTS[packId] || {};
  const trees = {};
  for (const lang of LANGS) {
    const summary = summarizeTree(scans[lang], structures[lang].skillDirs);
    trees[lang] = {
      dir: defs[lang].dirRel,
      fileCount: summary.fileCount,
      treeSha256: summary.treeSha256,
      skills: summary.skills,
    };
  }
  const includedSkills =
    (existingPack && Array.isArray(existingPack.includedSkills) && existingPack.includedSkills.length > 0 && existingPack.includedSkills)
    || defaults.includedSkills
    || [...structures.en.skillDirs];
  const excludedSkills =
    (existingPack && Array.isArray(existingPack.excludedSkills) && existingPack.excludedSkills)
    || defaults.excludedSkills
    || [];
  const expectedModelVisibleCount =
    typeof existingPack?.expectedModelVisibleCount === 'number'
      ? existingPack.expectedModelVisibleCount
      : typeof defaults.expectedModelVisibleCount === 'number'
        ? defaults.expectedModelVisibleCount
        : 0;
  return {
    id: packId,
    moduleKey: existingPack?.moduleKey || defaults.moduleKey || packId,
    upstreamRepo: existingPack?.upstreamRepo || defaults.upstreamRepo || '',
    version: overrides.version || existingPack?.version || defaults.version || 'v0.0.0',
    commitSha: overrides.commitSha || existingPack?.commitSha || defaults.commitSha || 'unknown',
    expectedSkillCount: includedSkills.length,
    expectedModelVisibleCount,
    includedSkills: [...includedSkills],
    excludedSkills: [...excludedSkills],
    overlaySpecSha256: computeOverlaySpecSha256(packId),
    trees,
    combinedSha256: combinedSha256(trees.en.treeSha256, trees.zh.treeSha256),
  };
}

// Drift lines: `missing <label>/<skill>`, `extra <label>/<skill>`, `modified <label>/<skill>`.
function compareTree(label, actual, recorded) {
  const problems = [];
  const recordedSkills = recorded.skills || {};
  for (const name of Object.keys(recordedSkills).sort(compareText)) {
    const want = recordedSkills[name];
    const got = actual.skills[name];
    if (!got) {
      problems.push(`missing  ${label}/${name}`);
    } else if (got.sha256 !== want.sha256 || got.fileCount !== want.fileCount) {
      problems.push(`modified ${label}/${name} (fileCount ${want.fileCount} -> ${got.fileCount}, sha256 ${want.sha256} -> ${got.sha256})`);
    }
  }
  for (const name of Object.keys(actual.skills)) {
    if (!(name in recordedSkills)) problems.push(`extra    ${label}/${name}`);
  }
  if (actual.fileCount !== recorded.fileCount || actual.treeSha256 !== recorded.treeSha256) {
    problems.push(`modified ${label}/tree (fileCount ${recorded.fileCount} -> ${actual.fileCount}, treeSha256 ${recorded.treeSha256} -> ${actual.treeSha256})`);
  }
  return problems;
}

function setProblems(label, enDirs, zhDirs) {
  const en = new Set(enDirs);
  const zh = new Set(zhDirs);
  const onlyEn = enDirs.filter((d) => !zh.has(d));
  const onlyZh = zhDirs.filter((d) => !en.has(d));
  if (onlyEn.length === 0 && onlyZh.length === 0) return [];
  return [
    `${label}: skill set differs between en and zh\n  only in en: ${onlyEn.join(', ') || '-'}\n  only in zh: ${onlyZh.join(', ') || '-'}`,
  ];
}

function versionProblems(enDef, version) {
  const abs = path.join(enDef.dir, 'VERSION');
  if (!isRegularFile(abs)) return [];
  const actual = readVersion(abs);
  return actual === version ? [] : [`version mismatch: skills/VERSION is "${actual}", skills-source.json says "${version}"`];
}

// The 27 names of `const SKILLS_DATA = [{ name: 'ask-matt', ... }]` in matt-skills.ts must match skills/ 1:1.
function readSkillNamesFromTs(abs) {
  const text = readFileSync(abs, 'utf8');
  const decl = /^(?:export\s+)?const\s+SKILLS_DATA\b[^=]*=\s*\[/m.exec(text);
  if (!decl) throw new Error(`cannot find "const SKILLS_DATA = [" in ${abs}`);
  const start = decl.index + decl[0].length;
  const endMatch = /\n\s*\]/.exec(text.slice(start));
  if (!endMatch) throw new Error(`cannot find the end of the SKILLS_DATA array in ${abs}`);
  const names = [];
  for (const m of text.slice(start, start + endMatch.index).matchAll(/\bname\s*:\s*['"]([^'"]+)['"]/g)) names.push(m[1]);
  return names;
}

function checkSkillsTs(root, override, skillDirs) {
  const abs = override ? path.resolve(override) : path.join(root, SKILLS_TS_REL);
  const shown = toPosix(path.relative(root, abs)) || abs;
  if (!isRegularFile(abs)) {
    return { names: [], problems: [`missing matt-skills.ts (${shown}); pass --skills-ts <path>`] };
  }
  const names = readSkillNamesFromTs(abs);
  const duplicates = names.filter((n, i) => names.indexOf(n) !== i);
  const treeSet = new Set(skillDirs);
  const tsSet = new Set(names);
  const onlyTs = names.filter((n) => !treeSet.has(n));
  const onlyTree = skillDirs.filter((n) => !tsSet.has(n));
  if (duplicates.length === 0 && onlyTs.length === 0 && onlyTree.length === 0) {
    return { names, problems: [], note: `matt-skills.ts ${shown}: ${tsSet.size} names, matches skills/` };
  }
  const lines = [`matt-skills.ts mismatch: ${shown} lists ${tsSet.size} names, skills/ has ${skillDirs.length} skill directories`];
  if (onlyTs.length > 0) lines.push(`only in matt-skills.ts: ${onlyTs.join(', ')}`);
  if (onlyTree.length > 0) lines.push(`only in skills/: ${onlyTree.join(', ')}`);
  if (duplicates.length > 0) lines.push(`duplicate names: ${duplicates.join(', ')}`);
  lines.push(`sync SKILLS_DATA in ${PACKAGE_REL}/src/shared/matt-skills.ts with the skill directories`);
  return { names, problems: [indent(lines)] };
}

function checkPackOverlayCompliance(packId, lang, treeDir, skillDirs) {
  const problems = [];
  const spec = PACK_OVERLAY_SPECS[packId];
  if (!spec) return problems;

  for (const name of skillDirs) {
    const abs = path.join(treeDir, name, 'SKILL.md');
    if (!isRegularFile(abs)) continue;
    const text = readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');

    if (spec.forceDisableModelInvocation && !parseDisableModelInvocation(text)) {
      problems.push(`optionalPack[${packId}] ${lang}/${name}/SKILL.md missing frontmatter disable-model-invocation: true`);
    }

    const expectedPreamble = spec.preambles?.[name]?.[lang];
    if (expectedPreamble && !text.includes(expectedPreamble)) {
      problems.push(`optionalPack[${packId}] ${lang}/${name}/SKILL.md missing required FlowDeck boundary preamble`);
    }

    for (const pat of BROKEN_REF_PATTERNS) {
      if (pat.re.test(text)) {
        problems.push(`optionalPack[${packId}] ${lang}/${name}/SKILL.md contains forbidden broken reference: ${pat.label}`);
      }
    }
  }
  return problems;
}

function discoverPackIdsOnDisk(root) {
  const packsRoot = path.join(root, OPTIONAL_PACKS_ROOT_REL);
  if (!isDirectory(packsRoot)) return [];
  const out = [];
  for (const entry of readdirSync(packsRoot, { withFileTypes: true }).sort((a, b) => compareText(a.name, b.name))) {
    if (entry.isDirectory() && SKILL_NAME_RE.test(entry.name)) out.push(entry.name);
  }
  return out;
}

function printSummary(manifest) {
  const core = manifest.core;
  console.log(`  core (${core.id}, version ${core.version}, expectedSkillCount ${core.expectedSkillCount}, expectedModelVisibleCount ${core.expectedModelVisibleCount}):`);
  for (const lang of LANGS) {
    const t = core.trees[lang];
    console.log(`    ${lang}: ${t.fileCount} files, ${Object.keys(t.skills).length} skills, treeSha256 ${t.treeSha256}`);
  }
  console.log(`    combinedSha256 ${core.combinedSha256}`);
  for (const pack of manifest.optionalPacks) {
    console.log(`  pack ${pack.id} (moduleKey ${pack.moduleKey}, version ${pack.version}@${pack.commitSha}, expectedSkillCount ${pack.expectedSkillCount}, expectedModelVisibleCount ${pack.expectedModelVisibleCount}):`);
    for (const lang of LANGS) {
      const t = pack.trees[lang];
      console.log(`    ${lang}: ${t.fileCount} files, ${Object.keys(t.skills).length} skills, treeSha256 ${t.treeSha256}`);
    }
    console.log(`    overlaySpecSha256 ${pack.overlaySpecSha256}`);
    console.log(`    combinedSha256 ${pack.combinedSha256}`);
  }
}

function verify(root, opts) {
  const manifest = loadManifest(root);
  const problems = [];

  // 1. Verify core (27 mattpocock skills)
  const core = manifest.core;
  const coreDefs = {};
  const coreSkillDirsByLang = {};
  for (const lang of LANGS) {
    const def = coreTreeDef(root, core.trees[lang], lang);
    coreDefs[lang] = def;
    const scan = scanTree(def.dir, lang);
    if (scan.rootMissing) {
      problems.push(`missing tree ${lang}/ (${def.dir})`);
      continue;
    }
    if (scan.problems.length > 0) {
      problems.push(...scan.problems);
      continue;
    }
    const structure = treeStructure(scan, lang, def.metaFiles);
    problems.push(...structure.problems);
    coreSkillDirsByLang[lang] = structure.skillDirs;
    problems.push(...compareTree(lang, summarizeTree(scan, structure.skillDirs), core.trees[lang]));

    const vis = countModelVisibleSkills(def.dir, structure.skillDirs);
    if (vis.visible.length !== core.expectedModelVisibleCount) {
      problems.push(
        `core ${lang}/ expectedModelVisibleCount is ${core.expectedModelVisibleCount} but found ${vis.visible.length} model-visible skills`,
      );
    }
  }
  if (coreSkillDirsByLang.en && coreSkillDirsByLang.zh) {
    problems.push(...setProblems('core', coreSkillDirsByLang.en, coreSkillDirsByLang.zh));
  }
  for (const lang of LANGS) {
    const dirs = coreSkillDirsByLang[lang];
    if (dirs && dirs.length !== core.expectedSkillCount) {
      problems.push(`expectedSkillCount is ${core.expectedSkillCount} but ${lang}/ has ${dirs.length} skill directories`);
    }
  }
  problems.push(...versionProblems(coreDefs.en, core.version));
  const ts = checkSkillsTs(root, opts.skillsTs, coreSkillDirsByLang.en || Object.keys(core.trees.en.skills || {}));
  problems.push(...ts.problems);

  const coreCombined = combinedSha256(core.trees.en.treeSha256, core.trees.zh.treeSha256);
  if (core.combinedSha256 !== coreCombined) {
    problems.push(`core.combinedSha256 does not match the two treeSha256 values (${coreCombined})`);
  }

  // 2. Verify optionalPacks (e.g. ponytail)
  const manifestPackIds = new Set(manifest.optionalPacks.map((p) => p.id));
  for (const diskPackId of discoverPackIdsOnDisk(root)) {
    if (!manifestPackIds.has(diskPackId)) {
      problems.push(`untracked optional pack directory on disk: ${OPTIONAL_PACKS_ROOT_REL}/${diskPackId}`);
    }
  }

  for (const pack of manifest.optionalPacks) {
    const expectedOverlaySha = computeOverlaySpecSha256(pack.id);
    if (pack.overlaySpecSha256 !== expectedOverlaySha) {
      problems.push(`optionalPack[${pack.id}] overlaySpecSha256 mismatch: manifest ${pack.overlaySpecSha256} != expected ${expectedOverlaySha}`);
    }
    const excludedSet = new Set(pack.excludedSkills || []);
    const includedSorted = [...(pack.includedSkills || [])].sort(compareText);
    const packSkillDirsByLang = {};

    for (const lang of LANGS) {
      const label = `pack:${pack.id}/${lang}`;
      const def = packTreeDef(root, pack.id, pack.trees[lang], lang);
      const scan = scanTree(def.dir, label);
      if (scan.rootMissing) {
        problems.push(`missing tree ${label}/ (${def.dir})`);
        continue;
      }
      if (scan.problems.length > 0) {
        problems.push(...scan.problems);
        continue;
      }
      const structure = treeStructure(scan, label, []);
      problems.push(...structure.problems);
      packSkillDirsByLang[lang] = structure.skillDirs;

      for (const dir of structure.skillDirs) {
        if (excludedSet.has(dir)) {
          problems.push(`excluded skill present in ${label}/${dir}`);
        }
      }
      if (structure.skillDirs.length !== pack.expectedSkillCount) {
        problems.push(`optionalPack[${pack.id}] expectedSkillCount is ${pack.expectedSkillCount} but ${lang}/ has ${structure.skillDirs.length} skill directories`);
      }
      const actualSorted = [...structure.skillDirs].sort(compareText);
      if (actualSorted.join(',') !== includedSorted.join(',')) {
        problems.push(`optionalPack[${pack.id}] ${lang}/ skills [${actualSorted.join(', ')}] do not match includedSkills [${includedSorted.join(', ')}]`);
      }

      const vis = countModelVisibleSkills(def.dir, structure.skillDirs);
      if (vis.visible.length !== pack.expectedModelVisibleCount) {
        problems.push(
          `optionalPack[${pack.id}] ${lang}/ expectedModelVisibleCount is ${pack.expectedModelVisibleCount} but found ${vis.visible.length} model-visible skill(s): ${vis.visible.join(', ')}`,
        );
      }

      problems.push(...checkPackOverlayCompliance(pack.id, lang, def.dir, structure.skillDirs));
      problems.push(...compareTree(label, summarizeTree(scan, structure.skillDirs), pack.trees[lang]));
    }

    if (packSkillDirsByLang.en && packSkillDirsByLang.zh) {
      problems.push(...setProblems(`optionalPack[${pack.id}]`, packSkillDirsByLang.en, packSkillDirsByLang.zh));
    }

    const packCombined = combinedSha256(pack.trees.en.treeSha256, pack.trees.zh.treeSha256);
    if (pack.combinedSha256 !== packCombined) {
      problems.push(`optionalPack[${pack.id}].combinedSha256 does not match the two treeSha256 values (${packCombined})`);
    }
  }

  if (problems.length > 0) {
    console.log(`verify FAILED: ${problems.length} problem(s) against ${MANIFEST_REL}`);
    for (const problem of problems) console.log(`  ${problem}`);
    return 1;
  }

  console.log(`verify ok: ${MANIFEST_REL}`);
  printSummary(manifest);
  console.log(`  ${ts.note}`);
  return 0;
}

function scanAndValidatePack(root, packId, existingPack, overrides = {}) {
  const problems = [];
  const defs = {};
  const scans = {};
  const structures = {};
  const defaults = PACK_DEFAULTS[packId] || {};
  const excludedSet = new Set(existingPack?.excludedSkills || defaults.excludedSkills || []);

  for (const lang of LANGS) {
    const label = `pack:${packId}/${lang}`;
    const def = packTreeDef(root, packId, existingPack?.trees?.[lang], lang);
    defs[lang] = def;
    const scan = scanTree(def.dir, label);
    if (scan.rootMissing) {
      problems.push(`missing tree ${label}/ (${def.dir})`);
      continue;
    }
    if (scan.problems.length > 0) {
      problems.push(...scan.problems);
      continue;
    }
    const structure = treeStructure(scan, label, []);
    problems.push(...structure.problems);
    for (const dir of structure.skillDirs) {
      if (excludedSet.has(dir)) problems.push(`excluded skill present in ${label}/${dir}`);
    }
    problems.push(...checkPackOverlayCompliance(packId, lang, def.dir, structure.skillDirs));
    const vis = countModelVisibleSkills(def.dir, structure.skillDirs);
    const expectedVis =
      typeof existingPack?.expectedModelVisibleCount === 'number'
        ? existingPack.expectedModelVisibleCount
        : typeof defaults.expectedModelVisibleCount === 'number'
          ? defaults.expectedModelVisibleCount
          : 0;
    if (vis.visible.length !== expectedVis) {
      problems.push(
        `optionalPack[${packId}] ${lang}/ expectedModelVisibleCount is ${expectedVis} but found ${vis.visible.length} model-visible skill(s): ${vis.visible.join(', ')}`,
      );
    }
    scans[lang] = scan;
    structures[lang] = structure;
  }

  if (structures.en && structures.zh) {
    problems.push(...setProblems(`optionalPack[${packId}]`, structures.en.skillDirs, structures.zh.skillDirs));
  }
  if (problems.length > 0) return { problems, entry: null };
  return { problems: [], entry: buildPackEntry(packId, existingPack, defs, scans, structures, overrides) };
}

function rehash(root, opts) {
  const existing = loadManifestOrNull(root, { allowV1Upgrade: true });

  if (opts.pack) {
    const packId = opts.pack;
    if (!SKILL_NAME_RE.test(packId)) throw new Error(`invalid --pack id: ${packId}`);
    if (!existing) throw new Error(`missing ${MANIFEST_REL}; run --rehash without --pack first`);
    const existingPack = existing.optionalPacks.find((p) => p.id === packId) || null;
    const { problems, entry } = scanAndValidatePack(root, packId, existingPack, {
      version: opts.version,
      commitSha: opts.commit,
    });
    if (problems.length > 0) {
      console.log(`rehash refused: ${MANIFEST_REL} left untouched`);
      for (const problem of problems) console.log(`  ${problem}`);
      return 1;
    }
    const nextPacks = existing.optionalPacks.filter((p) => p.id !== packId);
    nextPacks.push(entry);
    nextPacks.sort((a, b) => compareText(a.id, b.id));
    const manifest = {
      schemaVersion: 2,
      updatedAt: today(),
      core: existing.core,
      optionalPacks: nextPacks,
    };
    writeManifest(root, manifest);
    console.log(`rehash ok: updated pack ${packId} in ${MANIFEST_REL}`);
    printSummary(manifest);
    return 0;
  }

  // Rehash core + all packs (manifest-listed + discovered on disk)
  const problems = [];
  const defs = {};
  const scans = {};
  const structures = {};
  for (const lang of LANGS) {
    const def = coreTreeDef(root, existing?.core?.trees?.[lang], lang);
    defs[lang] = def;
    const scan = scanTree(def.dir, lang);
    if (scan.rootMissing) {
      problems.push(`missing tree ${lang}/ (${def.dir})`);
      continue;
    }
    if (scan.problems.length > 0) {
      problems.push(...scan.problems);
      continue;
    }
    const structure = treeStructure(scan, lang, def.metaFiles);
    problems.push(...structure.problems);
    structures[lang] = structure;
    scans[lang] = scan;
  }
  if (structures.en && structures.zh) problems.push(...setProblems('core', structures.en.skillDirs, structures.zh.skillDirs));

  const packIds = new Set([
    ...((existing?.optionalPacks || []).map((p) => p.id)),
    ...discoverPackIdsOnDisk(root),
  ]);
  const optionalPacks = [];
  for (const packId of [...packIds].sort(compareText)) {
    const existingPack = (existing?.optionalPacks || []).find((p) => p.id === packId) || null;
    const res = scanAndValidatePack(root, packId, existingPack);
    if (res.problems.length > 0) problems.push(...res.problems);
    else optionalPacks.push(res.entry);
  }

  if (problems.length > 0) {
    console.log(`rehash refused: ${MANIFEST_REL} left untouched`);
    for (const problem of problems) console.log(`  ${problem}`);
    return 1;
  }

  const version = readVersion(path.join(defs.en.dir, 'VERSION'));
  if (opts.version && opts.version !== version) {
    console.log(`rehash refused: --version ${opts.version} but skills/VERSION says ${version}`);
    return 1;
  }

  const manifest = {
    schemaVersion: 2,
    updatedAt: today(),
    core: buildCoreEntry(existing?.core, defs, scans, structures, version),
    optionalPacks,
  };
  writeManifest(root, manifest);
  console.log(`rehash ok: wrote ${MANIFEST_REL} (schemaVersion 2, core version ${version}, ${optionalPacks.length} optional pack(s))`);
  printSummary(manifest);
  const ts = checkSkillsTs(root, opts.skillsTs, structures.en.skillDirs);
  for (const problem of ts.problems) console.log(`  note (not fatal here, fatal for --verify):\n    ${problem}`);
  return 0;
}

function overlaps(a, b) {
  return a === b || b.startsWith(`${a}${path.sep}`) || a.startsWith(`${b}${path.sep}`);
}

function pruneEmptyDirs(absDir, isRoot = true) {
  let removed = 0;
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (entry.isDirectory()) removed += pruneEmptyDirs(path.join(absDir, entry.name), false);
  }
  if (!isRoot && readdirSync(absDir).length === 0) {
    rmdirSync(absDir);
    removed += 1;
  }
  return removed;
}

function resolvePackSourceLangDir(source, lang, langs) {
  const byLang = path.join(source, lang);
  if (isDirectory(byLang)) return byLang;
  if (langs.length === 1 && lang === 'en') {
    const bySkills = path.join(source, 'skills');
    if (isDirectory(bySkills)) return bySkills;
    return source;
  }
  if (lang === 'en') {
    const bySkills = path.join(source, 'skills');
    if (isDirectory(bySkills)) return bySkills;
  }
  return null;
}

function importOptionalPack(root, opts) {
  const packId = opts.pack;
  if (!SKILL_NAME_RE.test(packId)) throw new Error(`invalid --pack id: ${packId}`);
  const source = path.resolve(opts.importDir);
  if (!isDirectory(source)) throw new Error(`--import is not a directory: ${source}`);

  const existing = loadManifestOrNull(root, { allowV1Upgrade: true });
  if (!existing) throw new Error(`missing ${MANIFEST_REL}; run --rehash first before importing an optional pack`);

  const existingPack = existing.optionalPacks.find((p) => p.id === packId) || null;
  const defaults = PACK_DEFAULTS[packId];
  if (!existingPack && !defaults) {
    throw new Error(`unknown optional pack "${packId}" (supported defaults: ${Object.keys(PACK_DEFAULTS).join(', ')})`);
  }

  const includedSkills = [...(existingPack?.includedSkills || defaults.includedSkills)].sort(compareText);
  const includedSet = new Set(includedSkills);
  const langs = opts.lang === 'both' ? LANGS : [opts.lang];
  const sourceReal = realpathSync(source);

  const defs = {};
  for (const lang of LANGS) defs[lang] = packTreeDef(root, packId, existingPack?.trees?.[lang], lang);

  // 1. Validate source for each requested lang (filtering strictly to includedSkills, ignoring excludedSkills & plugin.json)
  const incomingByLang = {};
  for (const lang of langs) {
    const srcDir = resolvePackSourceLangDir(source, lang, langs);
    if (!srcDir || !isDirectory(srcDir)) {
      throw new Error(`--import --pack ${packId} is missing ${lang}/ source directory in ${source}`);
    }
    const destAbs = isDirectory(defs[lang].dir) ? realpathSync(defs[lang].dir) : path.resolve(defs[lang].dir);
    if (overlaps(sourceReal, destAbs)) {
      throw new Error(`--import and destination overlap: ${srcDir} -> ${defs[lang].dirRel}`);
    }

    const filteredFiles = [];
    const problems = [];
    for (const skillName of includedSkills) {
      const skillSrcDir = path.join(srcDir, skillName);
      if (!isDirectory(skillSrcDir)) {
        problems.push(`missing included skill ${packId}/${lang}/${skillName} in ${srcDir}`);
        continue;
      }
      const subScan = scanTree(skillSrcDir, `${packId}/${lang}/${skillName}`);
      if (subScan.problems.length > 0) {
        problems.push(...subScan.problems);
        continue;
      }
      const hasSkillMd = subScan.files.some((f) => f.rel === 'SKILL.md');
      if (!hasSkillMd) {
        problems.push(`missing ${packId}/${lang}/${skillName}/SKILL.md in ${srcDir}`);
        continue;
      }
      for (const f of subScan.files) {
        filteredFiles.push({
          skillName,
          rel: `${skillName}/${f.rel}`,
          abs: f.abs,
          isSkillMd: f.rel === 'SKILL.md',
        });
      }
    }
    if (problems.length > 0) {
      throw new Error(`pack ${packId} (${lang}) source is not importable:\n  ${indent(problems)}`);
    }
    incomingByLang[lang] = filteredFiles;
  }

  // 2. Write filtered files + deterministic thin overlay, pruning excluded/stale files and plugin.json
  for (const lang of langs) {
    const destDir = defs[lang].dir;
    mkdirSync(destDir, { recursive: true });
    const prevScan = scanTree(destDir, `pack:${packId}/${lang}`);
    if (prevScan.problems.length > 0) {
      throw new Error(`destination tree pack:${packId}/${lang} is not plain:\n  ${indent(prevScan.problems)}`);
    }

    const incoming = incomingByLang[lang];
    const wanted = new Set(incoming.map((f) => f.rel));
    let copied = 0;
    let removed = 0;

    for (const item of incoming) {
      if (!includedSet.has(item.skillName)) continue;
      const target = path.join(destDir, item.rel);
      let nextBytes;
      if (item.isSkillMd) {
        const overlaid = applyPackOverlay(packId, item.skillName, lang, readFileSync(item.abs, 'utf8'));
        nextBytes = Buffer.from(overlaid, 'utf8');
      } else {
        nextBytes = readFileSync(item.abs);
      }
      if (isRegularFile(target) && readFileSync(target).equals(nextBytes)) continue;
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, nextBytes);
      copied += 1;
    }

    for (const { rel, abs } of prevScan.files) {
      if (wanted.has(rel)) continue;
      rmSync(abs);
      removed += 1;
    }
    const pruned = pruneEmptyDirs(destDir);
    console.log(
      `pack ${packId}/${lang}: ${incoming.length} files -> ${toPosix(path.relative(root, destDir))}: copied ${copied}, removed ${removed}, pruned ${pruned} empty dir(s)`,
    );
  }

  // 3. Revalidate pack on disk and update skills-source.json (core untouched)
  const { problems, entry } = scanAndValidatePack(root, packId, existingPack, {
    version: opts.version,
    commitSha: opts.commit,
  });
  if (problems.length > 0) {
    throw new Error(`pack ${packId} failed validation after import; ${MANIFEST_REL} left untouched:\n  ${indent(problems)}`);
  }

  const nextPacks = existing.optionalPacks.filter((p) => p.id !== packId);
  nextPacks.push(entry);
  nextPacks.sort((a, b) => compareText(a.id, b.id));
  const manifest = {
    schemaVersion: 2,
    updatedAt: today(),
    core: existing.core,
    optionalPacks: nextPacks,
  };
  writeManifest(root, manifest);
  console.log(`import ok: updated pack ${packId} in ${MANIFEST_REL} (version ${entry.version}@${entry.commitSha})`);
  printSummary(manifest);
  return 0;
}

function importTrees(root, opts) {
  if (opts.pack) return importOptionalPack(root, opts);

  const source = path.resolve(opts.importDir);
  if (!isDirectory(source)) throw new Error(`--import is not a directory: ${source}`);
  const langs = opts.lang === 'both' ? LANGS : [opts.lang];
  const existing = loadManifestOrNull(root, { allowV1Upgrade: true });
  const defs = {};
  for (const lang of LANGS) defs[lang] = coreTreeDef(root, existing?.core?.trees?.[lang], lang);
  const sourceReal = realpathSync(source);

  // 1. Read and validate every source tree before touching the destination.
  const incoming = {};
  for (const lang of langs) {
    const srcDir = path.join(source, defs[lang].srcName);
    if (!isDirectory(srcDir)) throw new Error(`--import is missing the ${defs[lang].srcName}/ directory: ${srcDir}`);
    const destAbs = isDirectory(defs[lang].dir) ? realpathSync(defs[lang].dir) : path.resolve(defs[lang].dir);
    if (overlaps(sourceReal, destAbs)) throw new Error(`--import and the destination overlap: ${srcDir} -> ${defs[lang].dirRel}`);
    const scan = scanTree(srcDir, lang);
    const structure = treeStructure(scan, lang, defs[lang].metaFiles);
    const problems = [...scan.problems, ...structure.problems];
    if (problems.length > 0) {
      throw new Error(`the ${defs[lang].srcName}/ source tree is not importable:\n  ${indent(problems)}`);
    }
    incoming[lang] = { scan, skillDirs: structure.skillDirs };
  }
  if (langs.length === 2) {
    const set = setProblems('core', incoming.en.skillDirs, incoming.zh.skillDirs);
    if (set.length > 0) throw new Error(`the source trees do not carry the same skill set:\n  ${indent(set)}`);
  }

  // 2. Destination trees must be plain; a tree that is not imported must also be complete, it gets hashed too.
  const dest = {};
  for (const lang of LANGS) {
    const scan = scanTree(defs[lang].dir, lang);
    if (scan.problems.length > 0) throw new Error(`destination tree ${lang}/ is not plain:\n  ${indent(scan.problems)}`);
    const structure = treeStructure(scan, lang, defs[lang].metaFiles);
    if (!langs.includes(lang) && (scan.rootMissing || structure.problems.length > 0)) {
      throw new Error(`destination tree ${lang}/ is not imported and not complete:\n  ${indent(structure.problems)}`);
    }
    dest[lang] = { scan, structure };
  }

  // 3. The manifest version mirrors skills/VERSION; --version only asserts it.
  const fromSource = langs.includes('en');
  const versionAbs = fromSource ? path.join(source, defs.en.srcName, 'VERSION') : path.join(defs.en.dir, 'VERSION');
  if (!isRegularFile(versionAbs)) throw new Error(`missing ${versionAbs}; import en first or pass --version`);
  const version = readVersion(versionAbs);
  if (opts.version && opts.version !== version) {
    throw new Error(`--version ${opts.version} but skills/VERSION ${fromSource ? 'in the source' : 'on disk'} says ${version}`);
  }

  // 4. Copy file by file into core trees ONLY (NEVER touches plugins/flowdeck/skills-packs/).
  for (const lang of langs) {
    const { scan } = incoming[lang];
    const destDir = defs[lang].dir;
    const wanted = new Set(scan.files.map((f) => f.rel));
    let copied = 0;
    let removed = 0;
    for (const { rel, abs } of scan.files) {
      const target = path.join(destDir, rel);
      if (isRegularFile(target) && readFileSync(target).equals(readFileSync(abs))) continue;
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(abs, target);
      copied += 1;
    }
    for (const { rel, abs } of dest[lang].scan.files) {
      if (wanted.has(rel)) continue;
      rmSync(abs);
      removed += 1;
    }
    const pruned = pruneEmptyDirs(destDir);
    console.log(
      `${lang}: ${scan.files.length} files -> ${toPosix(path.relative(root, destDir))}: copied ${copied}, removed ${removed}, pruned ${pruned} empty dir(s)`,
    );
  }

  // 5. Rewrite the summary from what is now on disk, preserving existing optionalPacks untouched.
  const scans = {};
  const structures = {};
  const problems = [];
  for (const lang of LANGS) {
    scans[lang] = scanTree(defs[lang].dir, lang);
    structures[lang] = treeStructure(scans[lang], lang, defs[lang].metaFiles);
    problems.push(...scans[lang].problems, ...structures[lang].problems);
  }
  if (problems.length > 0) {
    throw new Error(`the trees do not verify after the copy; ${MANIFEST_REL} left untouched:\n  ${indent(problems)}`);
  }
  const manifest = {
    schemaVersion: 2,
    updatedAt: today(),
    core: buildCoreEntry(existing?.core, defs, scans, structures, version),
    optionalPacks: existing?.optionalPacks || [],
  };
  writeManifest(root, manifest);
  console.log(`import ok: wrote ${MANIFEST_REL} (core version ${version}, updatedAt ${manifest.updatedAt})`);
  printSummary(manifest);
  for (const problem of setProblems('core', structures.en.skillDirs, structures.zh.skillDirs)) {
    console.log(`  warning: ${problem}\n  --verify fails until both trees carry the same skill set`);
  }
  const ts = checkSkillsTs(root, opts.skillsTs, structures.en.skillDirs);
  if (ts.problems.length > 0) {
    for (const problem of ts.problems) console.log(`  warning:\n    ${problem}`);
  } else {
    console.log(`  ${ts.note}`);
  }
  return 0;
}

function main() {
  const { values } = parseArgs({
    options: {
      verify: { type: 'boolean' },
      import: { type: 'string' },
      pack: { type: 'string' },
      lang: { type: 'string', default: 'both' },
      version: { type: 'string' },
      commit: { type: 'string' },
      rehash: { type: 'boolean' },
      root: { type: 'string' },
      'skills-ts': { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const modes = [values.verify, values.import, values.rehash].filter(Boolean);
  if (modes.length !== 1) {
    console.error(`skills-manifest: pass exactly one of --verify, --import <dir>, --rehash\n${USAGE}`);
    return 1;
  }
  if (!['en', 'zh', 'both'].includes(values.lang)) throw new Error(`--lang must be en, zh or both, got: ${values.lang}`);
  if (values.lang !== 'both' && !values.import) throw new Error('--lang is only valid with --import');
  if (values.pack && !values.import && !values.rehash) throw new Error('--pack is only valid with --import or --rehash');
  if (values.version && !values.import && !values.rehash) throw new Error('--version is only valid with --import or --rehash');
  if (values.commit && !values.import && !values.rehash) throw new Error('--commit is only valid with --import or --rehash');
  if (values.version && !/^\S+$/.test(values.version)) throw new Error('--version must be a single token without whitespace');
  if (values.commit && !/^\S+$/.test(values.commit)) throw new Error('--commit must be a single token without whitespace');
  const root = path.resolve(values.root || DEFAULT_ROOT);
  const opts = {
    importDir: values.import,
    pack: values.pack,
    lang: values.lang,
    version: values.version,
    commit: values.commit,
    skillsTs: values['skills-ts'],
  };
  if (values.verify) return verify(root, opts);
  if (values.import) return importTrees(root, opts);
  return rehash(root, opts);
}

try {
  process.exitCode = main();
} catch (err) {
  console.error(`skills-manifest: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}
