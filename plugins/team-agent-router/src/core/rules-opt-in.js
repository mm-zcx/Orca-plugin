import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteText, enqueueFileTx } from './atomic-fs.js';

export const RULES_FILE_NAME = 'AGENTS.md';
export const RULES_SCHEMA_VERSION = 1;
export const RULES_START_MARKER = `<!-- team-agent-router:rules:start v${RULES_SCHEMA_VERSION} -->`;
export const RULES_END_MARKER = '<!-- team-agent-router:rules:end -->';

const START_MARKER_RE = /<!--\s*team-agent-router:rules:start(?:\s+v(\d+))?\s*-->/g;
const END_MARKER_RE = /<!--\s*team-agent-router:rules:end\s*-->/g;
const ANY_TAR_RULE_TAG_RE = /team-agent-router:rules:/g;

const DEFAULT_RULE_LINES = Object.freeze([
  RULES_START_MARKER,
  '## Team Agent Router (Orca)',
  '- When a task clearly benefits from a specialist persona or parallel multi-role split, check available roles via `tar_catalog_search` or suggest `/team-role` (single specialist) / `/team-router` (multi-role Orchestration Run).',
  '- Use `tar_plan_team` for routing tracks, write-conflict checks, and readonly file manifests; execute supervised orchestration directly with `orca orchestration` from this session.',
  '- Never modify skill or persona files directly on disk for SkillOpt; stage proposals via `tar_skillopt` for panel approval.',
  RULES_END_MARKER,
]);

function detectEol(text) {
  if (typeof text !== 'string' || text.length === 0) return '\n';
  const crlfCount = (text.match(/\r\n/g) || []).length;
  const lfCount = (text.match(/(?<!\r)\n/g) || []).length;
  if (crlfCount > 0 && crlfCount >= lfCount) return '\r\n';
  return '\n';
}

function normalizeEol(text, eol) {
  return String(text ?? '').replace(/\r\n/g, '\n').replace(/\n/g, eol);
}

export function getSnippet(options = {}) {
  const eol = options?.eol === '\r\n' ? '\r\n' : '\n';
  if (typeof options?.body === 'string' && options.body.trim()) {
    const cleanBody = normalizeEol(options.body.trim(), eol);
    return `${RULES_START_MARKER}${eol}${cleanBody}${eol}${RULES_END_MARKER}`;
  }
  return DEFAULT_RULE_LINES.join(eol);
}

