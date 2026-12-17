/**
 * skills-manifest.mjs — verify, import and rehash the skill trees of plugins/mattpocock-deck
 * (skills/ = English, skills-zh/ = Chinese) against packages/mattpocock-deck/skills-source.json.
 * Node built-ins only. Nothing in this script touches the network.
 *
 * Modes
 *   --verify                                            CI / release gate: trees vs skills-source.json
 *   --import <dir> [--lang en|zh|both] [--version <tag>] human-run upgrade from a reviewed local checkout
 *   --rehash [--version <tag>]                          rewrite skills-source.json after the structure checks
 *   --root <repo-root>          default: the repo root resolved from this file's own location
 *   --skills-ts <path>          override the matt-skills.ts location
 *
 * Import layout: <dir> mirrors the plugin, i.e. <dir>/skills and <dir>/skills-zh. --lang en reads only
 * <dir>/skills, --lang zh only <dir>/skills-zh, --lang both (default) both. Every source tree is scanned
 * (no symlinks, no non-regular files, legal skill names, SKILL.md, meta files) before anything is written.
 * The copy is file by file; files that upstream deleted are removed, empty directories are pruned, then
 * skills-source.json is rewritten from disk. The manifest version always mirrors skills/VERSION on disk;
 * --version is an assertion that must equal it (for --lang zh it is checked against the existing file).
 *
 * Hash definition (a later TypeScript installer must reproduce it exactly):
 *   1. List the regular files under a base directory as POSIX relative paths ("teach/agents/openai.yaml").
 *   2. Sort by that path with the default string comparison (UTF-16 code unit order; JS `sort()`).
 *   3. digest = SHA-256, updated for each file in that order with `path + "\0" + fileBytes + "\0"`
 *      where path is UTF-8 encoded, "\0" is one zero byte and fileBytes are the raw bytes on disk.
 *   4. trees.<lang>.treeSha256      covers every regular file of the tree, meta files included; base = tree dir.
 *      trees.<lang>.skills.<name>   covers only the files under that skill directory; base = the skill dir.
 *      combinedSha256                = SHA-256 of "<en treeSha256>\n<zh treeSha256>\n" (UTF-8).
 *   File modes, mtimes and empty directories are not part of any hash. skills/VERSION is compared with its
 *   trailing line terminators (\r, \n) removed.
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
const PACKAGE_REL = 'packages/mattpocock-deck';
const MANIFEST_REL = `${PACKAGE_REL}/skills-source.json`;
const DEFAULT_UPSTREAM_REPO = 'https://github.com/mattpocock/skills';
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const LANGS = ['en', 'zh'];
const TREES = {
  en: { dir: 'plugins/mattpocock-deck/skills', srcName: 'skills', metaFiles: ['LICENSE', 'README.md', 'VERSION'] },
  zh: { dir: 'plugins/mattpocock-deck/skills-zh', srcName: 'skills-zh', metaFiles: ['GLOSSARY.md', 'README.md'] },
};
// The one place SKILLS_DATA lives since S1 (the vendor/upstream tree is gone); --skills-ts overrides it.
const SKILLS_TS_REL = `${PACKAGE_REL}/src/shared/matt-skills.ts`;

const USAGE = `usage: node ${PACKAGE_REL}/scripts/skills-manifest.mjs --verify [--root <repo-root>] [--skills-ts <path>]
       node ${PACKAGE_REL}/scripts/skills-manifest.mjs --import <dir> [--lang en|zh|both] [--version <tag>] [--root <repo-root>]
       node ${PACKAGE_REL}/scripts/skills-manifest.mjs --rehash [--version <tag>] [--root <repo-root>]

<dir> mirrors the plugin: <dir>/skills and <dir>/skills-zh. Default --root: ${DEFAULT_ROOT}`;

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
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

// Walks a tree with lstat only: never follows a symlink, records every non-regular entry as a problem.
function scanTree(absDir, lang) {
  const files = [];
  const dirs = [];
  const problems = [];
  if (!isDirectory(absDir)) {
    if (lstatOrNull(absDir) !== null) problems.push(`non-regular ${lang}/ (tree root is not a directory)`);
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
        problems.push(`symlink ${lang}/${rel}`);
      } else if (st.isDirectory()) {
        dirs.push(rel);
        walk(abs, rel);
      } else if (st.isFile()) {
        files.push({ rel, abs });
      } else {
        problems.push(`non-regular ${lang}/${rel} (${fileType(st)})`);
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
function treeStructure(scan, lang, metaFiles) {
  const problems = [];
  const meta = new Set(metaFiles);
  const rels = new Set(scan.files.map((f) => f.rel));
  const skillDirs = scan.dirs.filter((d) => !d.includes('/')).sort(compareText);
  for (const name of metaFiles) {
    if (!rels.has(name)) problems.push(`missing ${lang}/${name}`);
  }
  for (const { rel } of scan.files) {
    if (!rel.includes('/') && !meta.has(rel)) problems.push(`unexpected file ${lang}/${rel} (meta files: ${metaFiles.join(', ')})`);
  }
  for (const dir of skillDirs) {
    if (!SKILL_NAME_RE.test(dir)) problems.push(`illegal name ${lang}/${dir} (must match ${SKILL_NAME_RE})`);
    if (!rels.has(`${dir}/SKILL.md`)) problems.push(`missing ${lang}/${dir}/SKILL.md`);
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
function treeDef(root, recorded, lang) {
  const dirRel = recorded && typeof recorded.dir === 'string' ? recorded.dir : TREES[lang].dir;
  const dir = path.resolve(root, dirRel);
  if (dir !== root && !dir.startsWith(`${root}${path.sep}`)) {
    throw new Error(`trees.${lang}.dir escapes the repo root: ${dirRel}`);
  }
  const metaFiles = recorded && Array.isArray(recorded.metaFiles) ? recorded.metaFiles : TREES[lang].metaFiles;
  return { lang, dir, dirRel, metaFiles: [...metaFiles], srcName: TREES[lang].srcName };
}

function manifestProblems(m) {
  const out = [];
  if (!m || typeof m !== 'object' || Array.isArray(m)) return ['not an object'];
  if (m.schemaVersion !== 1) out.push(`schemaVersion ${m.schemaVersion} (expected 1)`);
  if (typeof m.version !== 'string' || !m.version) out.push('version must be a non-empty string');
  if (!Number.isInteger(m.expectedSkillCount) || m.expectedSkillCount < 0) out.push('expectedSkillCount must be a non-negative integer');
  for (const lang of LANGS) {
    const t = m.trees && m.trees[lang];
    if (!t || typeof t !== 'object' || typeof t.dir !== 'string' || !Array.isArray(t.metaFiles) || !t.skills || typeof t.skills !== 'object') {
      out.push(`trees.${lang} is incomplete`);
    }
  }
  if (typeof m.combinedSha256 !== 'string') out.push('combinedSha256 must be a string');
  return out;
}

function loadManifestOrNull(root) {
  const abs = manifestPath(root);
  if (!isRegularFile(abs)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(abs, 'utf8'));
  } catch (err) {
    throw new Error(`${MANIFEST_REL} is not valid JSON: ${err.message}`);
  }
  const problems = manifestProblems(parsed);
  if (problems.length > 0) throw new Error(`${MANIFEST_REL} is not a schemaVersion 1 manifest: ${problems.join('; ')}`);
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

function buildManifest(existing, defs, scans, structures, version) {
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
  return {
    schemaVersion: 1,
    upstreamRepo: (existing && typeof existing.upstreamRepo === 'string' && existing.upstreamRepo) || DEFAULT_UPSTREAM_REPO,
    version,
    updatedAt: today(),
    expectedSkillCount: structures.en.skillDirs.length,
    trees,
    combinedSha256: combinedSha256(trees.en.treeSha256, trees.zh.treeSha256),
  };
}

// Drift lines: `missing <lang>/<skill>`, `extra <lang>/<skill>`, `modified <lang>/<skill>`.
function compareTree(lang, actual, recorded) {
  const problems = [];
  const recordedSkills = recorded.skills || {};
  for (const name of Object.keys(recordedSkills).sort(compareText)) {
    const want = recordedSkills[name];
    const got = actual.skills[name];
    if (!got) {
      problems.push(`missing  ${lang}/${name}`);
    } else if (got.sha256 !== want.sha256 || got.fileCount !== want.fileCount) {
      problems.push(`modified ${lang}/${name} (fileCount ${want.fileCount} -> ${got.fileCount}, sha256 ${want.sha256} -> ${got.sha256})`);
    }
  }
  for (const name of Object.keys(actual.skills)) {
    if (!(name in recordedSkills)) problems.push(`extra    ${lang}/${name}`);
  }
  if (actual.fileCount !== recorded.fileCount || actual.treeSha256 !== recorded.treeSha256) {
    problems.push(`modified ${lang}/tree (fileCount ${recorded.fileCount} -> ${actual.fileCount}, treeSha256 ${recorded.treeSha256} -> ${actual.treeSha256})`);
  }
  return problems;
}

function setProblems(enDirs, zhDirs) {
  const en = new Set(enDirs);
  const zh = new Set(zhDirs);
  const onlyEn = enDirs.filter((d) => !zh.has(d));
  const onlyZh = zhDirs.filter((d) => !en.has(d));
  if (onlyEn.length === 0 && onlyZh.length === 0) return [];
  return [
    `skill set differs between en and zh\n  only in en: ${onlyEn.join(', ') || '-'}\n  only in zh: ${onlyZh.join(', ') || '-'}`,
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

function printSummary(scans, structures, manifest) {
  for (const lang of LANGS) {
    const t = manifest.trees[lang];
    console.log(`  ${lang}: ${t.fileCount} files, ${Object.keys(t.skills).length} skills, treeSha256 ${t.treeSha256}`);
  }
  console.log(`  combinedSha256 ${manifest.combinedSha256}`);
  console.log(`  version ${manifest.version}, expectedSkillCount ${manifest.expectedSkillCount}`);
}

function verify(root, opts) {
  const manifest = loadManifest(root);
  const problems = [];
  const defs = {};
  const skillDirsByLang = {};
  for (const lang of LANGS) {
    const def = treeDef(root, manifest.trees[lang], lang);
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
    skillDirsByLang[lang] = structure.skillDirs;
    problems.push(...compareTree(lang, summarizeTree(scan, structure.skillDirs), manifest.trees[lang]));
  }
  if (skillDirsByLang.en && skillDirsByLang.zh) {
    problems.push(...setProblems(skillDirsByLang.en, skillDirsByLang.zh));
  }
  for (const lang of LANGS) {
    const dirs = skillDirsByLang[lang];
    if (dirs && dirs.length !== manifest.expectedSkillCount) {
      problems.push(`expectedSkillCount is ${manifest.expectedSkillCount} but ${lang}/ has ${dirs.length} skill directories`);
    }
  }
  problems.push(...versionProblems(defs.en, manifest.version));
  const ts = checkSkillsTs(root, opts.skillsTs, skillDirsByLang.en || Object.keys(manifest.trees.en.skills || {}));
  problems.push(...ts.problems);

  if (problems.length > 0) {
    console.log(`verify FAILED: ${problems.length} problem(s) against ${MANIFEST_REL}`);
    for (const problem of problems) console.log(`  ${problem}`);
    return 1;
  }
  const en = manifest.trees.en.treeSha256;
  const zh = manifest.trees.zh.treeSha256;
  if (manifest.combinedSha256 !== combinedSha256(en, zh)) {
    console.log(`verify FAILED: combinedSha256 does not match the two treeSha256 values (${combinedSha256(en, zh)})`);
    return 1;
  }
  console.log(`verify ok: ${MANIFEST_REL}`);
  printSummary(null, null, manifest);
  console.log(`  ${ts.note}`);
  return 0;
}

function rehash(root, opts) {
  const existing = loadManifestOrNull(root);
  const problems = [];
  const defs = {};
  const scans = {};
  const structures = {};
  for (const lang of LANGS) {
    const def = treeDef(root, existing && existing.trees[lang], lang);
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
  if (structures.en && structures.zh) problems.push(...setProblems(structures.en.skillDirs, structures.zh.skillDirs));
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
  const manifest = buildManifest(existing, defs, scans, structures, version);
  writeManifest(root, manifest);
  console.log(`rehash ok: wrote ${MANIFEST_REL} (version ${version}, from skills/VERSION)`);
  printSummary(scans, structures, manifest);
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

function importTrees(root, opts) {
  const source = path.resolve(opts.importDir);
  if (!isDirectory(source)) throw new Error(`--import is not a directory: ${source}`);
  const langs = opts.lang === 'both' ? LANGS : [opts.lang];
  const existing = loadManifestOrNull(root);
  const defs = {};
  for (const lang of LANGS) defs[lang] = treeDef(root, existing && existing.trees[lang], lang);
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
    const set = setProblems(incoming.en.skillDirs, incoming.zh.skillDirs);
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

  // 4. Copy file by file, prune what upstream deleted, drop empty directories.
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

  // 5. Rewrite the summary from what is now on disk.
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
  const manifest = buildManifest(existing, defs, scans, structures, version);
  writeManifest(root, manifest);
  console.log(`import ok: wrote ${MANIFEST_REL} (version ${version}, updatedAt ${manifest.updatedAt})`);
  printSummary(scans, structures, manifest);
  for (const problem of setProblems(structures.en.skillDirs, structures.zh.skillDirs)) {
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
      lang: { type: 'string', default: 'both' },
      version: { type: 'string' },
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
  if (values.version && !values.import && !values.rehash) throw new Error('--version is only valid with --import or --rehash');
  if (values.version && !/^\S+$/.test(values.version)) throw new Error('--version must be a single token without whitespace');
  const root = path.resolve(values.root || DEFAULT_ROOT);
  const opts = { importDir: values.import, lang: values.lang, version: values.version, skillsTs: values['skills-ts'] };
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
