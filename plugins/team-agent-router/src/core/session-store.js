import nodeFs from 'node:fs';
import path from 'node:path';
import {
  enqueueFileTx,
  atomicWriteJson,
  readTextWithRetry,
} from './atomic-fs.js';

export const SESSION_STORE_VERSION = 1;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_MODE_SCOPES = Object.freeze(['conversation', 'workspace', 'global']);
export const LOCAL_HOST_ID = 'local';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

// An existing path (or a symlink like /tmp -> /private/tmp) resolves to its real
// location so both spellings share one workspace key. A path that does not exist
// yet resolves its nearest existing ancestor, so the key does not change once the
// directory is created.
function canonicalizeWorkspacePath(workspace) {
  let current = path.resolve(workspace);
  const missingSegments = [];
  for (;;) {
    try {
      return path.join(nodeFs.realpathSync(current), ...missingSegments);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...missingSegments);
      missingSegments.unshift(path.basename(current));
      current = parent;
    }
  }
}

export function normalizeWorkspace(workspace) {
  if (!isNonEmptyString(workspace)) return null;
  let normalized = canonicalizeWorkspacePath(workspace.trim()).replace(/\\/g, '/');
  // Strip trailing slashes unless root "/" or "c:/"
  while (normalized.length > 1 && normalized.endsWith('/') && !/^[a-zA-Z]:\/$/.test(normalized)) {
    normalized = normalized.slice(0, -1);
  }
  if (/^[A-Z]:\//.test(normalized)) {
    normalized = normalized[0].toLowerCase() + normalized.slice(1);
  } else if (/^[A-Z]:$/.test(normalized)) {
    normalized = normalized[0].toLowerCase() + ':';
  }
  return normalized;
}

function normalizeHostId(hostId) {
  const id = typeof hostId === 'string' ? hostId.trim() : '';
  return id && id !== LOCAL_HOST_ID ? id : '';
}

function buildWorkspaceScopeKey(normalizedWs, hostId) {
  if (!normalizedWs) return null;
  const remoteHostId = normalizeHostId(hostId);
  return remoteHostId ? `host:${remoteHostId}|ws:${normalizedWs}` : `ws:${normalizedWs}`;
}

function scopeOfKey(scopeKey) {
  if (scopeKey === 'global') return 'global';
  if (scopeKey.startsWith('ws:') || scopeKey.startsWith('host:')) return 'workspace';
  return 'conversation';
}

export function resolveScopeKey({
  conversationId = '',
  workspace = '',
  scope = '',
  hostId = LOCAL_HOST_ID,
} = {}) {
  const effectiveScope = isNonEmptyString(scope) ? scope.trim() : 'conversation';
  if (effectiveScope === 'global') {
    return 'global';
  }
  const normalizedWs = normalizeWorkspace(workspace);
  const wsKey = buildWorkspaceScopeKey(normalizedWs, hostId);
  if (effectiveScope === 'workspace') {
    return wsKey;
  }
  if (isNonEmptyString(conversationId)) {
    return conversationId.trim();
  }
  return wsKey || 'global';
}

function validateScopeAndWorkspace(scope, workspace) {
  const effectiveScope = isNonEmptyString(scope) ? scope.trim() : 'conversation';
  if (!SESSION_MODE_SCOPES.includes(effectiveScope)) {
    return {
      error: {
        ok: false,
        statusCode: 400,
        code: 'INVALID_SCOPE',
        error: `Invalid scope "${effectiveScope}"; expected "conversation" | "workspace" | "global"`,
      },
    };
  }
  const normalizedWs = normalizeWorkspace(workspace);
  if (effectiveScope === 'workspace' && !normalizedWs) {
    return {
      error: {
        ok: false,
        statusCode: 400,
        code: 'WORKSPACE_REQUIRED',
        error: 'scope="workspace" 需要提供有效的工作区路径 (workspace)。',
      },
    };
  }
  return { effectiveScope, normalizedWs };
}

