import fs from 'node:fs/promises';

export const RULE_TABLE_SCHEMA_VERSION = 1;
export const RULE_ID_RE = /^[a-z0-9-]+$/;

const TABLE_FIELDS = ['schemaVersion', 'rules', 'note', '_note'];
const RULE_FIELDS = ['id', 'title', 'summary', 'match', 'members', 'default', 'note'];
const MEMBER_FIELDS = ['key', 'role', 'activation'];

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;
const isCatalogKey = (v) => isNonEmptyString(v) && /^[^\s/]+\/[^\s/]+$/.test(v);

export function parseRuleTable(data, { sourcePath = null } = {}) {
  const errors = [];
  const rules = [];
  const fail = (at, field, message) => {
    errors.push({ path: at, field, message, ...(sourcePath ? { file: sourcePath } : {}) });
  };

  if (!isPlainObject(data)) {
    fail('', '$', 'rule table must be a JSON object { schemaVersion: 1, rules: [...] }');
    return { ok: false, rules, errors };
  }

  if (data.schemaVersion !== RULE_TABLE_SCHEMA_VERSION) {
    fail('schemaVersion', 'schemaVersion', `unsupported schemaVersion ${JSON.stringify(data.schemaVersion)}`);
  }

  for (const key of Object.keys(data)) {
    if (!TABLE_FIELDS.includes(key)) {
      fail(key, key, `unknown key "${key}"`);
    }
  }

  if (!Array.isArray(data.rules)) {
    fail('rules', 'rules', 'rules must be an array');
    return { ok: false, rules, errors };
  }

  if (data.rules.length === 0) {
    fail('rules', 'rules', 'rules must contain at least one rule');
  }

  const seenIds = new Set();
  data.rules.forEach((rule, i) => {
    const at = `rules[${i}]`;
    if (!isPlainObject(rule)) {
      fail(at, 'rule', 'rule must be an object');
      return;
    }

    for (const key of Object.keys(rule)) {
      if (!RULE_FIELDS.includes(key)) fail(`${at}.${key}`, key, `unknown rule field "${key}"`);
    }

    if (typeof rule.id !== 'string' || !RULE_ID_RE.test(rule.id)) {
      fail(`${at}.id`, 'id', `id must match ${RULE_ID_RE.source}`);
    } else if (seenIds.has(rule.id)) {
      fail(`${at}.id`, 'id', `duplicate rule id "${rule.id}"`);
    } else {
      seenIds.add(rule.id);
    }

    if (!isNonEmptyString(rule.title)) fail(`${at}.title`, 'title', 'title must be a non-empty string');
    if (!isNonEmptyString(rule.summary)) fail(`${at}.summary`, 'summary', 'summary must be a non-empty string');

    let match = null;
    if (rule.match !== undefined && rule.match !== null) {
      if (!isPlainObject(rule.match)) {
        fail(`${at}.match`, 'match', 'match must be { keywords: string[] }');
      } else {
        for (const key of Object.keys(rule.match)) {
          if (key !== 'keywords') fail(`${at}.match.${key}`, key, `unknown match field "${key}"`);
        }
        const kw = rule.match.keywords;
        if (!Array.isArray(kw) || kw.length === 0 || kw.some((k) => !isNonEmptyString(k))) {
          fail(`${at}.match.keywords`, 'keywords', 'keywords must be a non-empty array of non-empty strings');
        } else {
          match = { keywords: [...kw] };
        }
      }
    }

    const members = [];
    if (!Array.isArray(rule.members) || rule.members.length === 0) {
      fail(`${at}.members`, 'members', 'members must be a non-empty array');
    } else {
      rule.members.forEach((m, j) => {
        const mat = `${at}.members[${j}]`;
        if (!isPlainObject(m)) {
          fail(mat, 'members', 'member must be an object');
          return;
        }
        for (const key of Object.keys(m)) {
          if (!MEMBER_FIELDS.includes(key)) fail(`${mat}.${key}`, key, `unknown member field "${key}"`);
        }
        if (!isCatalogKey(m.key)) {
          fail(`${mat}.key`, 'key', `key must be "<division>/<slug>", got ${JSON.stringify(m.key ?? null)}`);
          return;
        }
        for (const f of ['role', 'activation']) {
          if (m[f] !== undefined && m[f] !== null && !isNonEmptyString(m[f])) {
            fail(`${mat}.${f}`, f, `${f} must be a non-empty string when given`);
          }
        }
        members.push({
          key: m.key,
          role: isNonEmptyString(m.role) ? m.role : null,
          activation: isNonEmptyString(m.activation) ? m.activation : null,
        });
      });
    }

    const keys = members.map((m) => m.key);
    if (keys.some((k, j) => keys.indexOf(k) !== j)) {
      fail(`${at}.members`, 'members', `duplicate member key within rule "${String(rule.id)}"`);
    }

    let def = keys[0] ?? null;
    if (rule.default !== undefined && rule.default !== null) {
      if (!keys.includes(rule.default)) {
        fail(`${at}.default`, 'default', `default "${rule.default}" is not a member of rule "${String(rule.id)}"`);
      } else {
        def = rule.default;
      }
    }

    rules.push({
      id: typeof rule.id === 'string' ? rule.id : String(rule.id),
      title: rule.title,
      summary: rule.summary,
      match,
      members,
      default: def,
    });
  });

  return { ok: errors.length === 0, rules, errors };
}

