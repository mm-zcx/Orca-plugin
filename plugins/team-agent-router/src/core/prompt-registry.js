import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  atomicWriteBuffer,
  atomicWriteJson,
  atomicWriteText,
  enqueueFileTx,
  readTextWithRetry,
} from './atomic-fs.js';
import {
  DEFAULT_CONFIG,
  isReservedSourceNamespace,
  loadConfig,
  mergeConfigPatch,
  saveConfig,
} from './config.js';
import { buildRosterIndex } from './roster-index.js';
import { normalizeTrack } from './routing.js';

export const PIPELINE_REMOVED_CODE = 'PIPELINE_REMOVED';
export const PIPELINE_MIGRATION_HINT =
  '静态协作流水线已移除（ADR-0008）。请改用动态 DAG 批量编排：使用 tar_catalog_search 检索成员，并通过 tar_resolve_member 解析目标成员后按依赖并发或分波次派发（无依赖即并发，有依赖再串行）。';

export function buildPipelineRemovedError(detail = 'Static pipelines have been removed') {
  return {
    ok: false,
    statusCode: 400,
    code: PIPELINE_REMOVED_CODE,
    error: detail,
    migrationHint: PIPELINE_MIGRATION_HINT,
  };
}

export const DEFAULT_SCAN_CONCURRENCY = 16;

export async function mapWithConcurrency(items, concurrency = DEFAULT_SCAN_CONCURRENCY, fn) {
  const list = Array.isArray(items) ? items : [...items];
  if (list.length === 0) return [];
  const limit = Math.max(1, Math.min(Number.isInteger(concurrency) && concurrency > 0 ? concurrency : DEFAULT_SCAN_CONCURRENCY, list.length));
  const results = new Array(list.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= list.length) break;
      results[idx] = await fn(list[idx], idx);
    }
  }

  const workers = Array.from({ length: limit }, () => worker());
  await Promise.all(workers);
  return results;
}

export const DEFAULT_PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_BUILTIN_DIR = path.join(DEFAULT_PACKAGE_DIR, 'prompts', 'default');
export const LINK_COOLDOWN_TTL_MS = 2000;
export const NON_DIVISION_DIRS = Object.freeze(new Set([
  'integrations', 'scripts', 'examples', 'strategy', 'assets', 'evals', '.github', 'node_modules',
]));

const REPO_DOC_FILES = new Set([
  'readme.md', 'changelog.md', 'contributing.md', 'license.md',
  'catalog.md', 'agent-list.md', 'upstream.md', 'upstream-audit.md',
  'search-growth-stack.md', 'security.md',
]);

const VALID_WORKSPACES = new Set(['inherit', 'share', 'branch']);
const VALID_TRACKS = new Set(['deep', 'balanced', 'execution']);
const VALID_COMPLEXITIES = new Set(['light', 'standard', 'heavy']);
const MAX_ZIP_ENTRY_BYTES = 10 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 50 * 1024 * 1024;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]{1,128}$/;

function isSafeSegment(value) {
  return typeof value === 'string' && SAFE_SEGMENT_RE.test(value) && value !== '.' && value !== '..';
}