async function lstatOrNull(target) {
  try {
    return await fs.lstat(target);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

async function resolveLocalWorkspace(workspacePath) {
  if (typeof workspacePath !== 'string' || !workspacePath.trim()) {
    return {
      ok: false,
      errorCode: 'INVALID_WORKSPACE',
      error: 'workspacePath must be a non-empty local directory path',
    };
  }
  const resolved = path.resolve(workspacePath.trim());
  const st = await lstatOrNull(resolved);
  if (!st || !st.isDirectory()) {
    return {
      ok: false,
      errorCode: 'WORKSPACE_NOT_FOUND',
      error: `workspace directory does not exist: ${resolved}`,
    };
  }
  let realWorkspace;
  try {
    realWorkspace = await fs.realpath(resolved);
  } catch (err) {
    return {
      ok: false,
      errorCode: 'WORKSPACE_UNRESOLVABLE',
      error: `failed to resolve workspace realpath: ${err?.message || String(err)}`,
    };
  }
  const filePath = path.join(realWorkspace, RULES_FILE_NAME);
  return { ok: true, workspacePath: realWorkspace, filePath };
}

/**
 * Parses marker occurrences in `raw`.
 * Rejects unpaired markers, reversed markers, duplicate markers, or corrupted/unclosed `team-agent-router:rules:` tags.
 */
export function parseRulesMarkers(raw) {
  const text = String(raw ?? '');
  const starts = [...text.matchAll(START_MARKER_RE)].map((m) => ({
    index: m.index,
    endIndex: m.index + m[0].length,
    match: m[0],
    version: m[1] ? Number.parseInt(m[1], 10) : null,
  }));
  const ends = [...text.matchAll(END_MARKER_RE)].map((m) => ({
    index: m.index,
    endIndex: m.index + m[0].length,
    match: m[0],
  }));
  const allTagMentions = [...text.matchAll(ANY_TAR_RULE_TAG_RE)];

  const validMatchedCount = starts.length + ends.length;
  if (allTagMentions.length !== validMatchedCount) {
    return {
      kind: 'malformed',
      errorCode: 'MALFORMED_MARKERS',
      error: `Found malformed or unclosed team-agent-router:rules marker in ${RULES_FILE_NAME}; refusing to modify file.`,
    };
  }

  if (starts.length === 0 && ends.length === 0) {
    return { kind: 'none' };
  }

  if (starts.length > 1 || ends.length > 1) {
    return {
      kind: 'malformed',
      errorCode: 'MALFORMED_MARKERS',
      error: `Found duplicate team-agent-router:rules markers (starts=${starts.length}, ends=${ends.length}) in ${RULES_FILE_NAME}; refusing to modify file.`,
    };
  }

  if (starts.length !== 1 || ends.length !== 1) {
    return {
      kind: 'malformed',
      errorCode: 'MALFORMED_MARKERS',
      error: `Found unpaired team-agent-router:rules marker (starts=${starts.length}, ends=${ends.length}) in ${RULES_FILE_NAME}; refusing to modify file.`,
    };
  }

  const start = starts[0];
  const end = ends[0];
  if (end.index < start.endIndex) {
    return {
      kind: 'malformed',
      errorCode: 'MALFORMED_MARKERS',
      error: `Found team-agent-router:rules end marker before start marker in ${RULES_FILE_NAME}; refusing to modify file.`,
    };
  }

  return {
    kind: 'valid',
    startIndex: start.index,
    endIndex: end.endIndex,
    version: start.version,
    block: text.slice(start.index, end.endIndex),
  };
}

/**
 * Read-only status inspection of `<workspacePath>/AGENTS.md`.
 * Never writes to disk.
 */
export async function status(workspacePath, options = {}) {
  const ws = await resolveLocalWorkspace(workspacePath);
  if (!ws.ok) {
    return {
      ok: false,
      workspacePath: typeof workspacePath === 'string' ? workspacePath : '',
      filePath: null,
      exists: false,
      state: 'invalid-workspace',
      version: null,
      eol: '\n',
      errorCode: ws.errorCode,
      error: ws.error,
      snippet: getSnippet(options),
    };
  }

  const st = await lstatOrNull(ws.filePath);
  if (!st) {
    return {
      ok: true,
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: false,
      state: 'absent',
      version: null,
      eol: '\n',
      snippet: getSnippet(options),
    };
  }

  if (st.isSymbolicLink() || !st.isFile()) {
    return {
      ok: false,
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: true,
      state: 'symlink-blocked',
      version: null,
      eol: '\n',
      errorCode: 'SYMLINK_NOT_ALLOWED',
      error: `Refusing to operate on symbolic link or non-regular file: ${ws.filePath}`,
      snippet: getSnippet(options),
    };
  }

  const raw = await fs.readFile(ws.filePath, 'utf8');
  const eol = detectEol(raw);
  const parsed = parseRulesMarkers(raw);
  const expected = getSnippet({ ...options, eol });

  if (parsed.kind === 'malformed') {
    return {
      ok: false,
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: true,
      state: 'malformed',
      version: null,
      eol,
      errorCode: parsed.errorCode,
      error: parsed.error,
      snippet: expected,
    };
  }

  if (parsed.kind === 'none') {
    return {
      ok: true,
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: true,
      state: 'not-installed',
      version: null,
      eol,
      snippet: expected,
    };
  }

  const upToDate = parsed.block === expected;
  return {
    ok: true,
    workspacePath: ws.workspacePath,
    filePath: ws.filePath,
    exists: true,
    state: upToDate ? 'installed' : 'outdated',
    version: parsed.version,
    eol,
    snippet: expected,
  };
}

function appendBlockPreservingBytes(raw, block, eol) {
  if (raw.length === 0) {
    return `${block}${eol}`;
  }
  const hasDoubleTrailingNewline = raw.endsWith(`${eol}${eol}`) || raw.endsWith('\r\n\r\n') || raw.endsWith('\n\n');
  if (hasDoubleTrailingNewline) {
    return `${raw}${block}${eol}`;
  }
  const hasSingleTrailingNewline = raw.endsWith('\r\n') || raw.endsWith('\n');
  if (hasSingleTrailingNewline) {
    return `${raw}${eol}${block}${eol}`;
  }
  return `${raw}${eol}${eol}${block}${eol}`;
}

function removeBlockPreservingBytes(raw, startIndex, endIndex, eol) {
  const before = raw.slice(0, startIndex);
  const after = raw.slice(endIndex);

  const beforeBody = before.replace(/^\uFEFF/, '');
  if (beforeBody.trim() === '' && after.trim() === '') {
    return { empty: true, content: '' };
  }

  if (beforeBody.trim() === '') {
    // Block was at the start of the file; preserve BOM (if any) and strip up to two separator newlines after end marker
    const bom = before.startsWith('\uFEFF') ? '\uFEFF' : '';
    const cleanedAfter = after.replace(/^(?:\r?\n){1,2}/, '');
    return { empty: false, content: `${bom}${cleanedAfter}` };
  }

  if (after.trim() === '') {
    // Block was appended at the end of the file; strip the blank separator line before start marker while keeping original trailing newline
    let cleanedBefore = before;
    if (cleanedBefore.endsWith(`${eol}${eol}`)) {
      cleanedBefore = cleanedBefore.slice(0, -eol.length);
    } else if (cleanedBefore.endsWith('\r\n\r\n')) {
      cleanedBefore = cleanedBefore.slice(0, -2);
    } else if (cleanedBefore.endsWith('\n\n')) {
      cleanedBefore = cleanedBefore.slice(0, -1);
    }
    return { empty: false, content: cleanedBefore };
  }

  // Block sat between two user sections; remove the block and its own line terminator while preserving surrounding content byte-for-byte
  let cleanedAfter = after;
  if ((before.endsWith('\r\n\r\n') || before.endsWith('\n\n')) && /^(?:\r?\n)/.test(cleanedAfter)) {
    cleanedAfter = cleanedAfter.replace(/^(?:\r?\n){1,2}/, '');
  } else if ((before.endsWith('\r\n') || before.endsWith('\n')) && /^(?:\r?\n)/.test(cleanedAfter)) {
    cleanedAfter = cleanedAfter.replace(/^(?:\r?\n)/, '');
  }
  return { empty: false, content: `${before}${cleanedAfter}` };
}

/**
 * Explicit, user-triggered idempotent write/update of `<workspacePath>/AGENTS.md`.
 * Preserves all surrounding bytes and line endings; refuses malformed/unpaired/duplicate markers.
 */
export async function write(workspacePath, options = {}) {
  const ws = await resolveLocalWorkspace(workspacePath);
  if (!ws.ok) {
    return {
      ok: false,
      action: 'refused',
      changed: false,
      workspacePath: typeof workspacePath === 'string' ? workspacePath : '',
      filePath: null,
      errorCode: ws.errorCode,
      error: ws.error,
    };
  }

  return enqueueFileTx(ws.filePath, async () => {
    const st = await lstatOrNull(ws.filePath);
    if (!st) {
      const eol = options?.eol === '\r\n' ? '\r\n' : '\n';
      const snippet = getSnippet({ ...options, eol });
      const content = `${snippet}${eol}`;
      await atomicWriteText(ws.filePath, content);
      return {
        ok: true,
        action: 'created',
        changed: true,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        state: 'installed',
        version: RULES_SCHEMA_VERSION,
        eol,
      };
    }

    if (st.isSymbolicLink() || !st.isFile()) {
      return {
        ok: false,
        action: 'refused',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        errorCode: 'SYMLINK_NOT_ALLOWED',
        error: `Refusing to write symbolic link or non-regular file: ${ws.filePath}`,
      };
    }

    const raw = await fs.readFile(ws.filePath, 'utf8');
    const eol = options?.eol === '\r\n' || options?.eol === '\n' ? options.eol : detectEol(raw);
    const parsed = parseRulesMarkers(raw);

    if (parsed.kind === 'malformed') {
      return {
        ok: false,
        action: 'refused',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        errorCode: parsed.errorCode,
        error: parsed.error,
      };
    }

    const snippet = getSnippet({ ...options, eol });
    let nextContent;
    let action;

    if (parsed.kind === 'none') {
      nextContent = appendBlockPreservingBytes(raw, snippet, eol);
      action = 'appended';
    } else {
      nextContent = `${raw.slice(0, parsed.startIndex)}${snippet}${raw.slice(parsed.endIndex)}`;
      if (nextContent === raw) {
        return {
          ok: true,
          action: 'unchanged',
          changed: false,
          workspacePath: ws.workspacePath,
          filePath: ws.filePath,
          state: 'installed',
          version: RULES_SCHEMA_VERSION,
          eol,
        };
      }
      action = 'updated';
    }

    await atomicWriteText(ws.filePath, nextContent);
    return {
      ok: true,
      action,
      changed: true,
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      state: 'installed',
      version: RULES_SCHEMA_VERSION,
      eol,
    };
  });
}

/**
 * Explicit, user-triggered idempotent removal of ONLY the TAR marker block in `<workspacePath>/AGENTS.md`.
 * Preserves all surrounding bytes and line endings; refuses malformed/unpaired/duplicate markers.
 */
export async function remove(workspacePath, options = {}) {
  const ws = await resolveLocalWorkspace(workspacePath);
  if (!ws.ok) {
    return {
      ok: false,
      action: 'refused',
      changed: false,
      workspacePath: typeof workspacePath === 'string' ? workspacePath : '',
      filePath: null,
      errorCode: ws.errorCode,
      error: ws.error,
    };
  }

  return enqueueFileTx(ws.filePath, async () => {
    const st = await lstatOrNull(ws.filePath);
    if (!st) {
      return {
        ok: true,
        action: 'absent',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        state: 'absent',
      };
    }

    if (st.isSymbolicLink() || !st.isFile()) {
      return {
        ok: false,
        action: 'refused',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        errorCode: 'SYMLINK_NOT_ALLOWED',
        error: `Refusing to modify symbolic link or non-regular file: ${ws.filePath}`,
      };
    }

    const raw = await fs.readFile(ws.filePath, 'utf8');
    const eol = detectEol(raw);
    const parsed = parseRulesMarkers(raw);

    if (parsed.kind === 'malformed') {
      return {
        ok: false,
        action: 'refused',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        errorCode: parsed.errorCode,
        error: parsed.error,
      };
    }

    if (parsed.kind === 'none') {
      return {
        ok: true,
        action: 'not-installed',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        state: 'not-installed',
      };
    }

    const cleaned = removeBlockPreservingBytes(raw, parsed.startIndex, parsed.endIndex, eol);
    if (cleaned.empty && options?.deleteIfEmpty !== false) {
      await fs.unlink(ws.filePath);
      return {
        ok: true,
        action: 'deleted-empty-file',
        changed: true,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        state: 'absent',
      };
    }

    await atomicWriteText(ws.filePath, cleaned.content);
    return {
      ok: true,
      action: 'removed',
      changed: true,
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      state: 'not-installed',
    };
  });
}