// `global`, `ws:<path>` and `host:<id>|ws:<path>` are the store's own scope keys
function isReservedConversationId(conversationId) {
  const id = typeof conversationId === 'string' ? conversationId.trim() : '';
  return id === 'global' || id.startsWith('ws:') || id.startsWith('host:');
}

function reservedConversationIdError(conversationId) {
  return {
    ok: false,
    statusCode: 400,
    code: 'INVALID_CONVERSATION_ID',
    error: `conversationId "${String(conversationId).trim()}" 与会话作用域的保留键（global、ws:…、host:…）冲突，请使用真实的会话 ID。`,
  };
}

export function getSessionStorePath(dataDir) {
  return path.join(dataDir, 'sessions.json');
}

function emptyStore() {
  return {
    version: SESSION_STORE_VERSION,
    defaultEnabled: false,
    sessions: {},
  };
}

export async function readSessionStore(dataDir) {
  const filePath = getSessionStorePath(dataDir);
  let text;
  try {
    text = await readTextWithRetry(filePath);
  } catch {
    return emptyStore();
  }
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return emptyStore();
  }
  if (!isPlainObject(parsed)) return emptyStore();
  return {
    version: SESSION_STORE_VERSION,
    defaultEnabled: parsed.defaultEnabled === true,
    sessions: isPlainObject(parsed.sessions) ? { ...parsed.sessions } : {},
  };
}

function isEntryFresh(entry, nowMs) {
  if (!isPlainObject(entry)) return false;
  const updatedMs = Date.parse(entry.updatedAt ?? '');
  return !(Number.isFinite(updatedMs) && nowMs - updatedMs > SESSION_TTL_MS);
}

function pruneStaleSessions(sessions, nowMs) {
  const kept = {};
  for (const [key, entry] of Object.entries(sessions ?? {})) {
    if (!isEntryFresh(entry, nowMs)) continue;
    kept[key] = entry;
  }
  return kept;
}

export async function getSessionMode(
  dataDir,
  { conversationId = '', workspace = '', scope = '', hostId = LOCAL_HOST_ID } = {},
) {
  const validated = validateScopeAndWorkspace(scope, workspace);
  if (validated.error) return validated.error;
  if (validated.effectiveScope === 'conversation' && isReservedConversationId(conversationId)) {
    return reservedConversationIdError(conversationId);
  }

  const { effectiveScope, normalizedWs } = validated;
  const store = await readSessionStore(dataDir);
  const nowMs = Date.now();
  const convId = isNonEmptyString(conversationId) ? conversationId.trim() : null;
  const wsKey = buildWorkspaceScopeKey(normalizedWs, hostId);
  const workspaceEntry = wsKey && isEntryFresh(store.sessions[wsKey], nowMs)
    ? store.sessions[wsKey]
    : null;
  const workspaceEnabled = workspaceEntry ? workspaceEntry.enabled === true : false;
  // "scope" always reports the scope that was actually matched; requestedScope
  // keeps what the caller asked for (conversation silently widens without a conversationId).
  const fallbackReason = effectiveScope === 'conversation' && !convId
    ? 'conversation_id_required'
    : `${effectiveScope}_entry_missing`;
  const describeScope = (scopeKey) => {
    const matchedScope = scopeOfKey(scopeKey);
    return {
      scope: matchedScope,
      requestedScope: effectiveScope,
      scopeFallback: matchedScope !== effectiveScope,
      ...(matchedScope !== effectiveScope ? { scopeFallbackReason: fallbackReason } : {}),
    };
  };

  if (effectiveScope === 'conversation' && convId && isEntryFresh(store.sessions[convId], nowMs)) {
    const entry = store.sessions[convId];
    return {
      enabled: entry.enabled === true,
      ...describeScope(convId),
      scopeKey: convId,
      matchedBy: 'conversation',
      workspaceEnabled,
      workspaceScopeKey: wsKey,
      entry,
    };
  }

  if (effectiveScope !== 'global' && wsKey && workspaceEntry) {
    return {
      enabled: workspaceEntry.enabled === true,
      ...describeScope(wsKey),
      scopeKey: wsKey,
      matchedBy: 'workspace',
      workspaceEnabled,
      workspaceScopeKey: wsKey,
      entry: workspaceEntry,
    };
  }

  if (isEntryFresh(store.sessions.global, nowMs)) {
    const entry = store.sessions.global;
    return {
      enabled: entry.enabled === true,
      ...describeScope('global'),
      scopeKey: 'global',
      matchedBy: 'global',
      workspaceEnabled,
      workspaceScopeKey: wsKey,
      entry,
    };
  }

  const defaultScopeKey = resolveScopeKey({
    conversationId: convId ?? '',
    workspace: normalizedWs ?? '',
    scope: effectiveScope,
    hostId,
  });
  return {
    enabled: store.defaultEnabled === true,
    ...describeScope(defaultScopeKey),
    scopeKey: defaultScopeKey,
    matchedBy: 'default',
    workspaceEnabled,
    workspaceScopeKey: wsKey,
    entry: null,
  };
}

