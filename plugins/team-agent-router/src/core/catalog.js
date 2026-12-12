import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_BUILTIN_DIR,
  DEFAULT_PACKAGE_DIR,
  NON_DIVISION_DIRS,
  createPromptRegistry,
  parseFrontmatter,
} from './prompt-registry.js';

export const CATALOG_SCHEMA_VERSION = 1;
export {
  DEFAULT_PACKAGE_DIR,
  NON_DIVISION_DIRS,
  parseFrontmatter,
};

export async function loadCatalog({
  localDirs = [],
  packageDir = DEFAULT_PACKAGE_DIR,
  dataDir = null,
  workspace = '',
  config = null,
} = {}) {
  const builtinDir = packageDir === DEFAULT_PACKAGE_DIR
    ? DEFAULT_BUILTIN_DIR
    : path.join(packageDir, 'prompts', 'default');

  const dirSources = (Array.isArray(localDirs) ? localDirs : []).map((dir, i) => ({
    id: `local-${i}`,
    mode: 'link',
    path: String(dir),
    enabled: true,
  }));

  const effectiveConfig = config
    ? {
        ...config,
        prompts: {
          fallbackMode: 'always-include',
          sources: [...(config.prompts?.sources ?? []), ...dirSources],
        },
      }
    : {
        prompts: {
          fallbackMode: 'always-include',
          sources: dirSources,
        },
      };

  const registry = createPromptRegistry({
    builtinDir,
    dataDir,
    configProvider: () => effectiveConfig,
  });

  const roster = await registry.resolveActiveRoster({ workspace });
  return {
    agents: roster.agents,
    divisions: roster.divisions,
    errors: roster.errors,
    activeMode: roster.activeMode,
    fallbackMode: roster.fallbackMode,
    generation: roster.generation,
    source: { name: roster.activeMode, commit: null },
    meta: { activeMode: roster.activeMode, generation: roster.generation },
    packageDir,
  };
}

export function listDivisions(catalog) {
  const divisions = (catalog?.divisions ?? []).map((d) => ({
    name: d.name,
    label: d.label,
    labelEn: d.labelEn ?? null,
    tagline: d.tagline ?? null,
    count: d.count ?? d.agents?.length ?? 0,
  }));
  return {
    total: divisions.length,
    ...(catalog?.activeMode ? { activeMode: catalog.activeMode } : {}),
    divisions,
  };
}

function scoreMember(entry, tokens, normalizedQuery) {
  const keyLower = entry.key.toLowerCase();
  const slugLower = entry.slug.toLowerCase();
  const nameLower = String(entry.name ?? '').toLowerCase();
  const descLower = String(entry.description ?? '').toLowerCase();
  const whenLower = String(entry.whenToUse ?? '').toLowerCase();
  const divLower = entry.division.toLowerCase();

  let score = 0;
  if (keyLower === normalizedQuery || slugLower === normalizedQuery) score += 100;
  if (nameLower === normalizedQuery) score += 90;

  for (const token of tokens) {
    let matched = false;
    if (keyLower.includes(token)) { score += 25; matched = true; }
    if (nameLower.includes(token)) { score += 20; matched = true; }
    if (divLower.includes(token)) { score += 10; matched = true; }
    if (whenLower.includes(token)) { score += 8; matched = true; }
    if (descLower.includes(token)) { score += 5; matched = true; }
    if (!matched) return 0;
  }

  return score;
}

export function searchCatalog(catalog, { query = '', division = '', limit = 10 } = {}) {
  const normalizedDiv = String(division ?? '').trim().toLowerCase();
  const normalizedQuery = String(query ?? '').trim().toLowerCase();
  const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 50) : 10;

  let candidates = catalog?.agents instanceof Map
    ? [...catalog.agents.values()]
    : [];

  if (normalizedDiv) {
    candidates = candidates.filter((entry) => entry.division.toLowerCase() === normalizedDiv);
  }

  if (normalizedQuery) {
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    const scored = [];
    for (const entry of candidates) {
      const score = scoreMember(entry, tokens, normalizedQuery);
      if (score > 0) scored.push({ entry, score });
    }
    scored.sort((a, b) => (b.score - a.score) || (a.entry.key < b.entry.key ? -1 : a.entry.key > b.entry.key ? 1 : 0));
    candidates = scored.map((item) => item.entry);
  } else {
    candidates.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  const members = candidates.slice(0, safeLimit).map((entry) => ({
    key: entry.key,
    division: entry.division,
    slug: entry.slug,
    name: entry.name,
    description: entry.description,
    whenToUse: entry.whenToUse,
    origin: entry.origin,
  }));

  return {
    total: candidates.length,
    ...(catalog?.activeMode ? { activeMode: catalog.activeMode } : {}),
    members,
  };
}

export async function readAgentPersona(entry) {
  if (!entry || typeof entry.personaPath !== 'string') {
    throw new Error(`readAgentPersona: entry has no personaPath (${entry?.key ?? 'null'})`);
  }
  const text = await fs.readFile(entry.personaPath, 'utf8');
  const fm = parseFrontmatter(text);
  return fm ? fm.body : text.replace(/^\uFEFF/, '');
}