function normalizePathKey(targetPath) {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathInside(childPath, parentDir) {
  if (!childPath || !parentDir) return false;
  const child = normalizePathKey(childPath);
  const parent = normalizePathKey(parentDir);
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function unquote(value) {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

export function parseFrontmatter(text) {
  const src = String(text ?? '');
  const clean = src.charCodeAt(0) === 0xfeff ? src.slice(1) : src;
  const firstNl = clean.indexOf('\n');
  const firstLine = (firstNl >= 0 ? clean.slice(0, firstNl) : clean).replace(/\r$/, '').trim();
  if (firstLine !== '---' || firstNl < 0) return null;

  const fmLines = [];
  let lineStart = firstNl + 1;
  let endBodyOffset = -1;
  let bodyStartLine = 2;

  while (lineStart <= clean.length) {
    const nl = clean.indexOf('\n', lineStart);
    const rawLine = nl >= 0 ? clean.slice(lineStart, nl) : clean.slice(lineStart);
    const trimmed = rawLine.replace(/\r$/, '').trim();
    bodyStartLine += 1;
    if (trimmed === '---') {
      endBodyOffset = nl >= 0 ? nl + 1 : clean.length;
      break;
    }
    fmLines.push(rawLine);
    if (nl < 0) break;
    lineStart = nl + 1;
  }

  if (endBodyOffset < 0) return null;

  const data = {};
  let currentKey = null;

  for (let i = 0; i < fmLines.length; i += 1) {
    const raw = fmLines[i].replace(/\r$/, '');
    const trimmed = raw.trim();
    if (!trimmed) continue;

    const indented = /^\s/.test(raw);
    const top = indented ? null : /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/.exec(trimmed);
    if (top) {
      currentKey = top[1];
      data[currentKey] = top[2] === undefined ? '' : unquote(top[2].trim());
      continue;
    }

    if (currentKey === null) continue;

    const item = /^-\s+(.*)$/.exec(trimmed);
    if (indented && item) {
      if (!Array.isArray(data[currentKey])) {
        data[currentKey] = data[currentKey] === '' ? [] : [data[currentKey]];
      }
      const sub = /^([A-Za-z_][\w-]*):\s+(.*)$/.exec(item[1]);
      if (sub) data[currentKey].push({ [sub[1]]: unquote(sub[2].trim()) });
      else data[currentKey].push(unquote(item[1].trim()));
      continue;
    }

    if (indented) {
      const sub = /^([A-Za-z_][\w-]*):\s+(.*)$/.exec(trimmed);
      const last = Array.isArray(data[currentKey]) ? data[currentKey][data[currentKey].length - 1] : null;
      if (sub && last && typeof last === 'object') {
        last[sub[1]] = unquote(sub[2].trim());
        continue;
      }
      if (typeof data[currentKey] === 'string') {
        data[currentKey] = data[currentKey] ? `${data[currentKey]} ${trimmed}` : trimmed;
      }
    }
  }

  return {
    data,
    body: clean.slice(endBodyOffset),
    bodyStartLine,
  };
}

function parseOptionalBool(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const low = val.trim().toLowerCase();
    if (low === 'true') return true;
    if (low === 'false') return false;
  }
  return null;
}

/**
 * Extract and normalize responsibility track with precedence:
 * track > routingTrack (routing_track / routing-track) > responsibility.
 */
function extractNormalizedTrack(source) {
  if (!source || typeof source !== 'object') return null;
  const candidates = [
    source.track,
    source.routingTrack,
    source.routing_track,
    source['routing-track'],
    source.responsibility,
  ];
  for (const raw of candidates) {
    const norm = normalizeTrack(raw);
    if (norm && VALID_TRACKS.has(norm)) {
      return norm;
    }
  }
  return null;
}

function slugifySegment(raw, fallbackPrefix, hashInput) {
  const input = String(raw ?? '').trim();
  const ascii = input
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');

  if (/[^\x00-\x7F]/.test(input) || !ascii) {
    const shortHash = crypto.createHash('sha256').update(String(hashInput || input)).digest('hex').slice(0, 6);
    return ascii ? `${ascii}-${shortHash}` : `${fallbackPrefix}-${shortHash}`;
  }
  return ascii;
}

export function deriveMemberKey({
  relPath = '',
  defaultNamespace = 'custom',
  explicitNamespace = '',
  explicitSlug = '',
} = {}) {
  const cleanRel = String(relPath).replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = cleanRel.split('/').filter(Boolean);
  const stemFromRel = parts.length > 0 ? parts[parts.length - 1].replace(/\.md$/i, '') : '';

  let rawNs;
  let rawSlug;
  if (parts.length >= 2) {
    rawNs = explicitNamespace || parts[0];
    rawSlug = explicitSlug || parts.slice(1).join('-').replace(/\.md$/i, '');
  } else {
    rawNs = explicitNamespace || defaultNamespace || 'custom';
    rawSlug = explicitSlug || stemFromRel || 'agent';
  }

  const namespace = slugifySegment(rawNs, 'ns', rawNs);
  const slug = slugifySegment(rawSlug, 'agent', cleanRel || `${rawNs}/${rawSlug}`);
  return {
    namespace,
    slug,
    key: `${namespace}/${slug}`,
  };
}

function extractFirstHeading(body) {
  const match = /^\s*#\s+(.+?)\s*$/m.exec(body);
  return match ? match[1].trim() : '';
}

function extractFirstParagraph(body, maxChars = 120) {
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n');
  const paraLines = [];
  let inCode = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    if (!trimmed) {
      if (paraLines.length > 0) break;
      continue;
    }
    if (trimmed.startsWith('#') || trimmed === '---') {
      if (paraLines.length > 0) break;
      continue;
    }
    paraLines.push(trimmed);
  }

  const joined = paraLines
    .join(' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!joined) return '';
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars - 3)}...`;
}

function buildEntryFromMarkdown(text, {
  relPath,
  personaPath = null,
  origin,
  sourceId,
  defaultNamespace = 'custom',
  explicitNamespace = '',
  explicitSlug = '',
} = {}) {
  const fm = parseFrontmatter(text);
  const body = fm ? fm.body : String(text ?? '').replace(/^\uFEFF/, '');
  const data = fm?.data ?? {};

  const { namespace, slug, key } = deriveMemberKey({
    relPath,
    defaultNamespace,
    explicitNamespace,
    explicitSlug,
  });

  const stem = path.posix.basename(String(relPath).replace(/\\/g, '/'), '.md');
  const rawName = typeof data.name === 'string' ? data.name.trim() : '';
  const name = rawName || extractFirstHeading(body) || stem || slug;

  const rawDesc = typeof data.description === 'string' ? data.description.trim() : '';
  const description = rawDesc || extractFirstParagraph(body, 120) || name;

  const whenRaw = data.whenToUse ?? data.when_to_use ?? data['when-to-use'];
  const whenToUse = typeof whenRaw === 'string' && whenRaw.trim() ? whenRaw.trim() : null;

  const writeTools = parseOptionalBool(data.writeTools);
  const implementation = parseOptionalBool(data.implementation);
  const wsRaw = typeof data.workspace === 'string' ? data.workspace.trim() : '';
  const workspace = VALID_WORKSPACES.has(wsRaw) ? wsRaw : null;
  const track = extractNormalizedTrack(data);
  const compRaw = typeof data.defaultComplexity === 'string' ? data.defaultComplexity.trim() : '';
  const defaultComplexity = VALID_COMPLEXITIES.has(compRaw) ? compRaw : null;

  return {
    entry: {
      key,
      namespace,
      division: namespace,
      slug,
      name,
      description,
      whenToUse,
      writeTools,
      implementation,
      workspace,
      track,
      defaultComplexity,
      personaPath,
      bodyBytes: Buffer.byteLength(body, 'utf8'),
      origin,
      sourceId,
      file: `${namespace}/${slug}.md`,
    },
    body,
    hasFrontmatter: Boolean(fm),
    hasFrontmatterName: Boolean(rawName),
  };
}

function serializeAgentMarkdown(entry, body) {
  const quote = (v) => JSON.stringify(String(v ?? ''));
  const lines = [
    '---',
    `name: ${quote(entry.name)}`,
    `description: ${quote(entry.description)}`,
  ];
  if (entry.whenToUse) lines.push(`whenToUse: ${quote(entry.whenToUse)}`);
  if (entry.writeTools !== null && entry.writeTools !== undefined) lines.push(`writeTools: ${entry.writeTools}`);
  if (entry.implementation !== null && entry.implementation !== undefined) lines.push(`implementation: ${entry.implementation}`);
  if (entry.workspace) lines.push(`workspace: ${entry.workspace}`);
  if (entry.track) lines.push(`track: ${entry.track}`);
  if (entry.defaultComplexity) lines.push(`defaultComplexity: ${entry.defaultComplexity}`);
  lines.push('---');
  const cleanBody = String(body ?? '').replace(/^\uFEFF/, '').replace(/^\n+/, '');
  return `${lines.join('\n')}\n${cleanBody}`;
}

export const MAX_IMPORT_DIR_DEPTH = 6;
export const MAX_IMPORT_DIR_FILES = 500;
export const MAX_IMPORT_DIR_DIRS = 2000;

async function walkMarkdownFiles(dir, relPrefix, out, budget, depth = 0) {
  if (budget.dirs >= MAX_IMPORT_DIR_DIRS) {
    budget.limits.add('maxDirs');
    return;
  }
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  budget.dirs += 1;
  const subdirs = [];
  for (const ent of entries) {
    // Dot entries cover .git and .orca; a symlink is neither a file nor a directory to readdir, so it is never followed
    if (ent.isSymbolicLink() || ent.name.startsWith('.') || ent.name === 'node_modules') continue;
    const abs = path.join(dir, ent.name);
    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      subdirs.push({ abs, rel });
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.md')) {
      if (out.length >= MAX_IMPORT_DIR_FILES) {
        budget.limits.add('maxFiles');
        continue;
      }
      out.push({ abs, rel });
    }
  }
  if (budget.limits.size > 0 || subdirs.length === 0) return;
  if (depth + 1 > MAX_IMPORT_DIR_DEPTH) {
    budget.limits.add('maxDepth');
    return;
  }
  await mapWithConcurrency(
    subdirs,
    DEFAULT_SCAN_CONCURRENCY,
    (sub) => walkMarkdownFiles(sub.abs, sub.rel, out, budget, depth + 1),
  );
}

function scanBudgetWarnings(dirPath, limits) {
  const LABELS = {
    maxDepth: `目录层级超过 ${MAX_IMPORT_DIR_DEPTH} 层`,
    maxFiles: `Markdown 文件超过 ${MAX_IMPORT_DIR_FILES} 个`,
    maxDirs: `子目录超过 ${MAX_IMPORT_DIR_DIRS} 个`,
  };
  const hit = [...limits].filter((key) => LABELS[key]);
  if (hit.length === 0) return [];
  return [{
    path: dirPath,
    field: 'walk',
    code: 'IMPORT_DIR_TRUNCATED',
    message: `目录导入已截断：${hit.map((key) => LABELS[key]).join('、')}，更深层级或其余文件未被导入，请改为导入更小的子目录。`,
  }];
}

async function computeShallowFingerprint(dirPath) {
  try {
    const rootStat = await fs.stat(dirPath);
    if (!rootStat.isDirectory()) return `not-dir:${rootStat.mtimeMs}`;
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const statTargets = entries.filter(
      (ent) => !ent.name.startsWith('.') && ent.name !== 'node_modules' && (ent.isDirectory() || ent.isFile()),
    );
    const statParts = await mapWithConcurrency(statTargets, DEFAULT_SCAN_CONCURRENCY, async (ent) => {
      try {
        const st = await fs.stat(path.join(dirPath, ent.name));
        return `${ent.name}:${st.mtimeMs}:${st.size}`;
      } catch {
        return `${ent.name}:err`;
      }
    });
    return [`root:${rootStat.mtimeMs}`, ...statParts].join('|');
  } catch (err) {
    return `missing:${err?.code || 'err'}`;
  }
}

export function validateZipEntryPath(rawName) {
  const name = String(rawName ?? '');
  if (!name || name.includes('\0')) {
    return { safe: false, reason: `Unsafe ZIP entry name: ${JSON.stringify(name)}` };
  }
  if (name.startsWith('/') || name.startsWith('\\') || /^[A-Za-z]:/.test(name)) {
    return { safe: false, reason: `Zip-Slip path traversal detected (absolute path): "${name}"` };
  }
  const segments = name.split(/[/\\]+/);
  if (segments.some((seg) => seg === '..')) {
    return { safe: false, reason: `Zip-Slip path traversal detected (".."): "${name}"` };
  }
  const normalized = path.posix.normalize(name.replace(/\\/g, '/'));
  if (normalized.startsWith('../') || normalized === '..' || normalized.startsWith('/')) {
    return { safe: false, reason: `Zip-Slip path traversal detected: "${name}"` };
  }
  return { safe: true, posixPath: normalized };
}

export function parseZipArchive(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('Invalid ZIP archive: buffer too small');
  }

  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: End of Central Directory not found');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('Invalid ZIP archive: Central Directory out of bounds');
  }

  const entries = [];
  let pos = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > eocdOffset || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: malformed Central Directory header');
    }

    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc32 = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOff = buf.readUInt32LE(pos + 42);

    const nameEnd = pos + 46 + nameLen;
    if (nameEnd > eocdOffset) {
      throw new Error('Invalid ZIP archive: Central Directory entry exceeds bounds');
    }
    const rawName = buf.subarray(pos + 46, nameEnd).toString((flags & 0x0800) ? 'utf8' : 'latin1');
    pos = nameEnd + extraLen + commentLen;

    const pathCheck = validateZipEntryPath(rawName);
    if (!pathCheck.safe) {
      throw new Error(pathCheck.reason);
    }

    if (rawName.endsWith('/') || rawName.endsWith('\\')) {
      continue; // directory entry
    }

    const remainingTotalBytes = Math.max(0, MAX_ZIP_TOTAL_BYTES - totalUncompressed);
    if (uncompSize > MAX_ZIP_ENTRY_BYTES || uncompSize > remainingTotalBytes) {
      throw new Error(`ZIP entry exceeds maximum allowed uncompressed size: "${rawName}"`);
    }
    const maxOutputLength = Math.max(1, Math.min(MAX_ZIP_ENTRY_BYTES, remainingTotalBytes));

    if (localHeaderOff + 30 > buf.length || buf.readUInt32LE(localHeaderOff) !== 0x04034b50) {
      throw new Error(`Invalid ZIP archive: malformed Local File Header for "${rawName}"`);
    }

    const lhNameLen = buf.readUInt16LE(localHeaderOff + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOff + 28);
    const dataStart = localHeaderOff + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) {
      throw new Error(`Invalid ZIP archive: compressed data out of bounds for "${rawName}"`);
    }

    const compSlice = buf.subarray(dataStart, dataEnd);
    let rawBuf;
    if (method === 0) {
      if (compSlice.length > MAX_ZIP_ENTRY_BYTES || totalUncompressed + compSlice.length > MAX_ZIP_TOTAL_BYTES) {
        throw new Error(`ZIP entry exceeds maximum allowed uncompressed size: "${rawName}"`);
      }
      rawBuf = Buffer.from(compSlice);
    } else if (method === 8) {
      try {
        rawBuf = zlib.inflateRawSync(compSlice, { maxOutputLength });
      } catch (err) {
        if (err?.code === 'ERR_BUFFER_TOO_LARGE') {
          throw new Error(`ZIP entry exceeds maximum allowed uncompressed size: "${rawName}"`);
        }
        throw err;
      }
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for "${rawName}"`);
    }

    if (rawBuf.length > MAX_ZIP_ENTRY_BYTES || totalUncompressed + rawBuf.length > MAX_ZIP_TOTAL_BYTES) {
      throw new Error(`ZIP entry exceeds maximum allowed uncompressed size: "${rawName}"`);
    }

    const actualCrc = zlib.crc32(rawBuf) >>> 0;
    if (actualCrc !== (crc32 >>> 0)) {
      throw new Error(`ZIP CRC32 mismatch for "${rawName}"`);
    }

    totalUncompressed += rawBuf.length;
    entries.push({
      relPath: pathCheck.posixPath,
      buffer: rawBuf,
    });
  }

  return entries;
}