export async function setSessionMode(
  dataDir,
  {
    enabled,
    conversationId = '',
    workspace = '',
    scope = 'conversation',
    hostId = LOCAL_HOST_ID,
    updatedBy = 'mcp:tar_session_mode',
    now = new Date(),
  } = {},
) {
  const validated = validateScopeAndWorkspace(scope, workspace);
  if (validated.error) return validated.error;
  if (validated.effectiveScope === 'conversation' && isReservedConversationId(conversationId)) {
    return reservedConversationIdError(conversationId);
  }

  const { effectiveScope, normalizedWs } = validated;
  const filePath = getSessionStorePath(dataDir);
  return enqueueFileTx(filePath, async () => {
    const nowDate = now instanceof Date ? now : new Date(now);
    const nowMs = nowDate.getTime();
    const updatedAt = nowDate.toISOString();

    const store = await readSessionStore(dataDir);
    const sessions = pruneStaleSessions(store.sessions, nowMs);
    const convId = isNonEmptyString(conversationId) ? conversationId.trim() : '';
    const scopeKey = resolveScopeKey({
      conversationId: convId,
      workspace: normalizedWs ?? '',
      scope: effectiveScope,
      hostId,
    });
    const nextEnabled = Boolean(enabled);

    let clearedConversationOverride = false;
    if (
      effectiveScope === 'workspace'
      && convId
      && isPlainObject(sessions[convId])
      && (sessions[convId].enabled === true) !== nextEnabled
    ) {
      delete sessions[convId];
      clearedConversationOverride = true;
    }

    const entry = {
      enabled: nextEnabled,
      updatedAt,
      updatedBy: isNonEmptyString(updatedBy) ? updatedBy.trim() : 'unknown',
      ...(normalizedWs ? { workspace: normalizedWs } : {}),
    };
    sessions[scopeKey] = entry;

    const nextStore = {
      version: SESSION_STORE_VERSION,
      defaultEnabled: store.defaultEnabled === true,
      sessions,
    };

    await atomicWriteJson(filePath, nextStore, { spaces: 2 });

    const wsKey = buildWorkspaceScopeKey(normalizedWs, hostId);
    const wsEntry = wsKey && isEntryFresh(sessions[wsKey], nowMs) ? sessions[wsKey] : null;
    const matchedScope = scopeOfKey(scopeKey);
    const scopeFallback = matchedScope !== effectiveScope;
    return {
      ok: true,
      enabled: entry.enabled,
      scope: matchedScope,
      requestedScope: effectiveScope,
      scopeFallback,
      ...(scopeFallback ? { scopeFallbackReason: 'conversation_id_required' } : {}),
      scopeKey,
      workspaceEnabled: wsEntry ? wsEntry.enabled === true : false,
      workspaceScopeKey: wsKey,
      clearedConversationOverride,
      updatedAt,
      entry,
    };
  });
}