export async function loadRuleTable(filePath) {
  if (!isNonEmptyString(filePath)) {
    return {
      ok: false,
      rules: [],
      errors: [{ path: null, field: 'file', message: 'rule table path is empty' }],
      file: null,
    };
  }
  let text;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    return {
      ok: false,
      rules: [],
      errors: [{ path: filePath, field: 'file', message: `cannot read rule table: ${err.message}` }],
      file: filePath,
    };
  }
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    return {
      ok: false,
      rules: [],
      errors: [{ path: filePath, field: 'file', message: `rule table is not valid JSON: ${err.message}` }],
      file: filePath,
    };
  }
  const parsed = parseRuleTable(data, { sourcePath: filePath });
  return {
    ok: parsed.ok,
    rules: parsed.ok ? parsed.rules : [],
    errors: parsed.errors,
    file: filePath,
  };
}

export function matchRule(rules, { taskDescription = '', prompt = '' } = {}) {
  const haystacks = [taskDescription, prompt].map((s) => String(s ?? '').toLowerCase());
  for (const rule of rules ?? []) {
    const keywords = rule?.match?.keywords ?? [];
    if (keywords.length === 0) continue;
    if (keywords.some((kw) => isNonEmptyString(kw) && haystacks.some((h) => h.includes(kw.toLowerCase())))) {
      return rule;
    }
  }
  return null;
}

function resolveFallback(catalog, selection, reason) {
  const fallbackMode = selection?.fallback ?? 'reject';
  if (fallbackMode === 'default') {
    const defaultKey = selection?.defaultAgent;
    let defaultMember = defaultKey ? catalog?.agents?.get(defaultKey) : null;
    if (!defaultMember && catalog?.activeMode === 'builtin-fallback') {
      defaultMember = catalog?.agents?.get('builtin/implementer') ?? null;
    }
    if (defaultMember) {
      return {
        ok: true,
        member: defaultMember,
        selectionSource: 'fallback-default',
        matchedRuleId: null,
        error: null,
      };
    }
    return {
      ok: false,
      member: null,
      selectionSource: null,
      matchedRuleId: null,
      error: `${reason}; fallback defaultAgent "${defaultKey ?? ''}" not found in catalog`,
    };
  }
  return {
    ok: false,
    member: null,
    selectionSource: null,
    matchedRuleId: null,
    error: reason,
  };
}

export function selectMember({
  catalog,
  rules = [],
  selection = {},
  agent = '',
  taskDescription = '',
} = {}) {
  const mode = selection?.mode ?? 'self-judge';
  const requestedKey = typeof agent === 'string' ? agent.trim() : '';

  if (mode === 'fixed-default') {
    const defaultKey = selection?.defaultAgent;
    let member = defaultKey ? catalog?.agents?.get(defaultKey) : null;
    if (!member && catalog?.activeMode === 'builtin-fallback') {
      member = catalog?.agents?.get('builtin/implementer') ?? null;
    }
    if (!member) {
      return {
        ok: false,
        member: null,
        selectionSource: null,
        matchedRuleId: null,
        error: `fixed-default agent "${defaultKey ?? ''}" not found in catalog`,
      };
    }
    return {
      ok: true,
      member,
      selectionSource: 'fixed-default',
      matchedRuleId: null,
      error: null,
    };
  }

  if (mode === 'rule-table') {
    if (requestedKey) {
      const explicitMember = catalog?.agents?.get(requestedKey);
      if (explicitMember) {
        return {
          ok: true,
          member: explicitMember,
          selectionSource: 'rule-table-explicit',
          matchedRuleId: null,
          error: null,
        };
      }
      return resolveFallback(catalog, selection, `agent "${requestedKey}" not found in catalog`);
    }

    const matched = matchRule(rules, { taskDescription });
    if (matched) {
      const member = catalog?.agents?.get(matched.default);
      if (member) {
        return {
          ok: true,
          member,
          selectionSource: 'rule-table',
          matchedRuleId: matched.id,
          error: null,
        };
      }
      return resolveFallback(catalog, selection, `matched rule "${matched.id}" default "${matched.default}" not found in catalog`);
    }

    return resolveFallback(catalog, selection, 'no rule matched taskDescription');
  }

  // Default: self-judge
  if (!requestedKey) {
    return resolveFallback(catalog, selection, 'self-judge mode requires an explicit agent key ("<division>/<slug>")');
  }

  const member = catalog?.agents?.get(requestedKey);
  if (!member) {
    return resolveFallback(catalog, selection, `agent "${requestedKey}" not found in catalog`);
  }

  return {
    ok: true,
    member,
    selectionSource: 'self-judge',
    matchedRuleId: null,
    error: null,
  };
}