export function buildZipArchive(entries = []) {
  const list = Array.isArray(entries) ? entries : [...entries];
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of list) {
    const rawRel = entry?.relPath ?? entry?.name ?? '';
    const pathCheck = validateZipEntryPath(rawRel);
    if (!pathCheck.safe) {
      throw new Error(pathCheck.reason);
    }
    const posixRel = pathCheck.posixPath;
    if (!posixRel || posixRel === '.' || posixRel.endsWith('/')) {
      throw new Error(`Unsafe ZIP entry name: ${JSON.stringify(rawRel)}`);
    }

    const nameBuf = Buffer.from(posixRel, 'utf8');
    const rawBuf = Buffer.isBuffer(entry?.data)
      ? entry.data
      : Buffer.isBuffer(entry?.buffer)
        ? entry.buffer
        : Buffer.from(String(entry?.data ?? entry?.content ?? ''), 'utf8');
    const method = entry?.method === 0 ? 0 : 8;
    const compBuf = method === 8 ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const crc = zlib.crc32(rawBuf) >>> 0;

    // Local File Header (30 bytes + UTF-8 filename)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compBuf);

    // Central Directory Header (46 bytes + UTF-8 filename)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(centralParts.length / 2, 8);
  eocd.writeUInt16LE(centralParts.length / 2, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

async function parseZipBufferToItems(buf, { origin, sourceId, targetNamespace = 'custom' } = {}) {
  const zipEntries = parseZipArchive(buf);
  const items = [];
  const errors = [];
  const seenKeys = new Set();

  const jsonPacks = zipEntries.filter((e) => e.relPath.toLowerCase().endsWith('.tar-pack.json'));
  if (jsonPacks.length > 0) {
    for (const jp of jsonPacks) {
      try {
        const parsedJson = JSON.parse(jp.buffer.toString('utf8').replace(/^\uFEFF/, ''));
        const res = await parseJsonPack(parsedJson, {
          origin,
          sourceId,
          defaultNamespace: targetNamespace,
        });
        for (const it of res.items) {
          if (seenKeys.has(it.entry.key)) {
            errors.push({
              path: jp.relPath,
              key: it.entry.key,
              field: 'key',
              message: `Duplicate member key "${it.entry.key}" within source "${sourceId}"`,
            });
          } else {
            seenKeys.add(it.entry.key);
            items.push(it);
          }
        }
        errors.push(...res.errors);
      } catch (err) {
        errors.push({ path: jp.relPath, field: 'json', message: `Invalid JSON in zip: ${err.message}` });
      }
    }
    return { items, errors };
  }

  for (const ze of zipEntries) {
    // Non-markdown files (including legacy pipelines.json / pipelines/*.json) are silently ignored.
    if (!ze.relPath.toLowerCase().endsWith('.md')) continue;
    const text = ze.buffer.toString('utf8');
    const parsed = buildEntryFromMarkdown(text, {
      relPath: ze.relPath,
      origin,
      sourceId,
      defaultNamespace: targetNamespace,
    });
    if (shouldSkipDirectoryMarkdown(ze.relPath, parsed)) continue;
    if (seenKeys.has(parsed.entry.key)) {
      errors.push({
        path: ze.relPath,
        key: parsed.entry.key,
        field: 'key',
        message: `Duplicate member key "${parsed.entry.key}" within source "${sourceId}"`,
      });
      continue;
    }
    seenKeys.add(parsed.entry.key);
    items.push({ entry: parsed.entry, body: parsed.body });
  }
  return { items, errors };
}

function shouldSkipDirectoryMarkdown(relPath, parsedResult) {
  const posixRel = relPath.replace(/\\/g, '/');
  const parts = posixRel.split('/').filter(Boolean);
  if (parts.length >= 2 && NON_DIVISION_DIRS.has(parts[0])) {
    return true;
  }
  if (parts.length === 1 && REPO_DOC_FILES.has(parts[0].toLowerCase()) && !parsedResult.hasFrontmatterName) {
    return true;
  }
  return false;
}

async function parseJsonPack(data, { baseDir = null, origin, sourceId, defaultNamespace = 'custom' } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.agents)) {
    return {
      items: [],
      errors: [{ path: sourceId, field: 'agents', message: 'Pack JSON must be an object containing an agents array' }],
    };
  }

  const errors = [];
  const items = [];
  const seenKeys = new Set();

  for (let i = 0; i < data.agents.length; i += 1) {
    const row = data.agents[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      errors.push({ path: `${sourceId}[${i}]`, field: 'agents', message: 'Agent entry must be an object' });
      continue;
    }

    let body = typeof row.body === 'string' ? row.body : null;
    if (body === null && baseDir && typeof row.file === 'string') {
      const resolvedBaseDir = path.resolve(baseDir);
      const snapshotRel = typeof data?.meta?.snapshot?.dir === 'string'
        ? data.meta.snapshot.dir.trim().replace(/\\/g, '/')
        : '';
      const rawFile = row.file.trim().replace(/\\/g, '/');
      const candidatePaths = [];
      let traversalError = null;

      if (
        !rawFile
        || rawFile.includes('\0')
        || path.isAbsolute(rawFile)
        || rawFile.startsWith('/')
        || /^[A-Za-z]:/.test(rawFile)
      ) {
        traversalError = `Unsafe pack entry file path "${row.file}"`;
      } else {
        if (snapshotRel) {
          if (
            snapshotRel.includes('\0')
            || path.isAbsolute(snapshotRel)
            || snapshotRel.startsWith('/')
            || /^[A-Za-z]:/.test(snapshotRel)
          ) {
            traversalError = `Unsafe pack snapshot dir "${snapshotRel}"`;
          } else {
            const resolvedSnapshotDir = path.resolve(resolvedBaseDir, snapshotRel);
            const candWithSnap = path.resolve(resolvedSnapshotDir, rawFile);
            if (
              !isPathInside(resolvedSnapshotDir, resolvedBaseDir)
              || !isPathInside(candWithSnap, resolvedBaseDir)
              || !isPathInside(candWithSnap, resolvedSnapshotDir)
            ) {
              traversalError = `Path traversal detected in pack entry file "${row.file}"`;
            } else {
              candidatePaths.push(candWithSnap);
            }
          }
        }
        const candDirect = path.resolve(resolvedBaseDir, rawFile);
        if (!isPathInside(candDirect, resolvedBaseDir)) {
          traversalError = `Path traversal detected in pack entry file "${row.file}"`;
        } else if (!traversalError) {
          candidatePaths.push(candDirect);
        }
      }

      if (traversalError) {
        errors.push({
          path: `${sourceId}[${i}]`,
          field: 'file',
          message: traversalError,
        });
        continue;
      }

      for (const cand of candidatePaths) {
        try {
          const text = await fs.readFile(cand, 'utf8');
          const fm = parseFrontmatter(text);
          body = fm ? fm.body : text;
          break;
        } catch {
          // try next candidate
        }
      }
    }

    if (body === null) {
      errors.push({
        path: `${sourceId}[${i}]`,
        field: 'body',
        message: `Agent entry "${row.key || row.slug || i}" is missing body content`,
      });
      continue;
    }

    const explicitNs = typeof row.namespace === 'string' && row.namespace.trim()
      ? row.namespace.trim()
      : (typeof row.division === 'string' && row.division.trim() ? row.division.trim() : '');
    const explicitSlug = typeof row.slug === 'string' && row.slug.trim() ? row.slug.trim() : '';
    const relPath = typeof row.file === 'string' && row.file.trim()
      ? row.file.trim()
      : (typeof row.key === 'string' && row.key.includes('/') ? `${row.key}.md` : `${explicitSlug || `agent-${i}`}.md`);

    const { namespace, slug, key } = deriveMemberKey({
      relPath,
      defaultNamespace: data.namespace || defaultNamespace,
      explicitNamespace: explicitNs,
      explicitSlug,
    });

    if (seenKeys.has(key)) {
      errors.push({
        path: relPath,
        key,
        field: 'key',
        message: `Duplicate member key "${key}" within source "${sourceId}"`,
      });
      continue;
    }
    seenKeys.add(key);

    const name = typeof row.name === 'string' && row.name.trim()
      ? row.name.trim()
      : (extractFirstHeading(body) || slug);
    const description = typeof row.description === 'string' && row.description.trim()
      ? row.description.trim()
      : (extractFirstParagraph(body, 120) || name);

    const entry = {
      key,
      namespace,
      division: namespace,
      slug,
      name,
      description,
      whenToUse: typeof row.whenToUse === 'string' && row.whenToUse.trim() ? row.whenToUse.trim() : null,
      writeTools: parseOptionalBool(row.writeTools),
      implementation: parseOptionalBool(row.implementation),
      workspace: VALID_WORKSPACES.has(row.workspace) ? row.workspace : null,
      track: extractNormalizedTrack(row),
      defaultComplexity: VALID_COMPLEXITIES.has(row.defaultComplexity) ? row.defaultComplexity : null,
      personaPath: null,
      bodyBytes: Buffer.byteLength(body, 'utf8'),
      origin,
      sourceId,
      file: `${namespace}/${slug}.md`,
    };
    items.push({ entry, body });
  }

  // Legacy data.pipelines[] in historical packs is silently ignored (ADR-0008).
  return { items, errors };
}

async function scanDirectoryEntries(dirPath, { origin, sourceId, defaultNamespace = 'custom', explicitNamespace = '' } = {}) {
  const errors = [];
  const items = [];
  const seenKeys = new Set();
  const emptyScan = (message) => ({ items: [], errors: [{ path: dirPath, field: 'path', message }], warnings: [] });

  let resolved;
  try {
    const st = await fs.stat(dirPath);
    if (!st.isDirectory()) {
      return emptyScan(`Not a directory: ${dirPath}`);
    }
    resolved = path.resolve(dirPath);
  } catch (err) {
    return emptyScan(`Directory not accessible: ${err.message}`);
  }

  const budget = { dirs: 0, limits: new Set() };
  const files = [];
  await walkMarkdownFiles(resolved, '', files, budget);
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const readResults = await mapWithConcurrency(files, DEFAULT_SCAN_CONCURRENCY, async ({ abs, rel }) => {
    try {
      const text = await fs.readFile(abs, 'utf8');
      return { abs, rel, text, error: null };
    } catch (err) {
      return { abs, rel, text: null, error: err };
    }
  });

  for (const res of readResults) {
    if (res.error) {
      errors.push({ path: res.abs, field: 'file', message: `Cannot read file: ${res.error.message}` });
      continue;
    }

    const parsed = buildEntryFromMarkdown(res.text, {
      relPath: res.rel,
      personaPath: res.abs,
      origin,
      sourceId,
      defaultNamespace,
      explicitNamespace,
    });

    if (shouldSkipDirectoryMarkdown(res.rel, parsed)) {
      continue;
    }

    if (seenKeys.has(parsed.entry.key)) {
      errors.push({
        path: res.rel,
        key: parsed.entry.key,
        field: 'key',
        message: `Duplicate member key "${parsed.entry.key}" within source "${sourceId}"`,
      });
      continue;
    }
    seenKeys.add(parsed.entry.key);
    items.push({ entry: parsed.entry, body: parsed.body });
  }

  return { items, errors, warnings: scanBudgetWarnings(resolved, budget.limits) };
}

async function parseImportSource({
  inputPath = '',
  inputPaths = [],
  namespace = 'custom',
  sourceId = 'import',
  origin = 'snapshot',
} = {}) {
  const targetNamespace = String(namespace || 'custom').trim() || 'custom';

  if (Array.isArray(inputPaths) && inputPaths.length > 0) {
    const items = [];
    const errors = [];
    const seenKeys = new Set();

    const readResults = await mapWithConcurrency(inputPaths, DEFAULT_SCAN_CONCURRENCY, async (filePath) => {
      try {
        const text = await fs.readFile(filePath, 'utf8');
        return { filePath, text, error: null };
      } catch (err) {
        return { filePath, text: null, error: err };
      }
    });

    for (const res of readResults) {
      if (res.error) {
        errors.push({ path: res.filePath, field: 'paths', message: `Cannot read markdown file: ${res.error.message}` });
        continue;
      }
      const relPath = path.basename(res.filePath);
      const parsed = buildEntryFromMarkdown(res.text, {
        relPath,
        personaPath: path.resolve(res.filePath),
        origin,
        sourceId,
        defaultNamespace: targetNamespace,
        explicitNamespace: targetNamespace,
      });
      if (seenKeys.has(parsed.entry.key)) {
        errors.push({
          path: res.filePath,
          key: parsed.entry.key,
          field: 'key',
          message: `Duplicate member key "${parsed.entry.key}" within source "${sourceId}"`,
        });
        continue;
      }
      seenKeys.add(parsed.entry.key);
      items.push({ entry: parsed.entry, body: parsed.body });
    }
    return { inputType: 'markdown-files', items, errors };
  }

  if (!inputPath || typeof inputPath !== 'string') {
    return {
      inputType: 'unknown',
      items: [],
      errors: [{ path: '', field: 'path', message: 'Import requires a path or paths array' }],
    };
  }

  let stat;
  try {
    stat = await fs.stat(inputPath);
  } catch (err) {
    return {
      inputType: 'unknown',
      items: [],
      errors: [{ path: inputPath, field: 'path', message: `Path not accessible: ${err.message}` }],
    };
  }

  if (stat.isDirectory()) {
    const res = await scanDirectoryEntries(inputPath, {
      origin,
      sourceId,
      defaultNamespace: targetNamespace,
      explicitNamespace: '',
    });
    // Note: if flat files exist, explicitNamespace shouldn't override subdirectories unless directory is flat
    return { inputType: 'directory', ...res };
  }

  const lower = inputPath.toLowerCase();
  if (lower.endsWith('.zip')) {
    try {
      const buf = await fs.readFile(inputPath);
      const res = await parseZipBufferToItems(buf, { origin, sourceId, targetNamespace });
      return { inputType: 'zip', ...res };
    } catch (err) {
      return {
        inputType: 'zip',
        items: [],
        errors: [{ path: inputPath, field: 'zip', message: err.message }],
      };
    }
  }

  if (lower.endsWith('.json')) {
    try {
      const raw = await fs.readFile(inputPath, 'utf8');
      const parsedJson = JSON.parse(raw.replace(/^\uFEFF/, ''));
      const res = await parseJsonPack(parsedJson, {
        baseDir: path.dirname(path.resolve(inputPath)),
        origin,
        sourceId,
        defaultNamespace: targetNamespace,
      });
      return { inputType: 'json-pack', ...res };
    } catch (err) {
      return {
        inputType: 'json-pack',
        items: [],
        errors: [{ path: inputPath, field: 'json', message: `Invalid pack JSON: ${err.message}` }],
      };
    }
  }

  if (lower.endsWith('.md')) {
    try {
      const text = await fs.readFile(inputPath, 'utf8');
      const parsed = buildEntryFromMarkdown(text, {
        relPath: path.basename(inputPath),
        personaPath: path.resolve(inputPath),
        origin,
        sourceId,
        defaultNamespace: targetNamespace,
        explicitNamespace: targetNamespace,
      });
      return {
        inputType: 'markdown-file',
        items: [{ entry: parsed.entry, body: parsed.body }],
        errors: [],
      };
    } catch (err) {
      return {
        inputType: 'markdown-file',
        items: [],
        errors: [{ path: inputPath, field: 'file', message: `Cannot read markdown file: ${err.message}` }],
      };
    }
  }

  return {
    inputType: 'unknown',
    items: [],
    errors: [{ path: inputPath, field: 'path', message: `Unsupported import file type: ${path.basename(inputPath)}` }],
  };
}

function buildDivisionsFromMap(agentsMap) {
  const byDiv = new Map();
  for (const entry of agentsMap.values()) {
    if (!byDiv.has(entry.division)) byDiv.set(entry.division, []);
    byDiv.get(entry.division).push(entry);
  }
  const divisions = [];
  for (const name of [...byDiv.keys()].sort()) {
    const list = byDiv.get(name);
    list.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    divisions.push({
      name,
      label: name === 'builtin' ? '系统默认兜底' : name,
      labelEn: name === 'builtin' ? 'Built-in Fallback' : null,
      tagline: null,
      count: list.length,
      agents: list,
    });
  }
  return divisions;
}

function deriveSourceId(rawId, existingIds, fallbackBase = 'pack') {
  const cleaned = String(rawId || fallbackBase)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '') || fallbackBase;
  let candidate = cleaned;
  let n = 2;
  while (existingIds.has(candidate)) {
    candidate = `${cleaned}-${n}`;
    n += 1;
  }
  return candidate;
}

export function createPromptRegistry({
  builtinDir = DEFAULT_BUILTIN_DIR,
  dataDir = null,
  configProvider = null,
  clock = () => Date.now(),
} = {}) {
  const nowMs = () => (typeof clock === 'function' ? clock() : clock.now());

  const registryFilePath = dataDir ? path.join(dataDir, 'prompts', 'registry.json') : null;
  const packsRootDir = dataDir ? path.join(dataDir, 'prompts', 'packs') : null;
  const overridesDir = dataDir ? path.join(dataDir, 'prompts', 'overrides') : null;

  let builtinCache = null;
  let registryStatCache = null; // { mtimeMs, size, data }
  let registryAbsentAt = null;
  let internalConfigCache = null; // { config, checkedAt }
  const linkCache = new Map(); // dirPath -> { fingerprint, checkedAt, items, errors }
  let overridesCache = null; // { fingerprint, checkedAt, items, errors }
  const workspaceCache = new Map(); // wsPromptsDir -> { fingerprint, checkedAt, items, errors }
  const rosterCache = new Map(); // wsKey -> { ... }

  async function getConfig({ forceRefresh = false } = {}) {
    if (typeof configProvider === 'function') {
      return (await configProvider()) ?? DEFAULT_CONFIG;
    }
    if (configProvider && typeof configProvider.getConfig === 'function') {
      return (await configProvider.getConfig()) ?? DEFAULT_CONFIG;
    }
    if (configProvider && typeof configProvider === 'object' && !Array.isArray(configProvider)) {
      return configProvider;
    }
    if (!dataDir) {
      return DEFAULT_CONFIG;
    }
    const now = nowMs();
    if (!forceRefresh && internalConfigCache && (now - internalConfigCache.checkedAt < LINK_COOLDOWN_TTL_MS)) {
      return internalConfigCache.config;
    }
    const loaded = await loadConfig(dataDir);
    internalConfigCache = { config: loaded.config, checkedAt: now };
    return loaded.config;
  }

  async function persistSourcesToConfig(nextSources) {
    if (!dataDir) return;
    if (configProvider && typeof configProvider.updateSources === 'function') {
      await configProvider.updateSources(nextSources);
      return;
    }
    const loaded = await loadConfig(dataDir);
    const merged = mergeConfigPatch(loaded.config, {
      prompts: {
        fallbackMode: 'always-include',
        sources: nextSources.filter((s) => !isReservedSourceNamespace(s?.namespace)),
      },
    });
    if (merged.ok) {
      const saved = await saveConfig(dataDir, merged.config);
      internalConfigCache = { config: saved.config, checkedAt: nowMs() };
    }
  }

  async function loadBuiltin({ forceRefresh = false } = {}) {
    if (builtinCache && !forceRefresh) return builtinCache;
    const res = await scanDirectoryEntries(builtinDir, {
      origin: 'builtin',
      sourceId: 'builtin',
      defaultNamespace: 'builtin',
      explicitNamespace: 'builtin',
    });
    builtinCache = res;
    return res;
  }

  async function loadRegistryJson({ forceRefresh = false } = {}) {
    if (!registryFilePath) {
      return { schemaVersion: 1, generation: 0, sources: [], snapshotIndex: {} };
    }

    let st;
    try {
      st = await fs.stat(registryFilePath);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        registryStatCache = null;
        registryAbsentAt = nowMs();
        return { schemaVersion: 1, generation: 0, sources: [], snapshotIndex: {} };
      }
      throw err;
    }

    if (
      !forceRefresh
      && registryStatCache
      && registryStatCache.mtimeMs === st.mtimeMs
      && registryStatCache.size === st.size
    ) {
      return registryStatCache.data;
    }

    const raw = await readTextWithRetry(registryFilePath);
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    const data = {
      schemaVersion: 1,
      generation: Number.isInteger(parsed?.generation) ? parsed.generation : 0,
      sources: Array.isArray(parsed?.sources) ? parsed.sources : [],
      snapshotIndex: parsed?.snapshotIndex && typeof parsed.snapshotIndex === 'object' ? parsed.snapshotIndex : {},
    };
    registryStatCache = { mtimeMs: st.mtimeMs, size: st.size, data };
    registryAbsentAt = null;
    return data;
  }

  async function writeRegistryJson(data) {
    if (!registryFilePath) return data;
    await atomicWriteJson(registryFilePath, data, { spaces: 2 });
    const st = await fs.stat(registryFilePath);
    registryStatCache = { mtimeMs: st.mtimeMs, size: st.size, data };
    registryAbsentAt = null;
    return data;
  }

  async function loadCachedDirLayer(cacheMap, dirPath, scanOpts, { forceRefresh = false } = {}) {
    const now = nowMs();
    const cached = cacheMap.get(dirPath);
    if (!forceRefresh && cached && (now - cached.checkedAt < LINK_COOLDOWN_TTL_MS)) {
      return { items: cached.items, errors: cached.errors };
    }

    if (forceRefresh) {
      const [fp, scanned] = await Promise.all([
        computeShallowFingerprint(dirPath),
        scanDirectoryEntries(dirPath, scanOpts),
      ]);
      if (fp.startsWith('missing:')) {
        const empty = { fingerprint: fp, checkedAt: now, items: [], errors: scanOpts.ignoreMissing ? [] : [{ path: dirPath, field: 'path', message: `Directory not found: ${dirPath}` }] };
        cacheMap.set(dirPath, empty);
        return { items: empty.items, errors: empty.errors };
      }
      cacheMap.set(dirPath, {
        fingerprint: fp,
        checkedAt: now,
        items: scanned.items,
        errors: scanned.errors,
      });
      return scanned;
    }

    const fp = await computeShallowFingerprint(dirPath);
    if (cached && cached.fingerprint === fp) {
      cached.checkedAt = now;
      return { items: cached.items, errors: cached.errors };
    }

    if (fp.startsWith('missing:')) {
      const empty = { fingerprint: fp, checkedAt: now, items: [], errors: scanOpts.ignoreMissing ? [] : [{ path: dirPath, field: 'path', message: `Directory not found: ${dirPath}` }] };
      cacheMap.set(dirPath, empty);
      return { items: empty.items, errors: empty.errors };
    }

    const scanned = await scanDirectoryEntries(dirPath, scanOpts);
    cacheMap.set(dirPath, {
      fingerprint: fp,
      checkedAt: now,
      items: scanned.items,
      errors: scanned.errors,
    });
    return scanned;
  }

  async function loadOverridesLayer({ forceRefresh = false } = {}) {
    if (!overridesDir) return { items: [], errors: [] };
    const now = nowMs();
    if (!forceRefresh && overridesCache && (now - overridesCache.checkedAt < LINK_COOLDOWN_TTL_MS)) {
      return { items: overridesCache.items, errors: overridesCache.errors };
    }

    const fp = await computeShallowFingerprint(overridesDir);
    if (!forceRefresh && overridesCache && overridesCache.fingerprint === fp) {
      overridesCache.checkedAt = now;
      return { items: overridesCache.items, errors: overridesCache.errors };
    }

    if (fp.startsWith('missing:')) {
      overridesCache = { fingerprint: fp, checkedAt: now, items: [], errors: [] };
      return { items: [], errors: [] };
    }

    const scanned = await scanDirectoryEntries(overridesDir, {
      origin: 'override',
      sourceId: 'global-overrides',
      defaultNamespace: 'custom',
    });
    overridesCache = { fingerprint: fp, checkedAt: now, items: scanned.items, errors: scanned.errors };
    return scanned;
  }

  function mergeSourceLists(configSources = [], registrySources = []) {
    const byId = new Map();
    const order = [];

    for (const src of registrySources) {
      if (src?.id) {
        byId.set(src.id, { ...src });
        order.push(src.id);
      }
    }
    for (const src of configSources) {
      if (!src?.id) continue;
      if (byId.has(src.id)) {
        byId.set(src.id, { ...byId.get(src.id), ...src });
      } else {
        byId.set(src.id, { ...src });
        order.push(src.id);
      }
    }
    return order.map((id) => byId.get(id));
  }

  async function resolveActiveRoster({ workspace = '', forceRefresh = false } = {}) {
    const [cfg, reg, builtinRes] = await Promise.all([
      getConfig({ forceRefresh }),
      loadRegistryJson({ forceRefresh }),
      loadBuiltin({ forceRefresh }),
    ]);

    const errors = [...builtinRes.errors];
    const fallbackMode = 'always-include';
    const effectiveSources = mergeSourceLists(cfg?.prompts?.sources ?? [], reg.sources ?? []);
    const sourcesSig = effectiveSources
      .map((s) => `${s.id}:${s.mode}:${s.enabled !== false}:${s.path || ''}:${s.namespace || ''}:${s.snapshotDir || ''}`)
      .join('|');

    const userAgents = new Map();
    const linkItems = [];
    let hasUnindexedSnapshot = false;

    // L1: User sources in configured order (later overrides earlier)
    const adoptSourceItems = (items, sourceId) => {
      for (const it of items) {
        if (isReservedSourceNamespace(it.entry.namespace)) {
          errors.push({
            sourceId,
            field: 'namespace',
            message: `Source "${sourceId}" declares member "${it.entry.key}" under the reserved namespace "builtin"; it is skipped so it cannot replace the built-in member`,
          });
          continue;
        }
        userAgents.set(it.entry.key, it.entry);
      }
    };
    for (const src of effectiveSources) {
      if (src.enabled === false) continue;
      if (src.mode === 'snapshot') {
        const snapEntry = reg.snapshotIndex?.[src.id];
        if (snapEntry && Array.isArray(snapEntry.agents)) {
          adoptSourceItems(snapEntry.agents.map((agent) => ({ entry: agent })), src.id);
          if (Array.isArray(snapEntry.errors)) errors.push(...snapEntry.errors);
        } else if (src.snapshotDir || packsRootDir) {
          hasUnindexedSnapshot = true;
          const packDir = src.snapshotDir || path.join(packsRootDir, src.id);
          const scanned = await scanDirectoryEntries(packDir, {
            origin: 'snapshot',
            sourceId: src.id,
            defaultNamespace: src.namespace || 'custom',
          });
          adoptSourceItems(scanned.items, src.id);
          errors.push(...scanned.errors);
        }
      } else if (src.mode === 'link' && src.path) {
        const scanned = await loadCachedDirLayer(
          linkCache,
          path.resolve(src.path),
          {
            origin: 'link',
            sourceId: src.id,
            defaultNamespace: src.namespace || 'custom',
            ignoreMissing: false,
          },
          { forceRefresh },
        );
        linkItems.push(scanned.items);
        adoptSourceItems(scanned.items, src.id);
        errors.push(...scanned.errors);
      }
    }

    // L2: Global single-role overrides (legacy prompts/pipelines.json is untouched and ignored)
    const overridesRes = await loadOverridesLayer({ forceRefresh });
    for (const it of overridesRes.items) {
      userAgents.set(it.entry.key, it.entry);
    }
    errors.push(...overridesRes.errors);

    // L3: Workspace overlay (<workspace>/.tar/prompts/; legacy pipelines.json files are untouched and ignored)
    const wsKey = workspace && typeof workspace === 'string' && workspace.trim()
      ? path.resolve(workspace.trim())
      : '';
    let wsItems = null;
    if (wsKey) {
      const wsPromptsDir = path.join(wsKey, '.tar', 'prompts');
      const wsRes = await loadCachedDirLayer(
        workspaceCache,
        wsPromptsDir,
        {
          origin: 'workspace',
          sourceId: 'workspace-overlay',
          defaultNamespace: 'custom',
          ignoreMissing: true,
        },
        { forceRefresh },
      );
      wsItems = wsRes.items;
      for (const it of wsRes.items) {
        userAgents.set(it.entry.key, it.entry);
      }
      errors.push(...wsRes.errors);
    }

    const cachedRoster = !forceRefresh && !hasUnindexedSnapshot ? rosterCache.get(wsKey) : null;
    if (
      cachedRoster
      && cachedRoster.generation === reg.generation
      && cachedRoster.fallbackMode === fallbackMode
      && cachedRoster.sourcesSig === sourcesSig
      && cachedRoster.builtinItems === builtinRes.items
      && cachedRoster.overridesItems === overridesRes.items
      && cachedRoster.wsItems === wsItems
      && cachedRoster.linkItems.length === linkItems.length
      && cachedRoster.linkItems.every((itemsRef, idx) => itemsRef === linkItems[idx])
    ) {
      return cachedRoster.roster;
    }

    const activeAgents = new Map();
    for (const it of builtinRes.items) {
      activeAgents.set(it.entry.key, it.entry);
    }
    for (const [k, v] of userAgents.entries()) {
      activeAgents.set(k, v);
    }
    const activeMode = userAgents.size === 0 ? 'builtin-fallback' : 'mixed';

    const divisions = buildDivisionsFromMap(activeAgents);
    const index = buildRosterIndex(activeAgents.values());

    const roster = {
      agents: activeAgents,
      divisions,
      index,
      errors,
      activeMode,
      fallbackMode,
      generation: reg.generation,
      builtinCount: builtinRes.items.length,
      userCount: userAgents.size,
      sources: effectiveSources,
    };

    if (!hasUnindexedSnapshot) {
      rosterCache.set(wsKey, {
        generation: reg.generation,
        fallbackMode,
        sourcesSig,
        builtinItems: builtinRes.items,
        overridesItems: overridesRes.items,
        wsItems,
        linkItems,
        roster,
      });
    }

    return roster;
  }

  async function search({
    query = '',
    division = '',
    limit = 10,
    maxLimit = 50,
    workspace = '',
    kind = 'members',
    detail = 'full',
  } = {}) {
    if (typeof kind === 'string' && kind.trim().toLowerCase() === 'pipelines') {
      return buildPipelineRemovedError('Static pipelines have been removed; tar_catalog_search(kind="pipelines") is no longer supported.');
    }

    const roster = await resolveActiveRoster({ workspace });
    const cap = Number.isInteger(maxLimit) && maxLimit > 0 ? Math.min(maxLimit, 1000) : 50;
    const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, cap) : 10;
    const detailMode = typeof detail === 'string' && detail.trim().toLowerCase() === 'compact'
      ? 'compact'
      : 'full';

    const buildSnippet = (entry) => {
      const raw = String(entry.description || entry.whenToUse || '').replace(/\s+/g, ' ').trim();
      return raw.length > 80 ? `${raw.slice(0, 77)}...` : raw;
    };

    const memberRes = roster.index.search(query, { division, limit: safeLimit });
    const scores = Array.isArray(memberRes.scores) ? memberRes.scores : [];

    const formatMember = detailMode === 'compact'
      ? (entry, idx) => ({
          key: entry.key,
          name: entry.name,
          division: entry.division,
          origin: entry.origin,
          ...(scores[idx] !== undefined ? { score: scores[idx] } : {}),
          snippet: buildSnippet(entry),
        })
      : (entry) => ({
          key: entry.key,
          namespace: entry.namespace,
          division: entry.division,
          slug: entry.slug,
          name: entry.name,
          description: entry.description,
          whenToUse: entry.whenToUse,
          origin: entry.origin,
        });

    return {
      activeMode: roster.activeMode,
      generation: roster.generation,
      detail: detailMode,
      total: memberRes.total,
      members: memberRes.members.map(formatMember),
    };
  }

  async function resolvePersona(memberKey, { workspace = '' } = {}) {
    const cleanKey = String(memberKey ?? '').trim();
    if (!cleanKey) return null;

    const roster = await resolveActiveRoster({ workspace });
    let member = roster.agents.get(cleanKey) ?? null;

    // Builtin fallback roles are always resolvable directly even when activeMode === 'user'
    if (!member && cleanKey.startsWith('builtin/')) {
      const builtinRes = await loadBuiltin();
      const found = builtinRes.items.find((it) => it.entry.key === cleanKey);
      member = found?.entry ?? null;
    }

    if (!member || !member.personaPath) {
      return null;
    }

    const rawText = await fs.readFile(member.personaPath, 'utf8');
    const fm = parseFrontmatter(rawText);
    const personaMarkdown = fm ? fm.body : rawText.replace(/^\uFEFF/, '');
    return {
      member,
      personaMarkdown,
      activeMode: roster.activeMode,
    };
  }

  async function getRegistryMeta({ workspace = '' } = {}) {
    const roster = await resolveActiveRoster({ workspace });
    return {
      generation: roster.generation,
      activeMode: roster.activeMode,
      fallbackMode: roster.fallbackMode,
      sourceCount: roster.sources.length,
      activeCount: roster.agents.size,
      builtinCount: roster.builtinCount,
      userCount: roster.userCount,
      sources: roster.sources,
      errors: roster.errors,
    };
  }

  async function manageSource(params = {}) {
    const action = params.action;

    if (typeof action === 'string' && /pipeline/i.test(action)) {
      return buildPipelineRemovedError(
        `Action "${action}" has been removed because static pipelines are no longer supported.`,
      );
    }

    if (action === 'list_sources') {
      const meta = await getRegistryMeta({ workspace: params.workspace ?? '' });
      return { ok: true, ...meta };
    }

    const RESERVED_NAMESPACE_MESSAGE = 'Namespace "builtin" is reserved for the built-in members; import under another namespace';
    const reservedNamespaceError = () => ({
      ok: false,
      importedCount: 0,
      error: RESERVED_NAMESPACE_MESSAGE,
      errors: [{ field: 'namespace', message: RESERVED_NAMESPACE_MESSAGE }],
    });
    const shadowsBuiltin = (item) => isReservedSourceNamespace(item?.entry?.namespace);

    if (action === 'preview') {
      if (isReservedSourceNamespace(params.namespace)) return reservedNamespaceError();
      const parsed = await parseImportSource({
        inputPath: params.path || params.sourcePath || params.filePath || '',
        inputPaths: params.paths || params.files || [],
        namespace: params.namespace || 'custom',
        sourceId: params.sourceId || 'preview',
        origin: params.mode === 'link' ? 'link' : 'snapshot',
      });
      return {
        ok: parsed.errors.length === 0,
        inputType: parsed.inputType,
        count: parsed.items.length,
        members: parsed.items.map((it) => it.entry),
        errors: parsed.errors,
        warnings: parsed.warnings || [],
      };
    }

    if (action === 'reload') {
      builtinCache = null;
      internalConfigCache = null;
      registryStatCache = null;
      linkCache.clear();
      overridesCache = null;
      workspaceCache.clear();
      rosterCache.clear();

      if (registryFilePath) {
        return enqueueFileTx(registryFilePath, async () => {
          const reg = await loadRegistryJson({ forceRefresh: true });
          const nextGen = (reg.generation ?? 0) + 1;
          const nextReg = {
            schemaVersion: 1,
            generation: nextGen,
            updatedAt: new Date(nowMs()).toISOString(),
            sources: reg.sources ?? [],
            snapshotIndex: reg.snapshotIndex ?? {},
          };
          await writeRegistryJson(nextReg);
          const roster = await resolveActiveRoster({ workspace: params.workspace ?? '', forceRefresh: true });
          return {
            ok: roster.errors.length === 0,
            generation: nextGen,
            activeMode: roster.activeMode,
            total: roster.agents.size,
            errors: roster.errors,
          };
        });
      }

      const roster = await resolveActiveRoster({ workspace: params.workspace ?? '', forceRefresh: true });
      return {
        ok: roster.errors.length === 0,
        generation: roster.generation,
        activeMode: roster.activeMode,
        total: roster.agents.size,
        errors: roster.errors,
      };
    }

    function validateTargetSourceId(sourceId) {
      if (sourceId === 'builtin') {
        const msg = 'Cannot overwrite reserved sourceId "builtin"';
        return { ok: false, error: msg, importedCount: 0, errors: [{ field: 'sourceId', message: msg }] };
      }
      if (!isSafeSegment(sourceId)) {
        const msg = `Invalid sourceId "${sourceId}"`;
        return { ok: false, error: msg, importedCount: 0, errors: [{ field: 'sourceId', message: msg }] };
      }
      const resolvedPacksRoot = path.resolve(packsRootDir);
      const resolvedSnapshotDir = path.resolve(resolvedPacksRoot, sourceId);
      if (!isPathInside(resolvedSnapshotDir, resolvedPacksRoot) || normalizePathKey(resolvedSnapshotDir) === normalizePathKey(resolvedPacksRoot)) {
        const msg = `Unsafe snapshot path for sourceId "${sourceId}"`;
        return { ok: false, error: msg, importedCount: 0, errors: [{ field: 'sourceId', message: msg }] };
      }
      return { ok: true, resolvedSnapshotDir };
    }

    async function commitSourceRecord({
      sourceId,
      mode,
      resolvedSnapshotDir,
      inputPath = '',
      originalPath = '',
      label = '',
      namespace = '',
      enabled = true,
      parsed,
      reg,
      mergedSources,
    }) {
      const snapshotIndex = { ...(reg.snapshotIndex ?? {}) };
      let snapshotDir = null;

      if (mode === 'snapshot') {
        snapshotDir = resolvedSnapshotDir;
        await fs.rm(snapshotDir, { recursive: true, force: true });
        await fs.mkdir(snapshotDir, { recursive: true });

        const nsDirs = [...new Set(parsed.items.map(({ entry }) => path.join(snapshotDir, entry.namespace)))];
        await mapWithConcurrency(nsDirs, DEFAULT_SCAN_CONCURRENCY, (dir) => fs.mkdir(dir, { recursive: true }));

        const materializedAgents = await mapWithConcurrency(
          parsed.items,
          DEFAULT_SCAN_CONCURRENCY,
          async ({ entry, body }) => {
            const destPath = path.join(snapshotDir, entry.namespace, `${entry.slug}.md`);
            await atomicWriteText(destPath, serializeAgentMarkdown(entry, body));
            return {
              ...entry,
              personaPath: destPath,
              origin: 'snapshot',
              sourceId,
            };
          },
        );

        snapshotIndex[sourceId] = {
          agents: materializedAgents,
          errors: parsed.errors,
          warnings: parsed.warnings || [],
        };
      } else if (inputPath) {
        linkCache.delete(path.resolve(inputPath));
      }

      const sourceRecord = {
        id: sourceId,
        mode,
        enabled: enabled !== false,
        ...(mode === 'link' ? { path: path.resolve(inputPath) } : { snapshotDir, originalPath }),
        label: label || sourceId,
        ...(namespace ? { namespace } : {}),
        agentCount: parsed.items.length,
        updatedAt: new Date(nowMs()).toISOString(),
      };

      const existingIdx = mergedSources.findIndex((s) => s.id === sourceId);
      const nextSources = [...mergedSources];
      if (existingIdx >= 0) nextSources[existingIdx] = sourceRecord;
      else nextSources.push(sourceRecord);

      const nextGen = (reg.generation ?? 0) + 1;
      await writeRegistryJson({
        schemaVersion: 1,
        generation: nextGen,
        updatedAt: new Date(nowMs()).toISOString(),
        sources: nextSources,
        snapshotIndex,
      });
      await persistSourcesToConfig(nextSources);
      rosterCache.clear();

      return {
        ok: parsed.errors.length === 0,
        source: sourceRecord,
        importedCount: parsed.items.length,
        errors: parsed.errors,
        warnings: parsed.warnings || [],
        generation: nextGen,
      };
    }

    if (action === 'import') {
      if (!dataDir) {
        throw new Error('manageSource(import) requires a writable dataDir');
      }
      const mode = params.mode === 'link' ? 'link' : 'snapshot';
      const inputPath = params.path || params.sourcePath || params.filePath || '';
      const inputPaths = params.paths || params.files || [];

      const hasExplicitSourceId = params.sourceId !== undefined && params.sourceId !== null && params.sourceId !== '';
      if (hasExplicitSourceId) {
        const check = validateTargetSourceId(String(params.sourceId).trim());
        if (!check.ok) return check;
      }

      if (mode === 'link') {
        if (!inputPath) {
          return { ok: false, importedCount: 0, errors: [{ field: 'path', message: 'link mode requires a directory path' }] };
        }
        const st = await fs.stat(inputPath).catch(() => null);
        if (!st || !st.isDirectory()) {
          return { ok: false, importedCount: 0, errors: [{ path: inputPath, field: 'path', message: 'link mode requires an existing directory' }] };
        }
      }
      if (isReservedSourceNamespace(params.namespace)) return reservedNamespaceError();

      return enqueueFileTx(registryFilePath, async () => {
        const [cfg, reg] = await Promise.all([
          getConfig({ forceRefresh: true }),
          loadRegistryJson({ forceRefresh: true }),
        ]);

        const mergedSources = mergeSourceLists(cfg?.prompts?.sources ?? [], reg.sources ?? []);
        const existingIds = new Set(mergedSources.map((s) => s.id));
        const baseName = inputPath
          ? path.basename(inputPath, path.extname(inputPath))
          : 'markdown-pack';
        const sourceId = hasExplicitSourceId
          ? String(params.sourceId).trim()
          : deriveSourceId(baseName, existingIds);

        const idCheck = validateTargetSourceId(sourceId);
        if (!idCheck.ok) return idCheck;

        const parsed = await parseImportSource({
          inputPath,
          inputPaths,
          namespace: params.namespace || 'custom',
          sourceId,
          origin: mode,
        });

        // Reject Zip-Slip or empty fatal failures before mutating state
        const fatalZipOrInputError = parsed.errors.some((e) => (
          e.field === 'zip'
          || (e.field === 'path' && parsed.items.length === 0)
        ));
        if (fatalZipOrInputError) {
          return {
            ok: false,
            sourceId,
            importedCount: 0,
            errors: parsed.errors,
            generation: reg.generation,
          };
        }
        // A pack may carry `builtin/<slug>.md` whatever namespace the import was given
        const shadowing = parsed.items.filter(shadowsBuiltin);
        if (shadowing.length > 0) {
          const message = `Member "${shadowing[0].entry.key}" would replace a built-in member; import it under another namespace`;
          return {
            ok: false,
            importedCount: 0,
            sourceId,
            generation: reg.generation,
            error: message,
            errors: shadowing.map(({ entry }) => ({ field: 'namespace', key: entry.key, message })),
          };
        }

        return commitSourceRecord({
          sourceId,
          mode,
          resolvedSnapshotDir: idCheck.resolvedSnapshotDir,
          inputPath,
          originalPath: inputPath || inputPaths.join(','),
          label: params.label || baseName,
          namespace: params.namespace || '',
          enabled: params.enabled !== false,
          parsed,
          reg,
          mergedSources,
        });
      });
    }

    if (action === 'import_upload') {
      if (!dataDir) {
        throw new Error('manageSource(import_upload) requires a writable dataDir');
      }
      const kind = String(params.kind ?? '').trim();
      if (!['tar-pack', 'zip', 'markdown-files'].includes(kind)) {
        return {
          ok: false,
          importedCount: 0,
          errors: [{ field: 'kind', message: `Unsupported import_upload kind "${kind}"` }],
        };
      }

      const hasExplicitSourceId = params.sourceId !== undefined && params.sourceId !== null && params.sourceId !== '';
      if (hasExplicitSourceId) {
        const check = validateTargetSourceId(String(params.sourceId).trim());
        if (!check.ok) return check;
      }

      return enqueueFileTx(registryFilePath, async () => {
        const [cfg, reg] = await Promise.all([
          getConfig({ forceRefresh: true }),
          loadRegistryJson({ forceRefresh: true }),
        ]);

        const mergedSources = mergeSourceLists(cfg?.prompts?.sources ?? [], reg.sources ?? []);
        const existingIds = new Set(mergedSources.map((s) => s.id));
        const rawFilename = String(params.filename ?? '').trim();
        const baseName = rawFilename
          ? rawFilename.replace(/\.tar-pack\.json$/i, '').replace(/\.(json|zip|md)$/i, '') || 'uploaded-pack'
          : 'uploaded-pack';
        const sourceId = hasExplicitSourceId
          ? String(params.sourceId).trim()
          : deriveSourceId(baseName, existingIds, 'uploaded-pack');

        const idCheck = validateTargetSourceId(sourceId);
        if (!idCheck.ok) return idCheck;

        const targetNamespace = String(params.namespace || 'custom').trim() || 'custom';
        let parsed = { items: [], errors: [] };

        if (kind === 'tar-pack') {
          const text = typeof params.contentText === 'string' ? params.contentText : '';
          if (!text.trim()) {
            parsed = { items: [], errors: [{ field: 'contentText', message: 'tar-pack upload requires contentText' }] };
          } else {
            try {
              const parsedJson = JSON.parse(text.replace(/^\uFEFF/, ''));
              parsed = await parseJsonPack(parsedJson, {
                origin: 'snapshot',
                sourceId,
                defaultNamespace: targetNamespace,
              });
            } catch (err) {
              parsed = { items: [], errors: [{ field: 'json', message: `Invalid pack JSON: ${err.message}` }] };
            }
          }
        } else if (kind === 'zip') {
          const rawB64 = typeof params.contentBase64 === 'string' ? params.contentBase64.trim() : '';
          const cleanB64 = rawB64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
          if (!cleanB64) {
            parsed = { items: [], errors: [{ field: 'zip', message: 'zip upload requires contentBase64' }] };
          } else if (Math.floor(cleanB64.length * 3 / 4) > MAX_ZIP_TOTAL_BYTES) {
            parsed = { items: [], errors: [{ field: 'zip', message: 'Uploaded ZIP exceeds maximum allowed size' }] };
          } else {
            try {
              const zipBuf = Buffer.from(cleanB64, 'base64');
              if (zipBuf.length > MAX_ZIP_TOTAL_BYTES) {
                parsed = { items: [], errors: [{ field: 'zip', message: 'Uploaded ZIP exceeds maximum allowed size' }] };
              } else {
                parsed = await parseZipBufferToItems(zipBuf, {
                  origin: 'snapshot',
                  sourceId,
                  targetNamespace,
                });
              }
            } catch (err) {
              parsed = { items: [], errors: [{ field: 'zip', message: err.message }] };
            }
          }
        } else if (kind === 'markdown-files') {
          const uploadedFiles = Array.isArray(params.files) ? params.files : [];
          if (uploadedFiles.length === 0) {
            parsed = { items: [], errors: [{ field: 'files', message: 'markdown-files upload requires non-empty files array' }] };
          } else {
            const items = [];
            const errors = [];
            const seenKeys = new Set();
            for (const f of uploadedFiles) {
              const rawRel = String(f?.relPath ?? f?.name ?? '');
              const pathCheck = validateZipEntryPath(rawRel);
              if (!pathCheck.safe) {
                return {
                  ok: false,
                  sourceId,
                  importedCount: 0,
                  errors: [{ path: rawRel, field: 'relPath', message: pathCheck.reason }],
                  generation: reg.generation,
                };
              }
              // Non-markdown files (including legacy pipelines.json / pipelines/*.json) are silently ignored.
              if (!pathCheck.posixPath.toLowerCase().endsWith('.md')) continue;
              const entryParsed = buildEntryFromMarkdown(String(f?.content ?? ''), {
                relPath: pathCheck.posixPath,
                origin: 'snapshot',
                sourceId,
                defaultNamespace: targetNamespace,
              });
              if (shouldSkipDirectoryMarkdown(pathCheck.posixPath, entryParsed)) continue;
              if (seenKeys.has(entryParsed.entry.key)) {
                errors.push({
                  path: pathCheck.posixPath,
                  key: entryParsed.entry.key,
                  field: 'key',
                  message: `Duplicate member key "${entryParsed.entry.key}" within source "${sourceId}"`,
                });
                continue;
              }
              seenKeys.add(entryParsed.entry.key);
              items.push({ entry: entryParsed.entry, body: entryParsed.body });
            }
            if (items.length === 0 && errors.length === 0) {
              errors.push({ field: 'files', message: 'No valid .md agent files found in upload' });
            }
            parsed = { items, errors };
          }
        }

        const hasFatalError = parsed.errors.some((e) => (
          e.field === 'zip'
          || e.field === 'json'
          || e.field === 'agents'
          || e.field === 'contentText'
          || e.field === 'files'
          || e.field === 'relPath'
        )) || (parsed.items.length === 0 && parsed.errors.length > 0);

        if (hasFatalError) {
          return {
            ok: false,
            sourceId,
            importedCount: 0,
            errors: parsed.errors,
            generation: reg.generation,
          };
        }

        return commitSourceRecord({
          sourceId,
          mode: 'snapshot',
          resolvedSnapshotDir: idCheck.resolvedSnapshotDir,
          originalPath: rawFilename || `upload:${kind}`,
          label: params.label || baseName,
          namespace: params.namespace || '',
          enabled: params.enabled !== false,
          parsed,
          reg,
          mergedSources,
        });
      });
    }

    if (action === 'export_pack') {
      const format = String(params.format || 'tar-pack').trim();
      if (!['tar-pack', 'zip', 'directory', 'markdown'].includes(format)) {
        return { ok: false, error: `Unsupported export format "${format}"` };
      }
      const scope = String(params.scope || 'active').trim();
      if (!['active', 'user-only', 'filtered'].includes(scope)) {
        return { ok: false, error: `Unsupported export scope "${scope}"` };
      }

      const saveToDownloads = params.saveToDownloads === true;
      const rawOutputPath = typeof params.outputPath === 'string' ? params.outputPath.trim() : '';
      if (format === 'directory' && !rawOutputPath && !saveToDownloads) {
        return { ok: false, error: 'directory export format requires an absolute outputPath' };
      }
      if (rawOutputPath && !path.isAbsolute(rawOutputPath)) {
        return { ok: false, error: `outputPath must be an absolute path: "${rawOutputPath}"` };
      }
      let resolvedOutputPath = rawOutputPath ? path.resolve(rawOutputPath) : '';

      async function resolveDefaultExportTarget(defaultFilename, isDirectory = false) {
        const downloadsCandidate = typeof params.downloadsDir === 'string' && params.downloadsDir.trim()
          ? path.resolve(params.downloadsDir.trim())
          : path.join(os.homedir(), 'Downloads');
        let baseDir = downloadsCandidate;
        try {
          const st = await fs.stat(downloadsCandidate);
          if (!st.isDirectory()) {
            baseDir = dataDir ? path.join(dataDir, 'exports') : os.tmpdir();
          }
        } catch {
          baseDir = dataDir ? path.join(dataDir, 'exports') : os.tmpdir();
        }
        await fs.mkdir(baseDir, { recursive: true });
        let candidate = path.join(baseDir, defaultFilename);
        const exists = await fs.stat(candidate).then(() => true, () => false);
        if (exists) {
          const d = new Date(nowMs());
          const pad = (n) => String(n).padStart(2, '0');
          const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
          if (isDirectory) {
            candidate = path.join(baseDir, `${defaultFilename}-${stamp}`);
          } else if (defaultFilename.endsWith('.tar-pack.json')) {
            candidate = path.join(baseDir, `${defaultFilename.slice(0, -'.tar-pack.json'.length)}-${stamp}.tar-pack.json`);
          } else {
            const ext = path.extname(defaultFilename);
            const stem = ext ? defaultFilename.slice(0, -ext.length) : defaultFilename;
            candidate = path.join(baseDir, `${stem}-${stamp}${ext}`);
          }
        }
        return candidate;
      }

      const workspace = params.workspace ?? '';
      const roster = await resolveActiveRoster({ workspace });
      let candidates = [...roster.agents.values()];

      if (scope === 'user-only') {
        candidates = candidates.filter((entry) => entry.origin !== 'builtin');
      }

      const sourceFilter = typeof params.sourceId === 'string' ? params.sourceId.trim() : '';
      if (sourceFilter) {
        candidates = candidates.filter((entry) => entry.sourceId === sourceFilter);
      }

      const divisionFilter = typeof params.division === 'string' ? params.division.trim() : '';
      if (divisionFilter) {
        candidates = candidates.filter((entry) => entry.division === divisionFilter);
      }

      if (Array.isArray(params.keys) && params.keys.length > 0) {
        const keySet = new Set(params.keys.map((k) => String(k ?? '').trim()).filter(Boolean));
        candidates = candidates.filter((entry) => keySet.has(entry.key));
      }

      const queryFilter = typeof params.query === 'string' ? params.query.trim() : '';
      if (queryFilter) {
        const matched = roster.index.search(queryFilter, { division: divisionFilter, limit: 10000 });
        const matchKeys = new Set(matched.members.map((m) => m.key));
        candidates = candidates.filter((entry) => matchKeys.has(entry.key));
      }

      candidates.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

      const resolvedList = (await mapWithConcurrency(
        candidates,
        DEFAULT_SCAN_CONCURRENCY,
        (entry) => resolvePersona(entry.key, { workspace }),
      )).filter(Boolean);

      const rawName = String(params.name ?? '').trim() || 'team-agents';
      const safeName = rawName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'team-agents';

      if (format === 'markdown') {
        const target = resolvedList[0];
        if (!target) {
          return { ok: false, error: 'No matching member found to export as markdown' };
        }
        const mdText = serializeAgentMarkdown(target.member, target.personaMarkdown);
        const rawSlug = String(target.member.slug || safeName || 'agent').replace(/[^A-Za-z0-9._-]+/g, '-');
        const filename = rawSlug.endsWith('.md') ? rawSlug : `${rawSlug}.md`;
        if (!resolvedOutputPath && saveToDownloads) {
          resolvedOutputPath = await resolveDefaultExportTarget(filename, false);
        }
        if (resolvedOutputPath) {
          await atomicWriteText(resolvedOutputPath, mdText);
        }
        return {
          ok: true,
          format: 'markdown',
          filename,
          mimeType: 'text/markdown; charset=utf-8',
          count: 1,
          contentText: mdText,
          ...(resolvedOutputPath ? { outputPath: resolvedOutputPath, writtenPath: resolvedOutputPath } : {}),
        };
      }

      if (format === 'tar-pack') {
        const pack = {
          schemaVersion: 1,
          format: 'tar-pack',
          name: rawName,
          exportedAt: new Date(nowMs()).toISOString(),
          count: resolvedList.length,
          agents: resolvedList.map(({ member, personaMarkdown }) => ({
            key: member.key,
            namespace: member.namespace,
            division: member.division,
            slug: member.slug,
            name: member.name,
            description: member.description,
            whenToUse: member.whenToUse ?? null,
            writeTools: member.writeTools ?? null,
            implementation: member.implementation ?? null,
            workspace: member.workspace ?? null,
            track: member.track ?? null,
            defaultComplexity: member.defaultComplexity ?? null,
            file: `${member.namespace}/${member.slug}.md`,
            body: personaMarkdown,
          })),
        };
        const contentText = `${JSON.stringify(pack, null, 2)}\n`;
        const filename = safeName.endsWith('.tar-pack.json') ? safeName : `${safeName}.tar-pack.json`;
        if (!resolvedOutputPath && saveToDownloads) {
          resolvedOutputPath = await resolveDefaultExportTarget(filename, false);
        }
        if (resolvedOutputPath) {
          await atomicWriteText(resolvedOutputPath, contentText);
        }
        return {
          ok: true,
          format: 'tar-pack',
          filename,
          mimeType: 'application/json; charset=utf-8',
          count: pack.count,
          contentText,
          pack,
          ...(resolvedOutputPath ? { outputPath: resolvedOutputPath, writtenPath: resolvedOutputPath } : {}),
        };
      }

      if (format === 'zip') {
        const zipEntries = resolvedList.map(({ member, personaMarkdown }) => ({
          relPath: `${member.namespace}/${member.slug}.md`,
          data: serializeAgentMarkdown(member, personaMarkdown),
        }));
        const zipBuf = buildZipArchive(zipEntries);
        const filename = safeName.endsWith('.zip') ? safeName : `${safeName}.zip`;
        if (!resolvedOutputPath && saveToDownloads) {
          resolvedOutputPath = await resolveDefaultExportTarget(filename, false);
        }
        if (resolvedOutputPath) {
          await atomicWriteBuffer(resolvedOutputPath, zipBuf);
        }
        return {
          ok: true,
          format: 'zip',
          filename,
          mimeType: 'application/zip',
          count: resolvedList.length,
          contentBase64: zipBuf.toString('base64'),
          bytes: zipBuf.length,
          ...(resolvedOutputPath ? { outputPath: resolvedOutputPath, writtenPath: resolvedOutputPath } : {}),
        };
      }

      // format === 'directory'
      if (!resolvedOutputPath && saveToDownloads) {
        resolvedOutputPath = await resolveDefaultExportTarget(safeName, true);
      }
      for (const { member } of resolvedList) {
        if (!isSafeSegment(member.namespace) || !isSafeSegment(member.slug)) {
          return { ok: false, error: `Unsafe member key for directory export: "${member.key}"` };
        }
        const destPath = path.resolve(resolvedOutputPath, member.namespace, `${member.slug}.md`);
        if (!isPathInside(destPath, resolvedOutputPath) || normalizePathKey(destPath) === normalizePathKey(resolvedOutputPath)) {
          return { ok: false, error: `Unsafe output path for member "${member.key}"` };
        }
      }

      await fs.mkdir(resolvedOutputPath, { recursive: true });
      const writtenFiles = await mapWithConcurrency(
        resolvedList,
        DEFAULT_SCAN_CONCURRENCY,
        async ({ member, personaMarkdown }) => {
          const destPath = path.resolve(resolvedOutputPath, member.namespace, `${member.slug}.md`);
          await atomicWriteText(destPath, serializeAgentMarkdown(member, personaMarkdown));
          return `${member.namespace}/${member.slug}.md`;
        },
      );

      return {
        ok: true,
        format: 'directory',
        outputPath: resolvedOutputPath,
        writtenPath: resolvedOutputPath,
        count: resolvedList.length,
        files: writtenFiles,
      };
    }

    if (action === 'remove') {
      if (!dataDir) throw new Error('manageSource(remove) requires dataDir');
      const sourceId = String(params.sourceId ?? '').trim();
      if (!sourceId || sourceId === 'builtin' || !isSafeSegment(sourceId)) {
        return { ok: false, error: `Invalid or protected sourceId "${sourceId}"` };
      }
      const resolvedPacksRoot = path.resolve(packsRootDir);
      const targetPackDir = path.resolve(resolvedPacksRoot, sourceId);
      if (!isPathInside(targetPackDir, resolvedPacksRoot) || normalizePathKey(targetPackDir) === normalizePathKey(resolvedPacksRoot)) {
        return { ok: false, error: `Unsafe snapshot path for sourceId "${sourceId}"` };
      }

      return enqueueFileTx(registryFilePath, async () => {
        const [cfg, reg] = await Promise.all([
          getConfig({ forceRefresh: true }),
          loadRegistryJson({ forceRefresh: true }),
        ]);
        const mergedSources = mergeSourceLists(cfg?.prompts?.sources ?? [], reg.sources ?? []);
        const nextSources = mergedSources.filter((s) => s.id !== sourceId);
        const snapshotIndex = { ...(reg.snapshotIndex ?? {}) };
        delete snapshotIndex[sourceId];

        await fs.rm(targetPackDir, { recursive: true, force: true });

        const nextGen = (reg.generation ?? 0) + 1;
        await writeRegistryJson({
          schemaVersion: 1,
          generation: nextGen,
          updatedAt: new Date(nowMs()).toISOString(),
          sources: nextSources,
          snapshotIndex,
        });
        await persistSourcesToConfig(nextSources);

        return { ok: true, removedId: sourceId, generation: nextGen };
      });
    }

    if (action === 'toggle') {
      if (!dataDir) throw new Error('manageSource(toggle) requires dataDir');
      const sourceId = String(params.sourceId ?? '').trim();
      if (!sourceId) return { ok: false, error: 'sourceId is required' };

      return enqueueFileTx(registryFilePath, async () => {
        const [cfg, reg] = await Promise.all([
          getConfig({ forceRefresh: true }),
          loadRegistryJson({ forceRefresh: true }),
        ]);
        const mergedSources = mergeSourceLists(cfg?.prompts?.sources ?? [], reg.sources ?? []);
        const idx = mergedSources.findIndex((s) => s.id === sourceId);
        if (idx < 0) {
          return { ok: false, error: `Source "${sourceId}" not found` };
        }
        const nextEnabled = typeof params.enabled === 'boolean' ? params.enabled : (mergedSources[idx].enabled === false);
        const nextSources = [...mergedSources];
        nextSources[idx] = { ...nextSources[idx], enabled: nextEnabled };

        const nextGen = (reg.generation ?? 0) + 1;
        await writeRegistryJson({
          schemaVersion: 1,
          generation: nextGen,
          updatedAt: new Date(nowMs()).toISOString(),
          sources: nextSources,
          snapshotIndex: reg.snapshotIndex ?? {},
        });
        await persistSourcesToConfig(nextSources);

        return { ok: true, sourceId, enabled: nextEnabled, generation: nextGen };
      });
    }

    if (action === 'export_override') {
      if (!dataDir) throw new Error('manageSource(export_override) requires dataDir');
      const agentKey = String(params.agent ?? '').trim();
      const parts = agentKey.split('/');
      if (parts.length !== 2 || !isSafeSegment(parts[0]) || !isSafeSegment(parts[1])) {
        return { ok: false, error: `Invalid member key "${agentKey}"` };
      }

      const [ns, slug] = parts;
      const resolvedOverridesDir = path.resolve(overridesDir);
      const overridePath = path.resolve(resolvedOverridesDir, ns, `${slug}.md`);
      if (!isPathInside(overridePath, resolvedOverridesDir) || normalizePathKey(overridePath) === normalizePathKey(resolvedOverridesDir)) {
        return { ok: false, error: `Unsafe override path for member key "${agentKey}"` };
      }

      let contentToWrite = typeof params.content === 'string' && params.content.trim() ? params.content : null;
      if (!contentToWrite) {
        const resolved = await resolvePersona(agentKey, { workspace: params.workspace ?? '' });
        if (!resolved) {
          return { ok: false, error: `Member "${agentKey}" not found for export_override` };
        }
        contentToWrite = serializeAgentMarkdown(resolved.member, resolved.personaMarkdown);
      }

      await atomicWriteText(overridePath, contentToWrite);
      overridesCache = null;

      return enqueueFileTx(registryFilePath, async () => {
        const reg = await loadRegistryJson({ forceRefresh: true });
        const nextGen = (reg.generation ?? 0) + 1;
        await writeRegistryJson({
          schemaVersion: 1,
          generation: nextGen,
          updatedAt: new Date(nowMs()).toISOString(),
          sources: reg.sources ?? [],
          snapshotIndex: reg.snapshotIndex ?? {},
        });
        return { ok: true, key: agentKey, overridePath, generation: nextGen };
      });
    }

    throw new Error(`Unsupported manageSource action "${String(action)}"`);
  }

  return {
    resolveActiveRoster,
    search,
    resolvePersona,
    manageSource,
    getRegistryMeta,
  };
}
