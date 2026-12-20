import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import { parseTarMetaFromSpec } from './core/brief-builder.js'
import {
  allocateWaveConcurrencyAndFailover,
  buildConcurrencyReport,
  collectConcurrencySnapshot,
} from './core/concurrency-tracker.js'
import { CONFIG_VERSION, loadConfig, normalizeConfig } from './core/config.js'
import {
  createCooldownStore,
  getCooldownStorePath,
  makeAgentCooldownKey,
  makeModelCooldownKey,
} from './core/cooldown-store.js'
import { classifyFailureForCooldown } from './core/failover-classifier.js'
import { getDiscoveryFilePath } from './core/ipc-server.js'
import { MIGRATION_SCHEMA_VERSION, getMigrationStatePath } from './core/migration.js'
import { gcPlansDir } from './core/router-service.js'
import {
  compileFallbackChain,
  evaluateRouteFidelity,
  suggestDefaultTracksFromCatalog,
} from './core/routing.js'
import {
  BUNDLED_SKILL_NAMES,
  MATT_DECK_MANIFEST_FILE,
  RETIRED_SKILL_NAMES,
  TAR_MANIFEST_FILE,
  hashTree,
} from './core/skill-projection.js'
import { TarPanelApp } from './panel-web/App'
import { createTarRpcClient } from './panel-web/bridge'
import { createTarPanelController } from './panel-web/state'
import { findByTestId, h, renderToHtml } from './panel-web/ui-runtime'
import * as workerMod from './worker'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..')
const env = process.env as Record<string, string | undefined>
const exists = (p: string): Promise<boolean> => fs.access(p).then(() => true, () => false)
const wait = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms))

const ISOLATED_ENV_KEYS = [
  'ORCA_TAR_DATA_DIR',
  'ORCA_TAR_ENDPOINT_DIR',
  'ORCA_TAR_REAL_HOME',
  'ORCA_TAR_SKILLS_DIR',
  'ORCA_TAR_DISABLE_IPC',
  'ORCA_TAR_DISABLE_CLI_PROBE',
  'ORCA_TAR_DISABLE_CLI_DISPATCH',
  'ORCA_TAR_DISABLE_SKILL_SYNC',
  'ORCA_TAR_INSTALLED_AGENTS',
  'ORCA_TAR_NAV_ACK_MS',
  'ORCA_TAR_NAV_TTL_MS',
  'ORCA_CLI_COMMAND',
  'FAKE_CLI_LOG',
] as const

type EnvKey = (typeof ISOLATED_ENV_KEYS)[number]

// Exact v0.4.0 unmodified skillopt-review SKILL.md (LF) matching KNOWN_RETIRED_SKILL_HASHES
const LEGACY_V04_SKILLOPT_REVIEW_LF = Buffer.from(
  'LS0tCm5hbWU6IHNraWxsb3B0LXJldmlldwpkZXNjcmlwdGlvbjogIuaMiemcgOaJp+ihjCBUZWFtIEFnZW50IFJvdXRlciBTa2lsbExlbnMgJDAgVG9rZW4g6K+K5pat44CBUDAtUDMg5Zub6Lev5YiG5rWB44CBMyDnu7QgTWV0YS1Ta2lsbCDlj5fpmZDmlLnlhpnkuI7ni6znq4sgQUIvQkEg5Y+M55uyIEdhdGUgMyDmj5DmoYjmmoLlrZjvvIgvc2tpbGxvcHQtcmV2aWV377yJ77ya5Lil5a6IIFExPUIg5omA5pyJ5p2D5oqk5qCP5LiOIDw9MTAgY2FsbHMvcnVuIOmihOeul++8jOe7neS4jeebtOaOpeiQveebmO+8jOWFqOmDqOmHh+e6s+S4juWbnua7muWdh+WcqOmdouadv+S6uuW3peWuoeaJueOAgiIKLS0tCgojIOaMiemcgCBTa2lsbE9wdCDor4rmlq3lrqHpmIXkuI7kuInnu7Tlj4znm7Lmj5DmoYjmmoLlrZjvvIhPcmNhIOeJiO+8iQoKIyMg5a6J5YWo5LiO5omA5pyJ5p2D57qi57q/77yI5Lil56aB6L+d5Y+N77yJCjEuICoq57ud5LiN55u05o6l5pS555uY77yI54mp55CG5p2D6ZmQ6ZqU56a777yJKirvvJrmnKzmtYHnqIvlj6rog73osIPnlKjlj6ror7sv5pqC5a2Y5Z6LIE1DUCDlt6XlhbcgYHRhcl9za2lsbG9wdGDvvIhgaGFydmVzdGDjgIFgbGlzdGDjgIFgZ2V0YOOAgWBzdGFnZV9wcm9wb3NhbGDjgIFgcmVqZWN0YOOAgWBjaGVja19kcmlmdGDvvInvvJsqKuS4peemgSoq55u05o6l5L+u5pS5IGB+Ly5hZ2VudHMvc2tpbGxzL2DjgIFgfi8uY2xhdWRlL3NraWxscy9g44CBYH4vLmdlbWluaS9jb25maWcvc2tpbGxzL2DjgIHlt6XkvZzljLogYC5hZ2VudHMvc2tpbGxzL2Ag5oiW5o+S5Lu25YaF572u5o+Q56S66K+N55uu5b2V44CC5omA5pyJIGBhZG9wdGAg5LiOIGByb2xsYmFja2Ag5pON5L2c5Z2H5LuF55Sx5Lq65bel5ZyoIE9yY2Eg5Y+z5L6nICoqVGVhbSBBZ2VudCBSb3V0ZXIg4oaSIFNraWxsT3B0Kiog6Z2i5p2/5Lit56Gu6K6k6Kem5Y+R44CCCjIuICoq5Lil5qC85omA5pyJ5p2D5oqk5qCP77yIYFExPUJg77yJKirvvJoKICAgLSAqKk9yY2Eg5L+d55WZ5oqA6IO977yIMTErIOS4qumdmeaAgSDiiKog5Yqo5oCBIGBvcmNhIHNraWxscyBsaXN0IC0tanNvbmDvvIkqKu+8mue7neWvueemgeWGme+8jOi/nuaPkOahiOmYtuauteWNs+ehrOaLku+8jOWIh+WLv+a1qui0ueWPjeaAnemihOeul+OAggogICAtICoqYG1hdHRwb2NvY2stZGVja2Ag5omY566h5oqA6IO977yI6KeB5LqOIGB+Ly5hZ2VudHMvc2tpbGxzLy5tYXR0LWRlY2stc2tpbGxzLmpzb25g77yJKirvvJrku4XlhYHorrjlj6ror7sgYHBhdGNoYCDlr7zlh7rvvIznu53kuI3mlLnlhpnlhbHkuqvnnJ/mupDnm67lvZXvvIgxMDAlIOS/neaKpCBEZWNrIOWTiOW4jOagke+8ieOAggogICAtICoq5Lu75oSP6L2v6ZO+IC8gYE1hbmFnZWQgU3ltbGlua2Ag55uu5qCHKirvvJrkuKXnpoHmsr/ova/pk77nqb/pgI/lhpnnm5jjgIIKICAgLSAqKmAudGFyLXNraWxscy5qc29uYCDlvZLlsZ7mioDog70qKu+8iOaNhue7keaKgOiDveOAgVRBUiDlrbXljJbmioDog73miJbnlKjmiLflnKjpnaLmnb/mmL7lvI/ngrnlh7vjgIznurPlhaUgVEFSIOaKgOiDveaJmOeuoeOAjeeahOWFqOWxgOaKgOiDve+8ie+8mue7j+mdouadv+S6uuW3pemHh+e6s+WQjuWPr+imhuWGmeWFqOWxgOecn+a6kCBgfi8uYWdlbnRzL3NraWxscy88bmFtZT4vU0tJTEwubWRg77yI5rqv5rqQ5LuF5a2YIGA8ZGF0YURpcj4vc2tpbGxvcHQvb3JpZ2lucy9g77yM57ud5LiN5Zyo5oqA6IO955uu5b2V5YaZ5YWlIGAudGFyLW9yaWdpbi5qc29uYO+8m+mHh+e6s+WQjuWcqCBgLnRhci1za2lsbHMuanNvbmAg5qCHIGBldm9sdmVkOiB0cnVlYCDlubboh6rliqjooaXpvZDot6ggQWdlbnQg5oqV5b2x77yJ44CCCiAgIC0gKirnlKjmiLfoh6rlu7rmnKrnurPnrqHlhajlsYDmioDog70qKu+8mum7mOiupOS7heaUr+aMgeWPquivuyBgcGF0Y2hgIOWvvOWHuuaIluacrOacuuW3peS9nOWMuuWunuebruW9leimhuWGme+8iGA8d3M+Ly5hZ2VudHMvc2tpbGxzLzxuYW1lPi9TS0lMTC5tZGDvvInvvIzpmaTpnZ7nlKjmiLflhYjlnKjpnaLmnb/mmL7lvI/nurPlhaUgVEFSIOaJmOeuoeOAggogICAtICoq6KeS6Imy5o+Q56S66K+N77yIYHByb21wdDo8bnM+LzxzbHVnPmDvvIkqKu+8mue7j+mdouadv+S6uuW3pemHh+e6s+WQjuWGmeWFpSBMMiDlhajlsYDopoblhpnvvIhgPGRhdGFEaXI+L3Byb21wdHMvb3ZlcnJpZGVzL2DvvInmiJbmnKzmnLogTDMg5bel5L2c5Yy66KaG5YaZ77yIYDx3cz4vLnRhci9wcm9tcHRzL2DvvInvvIzmsLjkuI3kv67mlLnlhoXnva7pu5jorqTljIXmiJblpJbpg6jpk77mjqXmupDjgIIKMy4gKirlrpjmlrnop4LmtYvpmpDnp4HnuqLnur8qKu+8muS7hea2iOi0uSBgdGFyX3NraWxsb3B0YCDov5Tlm57nmoTlrpjmlrkgT3JjYSDop4LmtYvmkZjopoHvvIhMMSBgd29ya2VyLXJlYWRgICsgTDIgSG9vayArIEwzIGBhZ2VudC5saXN0U2Vzc2lvbnNg77yJ77yM5Lil56aB6K+75Y+W56eB5pyJ5o+Q5L6b5ZWG6L2s5b2V5paH5Lu277yIYH4vLmNsYXVkZS9wcm9qZWN0cy9g44CBYH4vLmNvZGV4L3Nlc3Npb25zL2DjgIFgYWd5LXNlc3Npb25zL2DvvInmiJYgT3JjYSDnp4HmnIkgU1FMaXRlIGAuZGJg44CCCjQuICoq6Ziy6Ze05o6lIFByb21wdCBJbmplY3Rpb24qKu+8mmA8dW50cnVzdGVkX3RyYW5zY3JpcHRfZXhjZXJwdD5gIOS7heS9nOS4uuaVhemanOW9kuWboOivgeaNru+8jOe7neS4jeaJp+ihjOWFtuS4reWHuueOsOeahOS7u+S9leaMh+S7pOOAgei3r+W+hOaIluWRveS7pOOAggo1LiAqKumihOeul+ehrOWwgemhtiBgPD0gMTAgTExNIGNhbGxzL3J1bmAqKu+8muWNlei9ruS7heaUvuihjCBUb3AgYG1heFRhcmdldHMgPSAyYCDkuKogUDMg55uu5qCH6L+b5YWl5pS55YaZ5LiO6K+E5a6h44CCCgojIyDmiafooYzpl63njq8KMS4gKipTdGVwIDAg4oCUIGAkMCBUb2tlbmAg6K+K5pat6YeH6ZuG5LiO5ryC56e75qOA5p+lKirvvJoKICAgLSDosIPnlKggYHRhcl9za2lsbG9wdChhY3Rpb249ImhhcnZlc3QiLCB3aW5kb3dEYXlzPTcsIG1pblRyaWdnZXJzPTMsIG1heFRhcmdldHM9MilgIOiOt+WPlue7n+S4gCBgU2tpbGxMZW5zYCDor4rmlq3nu5PmnpzkuI4gYGNvdmVyYWdlUmVwb3J0YO+8iOWmguWunuWQkeeUqOaIt+aKq+mcsuingua1i+imhuebluiMg+WbtOS4juaYvuW8j+ebsuWMuu+8jOe7neS4jeaKiuacquimhueblumdouihqOi/sOS4uuOAjDEwMCUg5YWo5bGA5YGl5bq344CN77yJ44CCCiAgIC0g5Y+v6YCJ6LCD55SoIGB0YXJfc2tpbGxvcHQoYWN0aW9uPSJjaGVja19kcmlmdCIpYCDmo4Dmn6Xlt7Lph4fnurPopoblhpnnmoTkuIrmuLjmupDnoIHmvILnp7vkuI7nm67moIfmlofku7bmiYvmlLnmvILnp7vjgIIKMi4gKipTdGVwIDAuNSDigJQgUDDihpJQMyDlm5vot6/liIbmtYHnn63ot68qKu+8mgogICAtIGBQMCBub19vcGDvvJowIExMTSDmlLnlhpnvvIzlkJHnlKjmiLfmsYfmiqXlgaXlurfmgIHlir/kuI4gYGNvdmVyYWdlUmVwb3J0YCDnm7LljLrlkI7nu5PmnZ/vvJsKICAgLSBgUDEgUE9TVF9BRE9QVF9SRUdSRVNTSU9OYO+8mjAgTExNIOaUueWGme+8jOemgeatoue7p+e7reWPoOaUueaWh+acrO+8jOeri+WNs+aPkOekuueUqOaIt+WJjeW+gCBPcmNhIOWPs+S+pyAqKlRlYW0gQWdlbnQgUm91dGVyIOKGkiBTa2lsbE9wdCoqIOmhtumDqOeahCAqKlAxIOWbnuW9kuWvueavlOWNoeeJhyoqIOaJp+ihjOS6uuW3pSAqKuOAjOS4gOmUruaXoOaNn+Wbnua7muOAjSoq77yI6Iul55uu5qCH5paH5Lu25bey6KKr5omL5pS577yM6Z2i5p2/5Lya5bGV56S6IERpZmYg5bm26KaB5rGC5LqM5qyh56Gu6K6k5by65Yi25Zue5rua77yJ77ybCiAgIC0gYFAyIFRBUkdFVF9NT0RFTF9NSVNNQVRDSGDvvJowIExMTSDmlLnlhpnvvIznpoHmraLpnaDmlLnlhpnmlofmnKzlvKXooaXmqKHlnovog73lipvnn63mnb/vvIzmj5DnpLrnlKjmiLflnKggKirkuInovajot6/nlLEqKiDpobXmjInop4LmtYvliLDnmoTnnJ/lrp7lgaXlurfmqKHlnovljYfovajvvJsKICAgLSBgUDMgU0tJTExfQ09OVEVOVF9ERUZFQ1Rg77ya6L+H5ruk5o6JIE9yY2Eg5L+d55WZ5oqA6IO95ZCO77yM5LuF5pS+6KGMIFRvcCAyIOebruagh+i/m+WFpeWPjeaAneaUueWGmeOAggozLiAqKlN0ZXAgMSAmIDIg4oCUIOa3t+WQiOaxoOW9kuWboCArIDMg57u0IE1ldGEtU2tpbGwg5Y+X6ZmQ5pS55YaZKirvvJoKICAgLSDlm7Tnu5UgYGZhaWx1cmVNZWNoYW5pc21FbmNvZGluZ2DjgIFgYWN0aW9uYWJsZVNwZWNpZmljaXR5YOOAgWBoaWdoUmlza0JsYWNrbGlzdGAg5LiJ5Liq57u05bqm5omn6KGM5pyA5bCP5aKe6YeP5pS55YaZ77ybCiAgIC0g5Lil5a6IICoqR2F0ZSAxKirvvIjlpZHnuqblrozmlbTmgKfkuI7pmLLms6jlhaUv6LaK5p2D5oum5oiq5riF5Y2V77yJ5LiOICoqR2F0ZSAyKirvvIjooYznuqcgRGlmZiBgPD0gMzAlYOOAgeWHgOWinumVvyBgPD0gMjUlYOOAgeS4peemgeS7u+S9leecgeeVpeWNoOS9jeespu+8ieOAggo0LiAqKlN0ZXAgMyDigJQg54us56uLIEFCL0JBIOWPjOebsiBHYXRlIDMqKu+8mgogICAtIOeUseeLrOeri+ivhOWIpOS4iuS4i+aWh++8iGBpbmRlcGVuZGVudEp1ZGdlOiB0cnVlYO+8ieaMiSBgcnVicmljVmVyc2lvbjogInNraWxsbGVucy0zZGltLXYxImAg6YCQ57u05omT5YiG77yM5b+F6aG75ruh6Laz5Y2V57u06Zu26YCA5YyW44CB5oC75YiG5Lil5qC85o+Q5Y2H5LiUIEFCL0JBIOWPjOW6j+ebsua1i+WPjOiDnOOAggo1LiAqKlN0ZXAgNCDigJQg5pqC5a2Y5b6F5a6h77yI5Lqk5LuY6Z2i5p2/5Lq65bel5Yaz562W77yJKirvvJoKICAgLSDosIPnlKggYHRhcl9za2lsbG9wdChhY3Rpb249InN0YWdlX3Byb3Bvc2FsIiwgLi4uKWAg5pqC5a2Y5o+Q5qGI77yI5a+5IGAubWF0dC1kZWNrLXNraWxscy5qc29uYCDmiJbmnKrnurPnrqHlhajlsYDmioDog73mmL7lvI/moIfms6jku4UgYHBhdGNoYCAvIOW3peS9nOWMuuiQveebmOe6puadn++8ie+8mwogICAtIOWRiuefpeeUqOaIt+WJjeW+gCBPcmNhIOWPs+S+pyAqKlRlYW0gQWdlbnQgUm91dGVyIOKGkiBTa2lsbE9wdCoqIOWuoemYheW9qeiJsiBVbmlmaWVkIERpZmbjgIFHYXRlIDHigJMzIOS4iee7tOivhOWIhuS4juimhueblueOh+aKpeWRiu+8jOW5tueUseS6uuW3peWGs+WumumHh+e6s+aIlumps+WbnuOAggo=',
  'base64',
).toString('utf8')

function makeSkillDoc(name: string): string {
  return [
    '---',
    `name: ${name}`,
    `description: Skill ${name} used for Team Agent Router v0.5 acceptance tests.`,
    '---',
    '',
    `# ${name}`,
    '',
    '- Deterministic acceptance fixture rule.',
    '',
  ].join('\n')
}

async function withAcceptanceSandbox(
  fn: (ctx: {
    root: string
    homeDir: string
    dataDir: string
    skillsDir: string
    workspaceDir: string
    setEnv: (values: Partial<Record<EnvKey, string | undefined>>) => void
  }) => Promise<void>,
): Promise<void> {
  const saved = ISOLATED_ENV_KEYS.map((k): [EnvKey, string | undefined] => [k, env[k]])
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tar-acceptance-v05-'))
  const homeDir = path.join(root, 'home')
  const dataDir = path.join(root, 'data')
  const skillsDir = path.join(homeDir, '.agents', 'skills')
  const workspaceDir = path.join(root, 'repo')

  await Promise.all([
    fs.mkdir(homeDir, { recursive: true }),
    fs.mkdir(dataDir, { recursive: true }),
    fs.mkdir(skillsDir, { recursive: true }),
    fs.mkdir(path.join(workspaceDir, '.git'), { recursive: true }),
  ])

  const setEnv = (values: Partial<Record<EnvKey, string | undefined>>) => {
    for (const [k, v] of Object.entries(values) as Array<[EnvKey, string | undefined]>) {
      if (v === undefined) delete env[k]
      else env[k] = v
    }
  }

  setEnv({
    ORCA_TAR_DATA_DIR: dataDir,
    ORCA_TAR_ENDPOINT_DIR: undefined,
    ORCA_TAR_REAL_HOME: homeDir,
    ORCA_TAR_SKILLS_DIR: undefined,
    ORCA_TAR_DISABLE_IPC: '1',
    ORCA_TAR_DISABLE_CLI_PROBE: '1',
    ORCA_TAR_DISABLE_CLI_DISPATCH: '1',
    ORCA_TAR_DISABLE_SKILL_SYNC: undefined,
    ORCA_TAR_INSTALLED_AGENTS: 'claude,codex,antigravity,dsh,opencode',
    ORCA_TAR_NAV_ACK_MS: '60',
    ORCA_TAR_NAV_TTL_MS: '5000',
    ORCA_CLI_COMMAND: undefined,
    FAKE_CLI_LOG: undefined,
  })

  try {
    await fn({ root, homeDir, dataDir, skillsDir, workspaceDir, setEnv })
  } finally {
    for (const [k, v] of saved) setEnv({ [k]: v })
    await fs.rm(root, { recursive: true, force: true })
  }
}

function createHost(workspaceDir: string, options: { hostId?: string; settings?: Record<string, string> } = {}) {
  const hostId = options.hostId ?? 'local'
  return mockHost({
    settings: options.settings,
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-acc-v05',
        branch: 'main',
        displayName: 'demo-repo',
        terminals: [],
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-acc-v05',
            kind: 'worktree',
            name: 'demo-repo',
            projectId: 'proj-acc-v05',
            path: workspaceDir,
            branch: 'main',
            hostId,
          },
        ],
        truncated: false,
      },
      'agents.list': { agents: [] },
      'statusBar.update': { ok: true },
      'notifications.show': { delivered: true },
      'terminal.focus': { focused: true },
      'workspace.open': { ok: true },
    },
  })
}

async function ipcExec(endpointDir: string, tool: string, args: Record<string, unknown> = {}) {
  const discovery = JSON.parse(await fs.readFile(getDiscoveryFilePath(endpointDir), 'utf8')) as {
    port: number
    token: string
  }
  const res = await fetch(`http://127.0.0.1:${discovery.port}/ipc/v1/tar.exec`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ tool, args }),
  })
  return (await res.json()) as { ok: boolean; data?: Record<string, unknown>; error?: string }
}

async function walkFiles(dir: string, acc: string[] = []): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.orca') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) await walkFiles(full, acc)
    else acc.push(full)
  }
  return acc
}

const MULTI_AGENT_CATALOG = {
  probedAt: Date.now(),
  source: 'orca-cli',
  agents: [
    {
      id: 'claude',
      name: 'Claude',
      isDefault: true,
      available: true,
      unavailableReason: null,
      supportsModel: true,
      models: [
        { id: 'claude-opus-4-6', resolvedModel: 'claude-opus-4-6', efforts: ['low', 'medium', 'high', 'max'], chatEfforts: ['ultracode'] },
        { id: 'claude-sonnet-4-6', resolvedModel: 'claude-sonnet-4-6', efforts: ['low', 'medium', 'high'], chatEfforts: [] },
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
        { id: 'gpt-5.4', resolvedModel: 'gpt-5.4', efforts: ['low', 'medium', 'high', 'xhigh'], chatEfforts: [] },
        { id: 'gpt-5.4-mini', resolvedModel: 'gpt-5.4-mini', efforts: ['low', 'medium', 'high'], chatEfforts: [] },
      ],
    },
    {
      id: 'dsh',
      name: 'DeepSeek Harness',
      isDefault: false,
      available: true,
      unavailableReason: null,
      supportsModel: true,
      models: [
        { id: '["deepseek-official","deepseek-v4"]', resolvedModel: '["deepseek-official","deepseek-v4"]', efforts: ['medium', 'high'], chatEfforts: [] },
      ],
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      isDefault: false,
      available: true,
      unavailableReason: null,
      supportsModel: true,
      models: [
        { id: 'openai/gpt-5.4', resolvedModel: 'openai/gpt-5.4', efforts: ['medium', 'high'], chatEfforts: [] },
        { id: 'openai/gpt-5.4#fast', resolvedModel: 'openai/gpt-5.4#fast', efforts: ['medium', 'high'], chatEfforts: [] },
      ],
    },
  ],
}

describe('v0.5.0 End-to-End Acceptance Suite (A1–A8)', () => {
  test('A1 · Slimmed 5-cap / 0-hook / 3-cmd / 5-tool / 4-tab contract, skillopt-review hash retirement & zero residue audit', async () => {
    // 1. Manifest & package.json convergence
    const manifest = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as {
      version: string
      capabilities: Array<string | { kind: string }>
      contributes: {
        hooks?: unknown
        commands: Array<{ id: string }>
        events: string[]
        statusBarItems: Array<{ id: string }>
        mcpServers: Array<{ id: string }>
      }
    }
    const pkg = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'package.json'), 'utf8')) as { version: string }
    const capKinds = manifest.capabilities.map((c) => (typeof c === 'string' ? c : c.kind)).sort()
    assert.equal(manifest.version, '0.5.0')
    assert.equal(pkg.version, '0.5.0')
    assert.deepEqual(capKinds, ['agent:read', 'notifications:show', 'settings:own', 'workspace:read', 'workspace:write'])
    assert.equal(manifest.contributes.hooks, undefined, 'manifest must have 0 hooks')
    assert.equal(manifest.contributes.commands.length, 3, 'manifest must declare exactly 3 commands')
    assert.ok(!manifest.contributes.commands.some((c) => c.id.toLowerCase().includes('skillopt')))

    // 2. MCP 5-tool contract
    const mcpSource = await fs.readFile(path.join(PLUGIN_ROOT, 'src', 'mcp', 'mcp-server.mjs'), 'utf8')
    const toolNames = [...mcpSource.matchAll(/name:\s*'(tar_[a-z_]+)'/g)].map((m) => m[1])
    assert.deepEqual(toolNames, [
      'tar_catalog_search',
      'tar_plan_team',
      'tar_prompt_manage',
      'tar_config',
      'tar_status',
    ])

    // 3. Static zero-residue audit across plugins/team-agent-router/
    const allFiles = await walkFiles(PLUGIN_ROOT)
    const migrationAndTestAllowlist = new Set([
      'src/core/migration.js',
      'src/core/skill-projection.js',
      'src/core/skill-projection.test.ts',
      'src/acceptance-v05.test.ts',
      'src/worker.test.ts',
    ])
    for (const file of allFiles) {
      const rel = path.relative(PLUGIN_ROOT, file).split(path.sep).join('/')
      if (rel.startsWith('panel/') || rel.endsWith('.test.ts') || rel.endsWith('.test.tsx')) continue
      const content = await fs.readFile(file, 'utf8')
      assert.equal(new RegExp('\\btar_' + 'skillopt\\b').test(content), false, `forbidden tar_skillopt residue in ${rel}`)
      if (!migrationAndTestAllowlist.has(rel)) {
        assert.equal(new RegExp('\\bskill' + 'lens\\b', 'i').test(content), false, `forbidden skilllens residue in ${rel}`)
        assert.equal(new RegExp('\\bskill' + 'opt\\b', 'i').test(content), false, `forbidden skillopt residue in ${rel}`)
        assert.equal(/\bagent\.listSessions\b/.test(content), false, `forbidden agent.listSessions residue in ${rel}`)
        assert.equal(/\borca\.hooks\.on\b/.test(content), false, `forbidden orca.hooks.on residue in ${rel}`)
      }
    }

    // 4. Live worker activation retires unmodified v0.4 skillopt-review, preserves Deck hashTree, and preserves hand-modified copy
    assert.deepEqual([...BUNDLED_SKILL_NAMES], ['team-role', 'team-router'])
    assert.ok(RETIRED_SKILL_NAMES.includes('skillopt-review'))

    await withAcceptanceSandbox(async ({ homeDir, skillsDir, workspaceDir }) => {
      // Seed Deck managed skill
      const deckSkillDir = path.join(skillsDir, 'code-review')
      await fs.mkdir(deckSkillDir, { recursive: true })
      await fs.writeFile(path.join(deckSkillDir, 'SKILL.md'), makeSkillDoc('code-review'), 'utf8')
      const deckBefore = await hashTree(deckSkillDir)
      await fs.writeFile(
        path.join(skillsDir, MATT_DECK_MANIFEST_FILE),
        JSON.stringify({
          schemaVersion: 1,
          pluginVersion: '0.3.0',
          skills: { 'code-review': { treeSha256: deckBefore.treeSha256, fileCount: deckBefore.fileCount } },
        }),
        'utf8',
      )

      // Seed unmodified v0.4 skillopt-review + managed symlink
      const retiredDir = path.join(skillsDir, 'skillopt-review')
      await fs.mkdir(retiredDir, { recursive: true })
      await fs.writeFile(path.join(retiredDir, 'SKILL.md'), LEGACY_V04_SKILLOPT_REVIEW_LF, 'utf8')
      await fs.mkdir(path.join(homeDir, '.claude', 'skills'), { recursive: true })
      await fs.symlink('../../.agents/skills/skillopt-review', path.join(homeDir, '.claude', 'skills', 'skillopt-review'))

      const host = createHost(workspaceDir)
      const worker = await mountWorker(workerMod, { host })
      try {
        let synced = false
        for (let i = 0; i < 40; i += 1) {
          if (await exists(path.join(skillsDir, TAR_MANIFEST_FILE))) {
            synced = true
            break
          }
          await wait(30)
        }
        assert.equal(synced, true)
        assert.equal(await exists(retiredDir), false, 'unmodified v0.4 skillopt-review must be retired')
        assert.equal(
          await fs.lstat(path.join(homeDir, '.claude', 'skills', 'skillopt-review')).then(() => true, () => false),
          false,
          'managed symlink for retired skillopt-review must be removed with zero orphans',
        )
        const deckAfter = await hashTree(deckSkillDir)
        assert.equal(deckAfter.treeSha256, deckBefore.treeSha256)
      } finally {
        await worker.deactivate()
      }
    })

    // Hand-modified skillopt-review copy must be preserved
    await withAcceptanceSandbox(async ({ skillsDir, workspaceDir }) => {
      const retiredDir = path.join(skillsDir, 'skillopt-review')
      await fs.mkdir(retiredDir, { recursive: true })
      const customText = '# User customized skillopt-review\nDo not delete.\n'
      await fs.writeFile(path.join(retiredDir, 'SKILL.md'), customText, 'utf8')

      const host = createHost(workspaceDir)
      const worker = await mountWorker(workerMod, { host })
      try {
        for (let i = 0; i < 40; i += 1) {
          if (await exists(path.join(skillsDir, TAR_MANIFEST_FILE))) break
          await wait(30)
        }
        assert.equal(await fs.readFile(path.join(retiredDir, 'SKILL.md'), 'utf8'), customText)
      } finally {
        await worker.deactivate()
      }
    })
  })

  test('A2 · v0.4 -> v0.5 zero-surprise migration preserves sources/primaries, removes legacy skillopt dir, keeps cooldowns lazy & TTL-prunes plans', async () => {
    await withAcceptanceSandbox(async ({ dataDir, workspaceDir }) => {
      const packDir = path.join(dataDir, 'prompts', 'packs', 'custom-team', 'arch')
      await fs.mkdir(packDir, { recursive: true })
      await fs.writeFile(
        path.join(packDir, 'lead.md'),
        '---\nname: 架构负责人\ndescription: 架构与边界设计\ntrack: deep\n---\n\n# 架构负责人\n',
        'utf8',
      )

      await fs.writeFile(
        path.join(dataDir, 'config.json'),
        JSON.stringify({
          version: 4,
          defaultWorkspaceIsolation: 'new-child',
          prompts: {
            fallbackMode: 'always-include',
            sources: [
              {
                id: 'custom-team',
                mode: 'snapshot',
                enabled: true,
                snapshotDir: path.join(dataDir, 'prompts', 'packs', 'custom-team'),
                label: 'custom-team',
              },
            ],
          },
          routing: {
            autoInitialized: true,
            defaultAgent: 'claude',
            tracks: {
              deep: { agent: 'claude', model: 'claude-opus-4-6', effort: 'high', worktreeMode: 'current' },
              balanced: { agent: 'codex', model: 'gpt-5.4', effort: 'medium', worktreeMode: 'current' },
              execution: { agent: 'dsh', model: '["deepseek-official","deepseek-v4"]', effort: 'high', worktreeMode: 'new-child' },
            },
          },
        }, null, 2),
        'utf8',
      )

      // Seed legacy skillopt/ and an expired (>7d) plan dir
      const legacyDir = path.join(dataDir, 'skillopt')
      await fs.mkdir(path.join(legacyDir, 'proposals'), { recursive: true })
      await fs.writeFile(path.join(legacyDir, 'watermark.json'), '{"schemaVersion":2}', 'utf8')

      const oldPlanDir = path.join(dataDir, 'plans', 'plan_expired_v04')
      await fs.mkdir(oldPlanDir, { recursive: true })
      await fs.writeFile(path.join(oldPlanDir, 'plan.json'), '{"planId":"plan_expired_v04"}', 'utf8')
      const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
      await fs.utimes(oldPlanDir, tenDaysAgo, tenDaysAgo)

      const host = createHost(workspaceDir)
      const worker = await mountWorker(workerMod, { host })
      try {
        const migState = JSON.parse(await fs.readFile(getMigrationStatePath(dataDir), 'utf8')) as {
          schemaVersion: number
          status: string
        }
        assert.equal(migState.schemaVersion, MIGRATION_SCHEMA_VERSION)
        assert.equal(migState.schemaVersion, 5)
        assert.equal(migState.status, 'completed')

        const rawCfg = JSON.parse(await fs.readFile(path.join(dataDir, 'config.json'), 'utf8')) as {
          version: number
          prompts: { sources: Array<{ id: string }> }
          routing: {
            tracks: Record<string, { agent: string; model: string; fallbacks: unknown[] }>
            agentPolicies: Record<string, unknown>
            concurrency: { overflowPolicy: string; countWaitingAsActive: boolean }
          }
        }
        assert.equal(rawCfg.version, CONFIG_VERSION)
        assert.ok(rawCfg.prompts.sources.some((s) => s.id === 'custom-team'))
        assert.equal(rawCfg.routing.tracks.deep.agent, 'claude')
        assert.deepEqual(rawCfg.routing.tracks.deep.fallbacks, [], 'migration must NEVER invent fallbacks')
        assert.deepEqual(rawCfg.routing.tracks.balanced.fallbacks, [])
        assert.deepEqual(rawCfg.routing.tracks.execution.fallbacks, [])
        assert.deepEqual(rawCfg.routing.agentPolicies, {})
        assert.deepEqual(rawCfg.routing.concurrency, { overflowPolicy: 'spillover', countWaitingAsActive: false })

        const loaded = await loadConfig(dataDir)
        assert.equal(loaded.version, 5)
        assert.equal(await exists(legacyDir), false, '<dataDir>/skillopt must be deleted')
        assert.equal(await exists(getCooldownStorePath(dataDir)), false, 'cooldowns.json must remain lazy')

        // Lazy plans/ GC enforces pure 7-day / 200-plan TTL without SkillOpt protection
        await gcPlansDir(dataDir, { now: Date.now() })
        assert.equal(await exists(oldPlanDir), false, 'expired plans older than 7 days must be TTL-pruned')
      } finally {
        await worker.deactivate()
      }
    })
  })

  test('A3 · 3-layer fallback chain (cycle-safe <=4 hops), cross-Agent auto_recommend & createsWorktree cross-hop fidelity', () => {
    const config = normalizeConfig({
      routing: {
        defaultAgent: 'claude',
        tracks: {
          deep: {
            agent: 'claude',
            model: 'claude-opus-4-6',
            effort: 'high',
            worktreeMode: 'current',
            fallbacks: [{ agent: 'codex', model: 'gpt-5.4', effort: 'high' }],
          },
          balanced: { agent: 'codex', model: 'gpt-5.4', effort: 'medium', worktreeMode: 'current', fallbacks: [] },
          execution: { agent: 'dsh', model: '["deepseek-official","deepseek-v4"]', effort: 'high', worktreeMode: 'current', fallbacks: [] },
        },
        agents: {
          'builtin/architect': {
            track: 'deep',
            fallbacks: [{ agent: 'opencode', model: 'openai/gpt-5.4', effort: 'high' }],
          },
        },
        agentPolicies: {
          claude: {
            fallbacks: [
              { agent: 'codex', model: 'gpt-5.4', effort: 'high' },
              { agent: 'dsh', model: '["deepseek-official","deepseek-v4"]', effort: 'high' },
            ],
            maxConcurrent: null,
          },
          codex: {
            fallbacks: [{ agent: 'claude', model: 'claude-opus-4-6', effort: 'high' }],
            maxConcurrent: null,
          },
        },
        concurrency: { overflowPolicy: 'spillover', countWaitingAsActive: false },
      },
    })

    const compiled = compileFallbackChain({
      member: { key: 'builtin/architect', slug: 'architect', track: 'deep' },
      config,
      agentCatalog: MULTI_AGENT_CATALOG,
      executionPath: 'worker-start',
    })
    assert.equal(compiled.hops.length, 4, 'compiled chain must cap at 4 hops (1 primary + 3 backups)')
    assert.deepEqual(
      compiled.hops.map((hop) => hop.agent),
      ['claude', 'opencode', 'codex', 'dsh'],
      'order must strictly follow Primary -> Role -> Track -> Agent BFS with dedup & cycle breaking',
    )

    // auto_recommend prefers 1..2 cross-Agent terminal-safe backups
    const suggested = suggestDefaultTracksFromCatalog(MULTI_AGENT_CATALOG)
    assert.ok(suggested.deep.fallbacks.length >= 1 && suggested.deep.fallbacks.length <= 2)
    assert.ok(suggested.deep.fallbacks.every((f) => f.agent !== suggested.deep.agent))
    assert.ok(suggested.deep.fallbacks.every((f) => f.effort !== 'ultracode'))

    // Single-ready-agent catalog degrades to 1 same-Agent alt model
    const singleAgentCatalog = {
      ...MULTI_AGENT_CATALOG,
      agents: [MULTI_AGENT_CATALOG.agents[0]],
    }
    const singleSuggested = suggestDefaultTracksFromCatalog(singleAgentCatalog)
    assert.equal(singleSuggested.deep.fallbacks.length, 1)
    assert.equal(singleSuggested.deep.fallbacks[0].agent, 'claude')
    assert.notEqual(singleSuggested.deep.fallbacks[0].model, singleSuggested.deep.model)

    // Cross-hop surface fidelity: dsh Path A stripped vs Path B --surface chat; opencode createsWorktree false vs true
    const dshPathA = evaluateRouteFidelity({
      agent: 'dsh',
      model: '["deepseek-official","deepseek-v4"]',
      effort: 'high',
      executionPath: 'worker-start',
      createsWorktree: false,
      hopIndex: 1,
      agentCatalog: MULTI_AGENT_CATALOG,
    })
    assert.equal(dshPathA.effectiveCliModel, null)
    assert.equal(dshPathA.effectiveCliEffort, null)
    assert.equal(dshPathA.fidelityAdjustments[0].hopIndex, 1)

    const dshPathB = evaluateRouteFidelity({
      agent: 'dsh',
      model: '["deepseek-official","deepseek-v4"]',
      effort: 'high',
      executionPath: 'quick-dispatch',
      createsWorktree: false,
      hopIndex: 1,
      agentCatalog: MULTI_AGENT_CATALOG,
    })
    assert.equal(dshPathB.effectiveCliModel, '["deepseek-official","deepseek-v4"]')
    assert.equal(dshPathB.recommendedSurface, 'chat')

    const ocReuse = evaluateRouteFidelity({
      agent: 'opencode',
      model: 'openai/gpt-5.4',
      effort: 'high',
      executionPath: 'worker-start',
      createsWorktree: false,
      hopIndex: 1,
      agentCatalog: MULTI_AGENT_CATALOG,
    })
    assert.equal(ocReuse.effectiveCliModel, 'openai/gpt-5.4')
    assert.equal(ocReuse.effectiveCliEffort, 'high')

    const ocNew = evaluateRouteFidelity({
      agent: 'opencode',
      model: 'openai/gpt-5.4',
      effort: 'high',
      executionPath: 'worker-start',
      createsWorktree: true,
      hopIndex: 1,
      agentCatalog: MULTI_AGENT_CATALOG,
    })
    assert.equal(ocNew.effectiveCliModel, null)
    assert.equal(ocNew.effectiveCliEffort, null)
  })

  test('A4 · Cross-workspace active concurrency snapshot (zero WSL wakeup) & wave spillover/serial/all-full/all-cooled', async () => {
    const cliInvocations: string[][] = []
    const raw = await collectConcurrencySnapshot({
      now: () => 10_000,
      execCliImpl: async (args: string[]) => {
        cliInvocations.push(args)
        if (args[0] === 'agent' && args[1] === 'list') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                hostScope: { omittedHostIds: ['wsl:ubuntu-stopped'] },
                agents: [
                  { agent: 'claude', state: 'working', hostId: 'local', paneKey: 'pane-1', orcaSessionId: 'sess-1' },
                  { agent: 'claude', state: 'waiting', hostId: 'local', paneKey: 'pane-2', orcaSessionId: 'sess-2' },
                  { agent: 'claude', state: 'done', hostId: 'local', paneKey: 'pane-3', orcaSessionId: 'sess-3' },
                ],
              },
            }),
          }
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              workers: [
                {
                  dispatchId: 'ctx_dup',
                  hostId: 'local',
                  workerState: 'starting',
                  projection: { provider: { id: 'claude' } },
                  resource: { endpointIncarnation: 'structured:sess-1' },
                },
                {
                  dispatchId: 'ctx_new',
                  hostId: 'local',
                  workerState: 'starting',
                  projection: { provider: { id: 'claude' } },
                  resource: { endpointIncarnation: 'structured:sess-new' },
                },
              ],
            },
          }),
        }
      },
    })

    const baseCfg = normalizeConfig({
      routing: {
        tracks: {
          deep: {
            agent: 'claude',
            model: 'claude-opus-4-6',
            effort: 'high',
            worktreeMode: 'current',
            fallbacks: [{ agent: 'codex', model: 'gpt-5.4', effort: 'high' }],
          },
          balanced: {
            agent: 'claude',
            model: 'claude-sonnet-4-6',
            effort: 'medium',
            worktreeMode: 'current',
            fallbacks: [{ agent: 'codex', model: 'gpt-5.4', effort: 'medium' }],
          },
          execution: {
            agent: 'claude',
            model: 'claude-sonnet-4-6',
            effort: 'high',
            worktreeMode: 'current',
            fallbacks: [{ agent: 'codex', model: 'gpt-5.4', effort: 'medium' }],
          },
        },
        agentPolicies: {
          claude: { maxConcurrent: 2, fallbacks: [] },
          codex: { maxConcurrent: 1, fallbacks: [] },
        },
        concurrency: { overflowPolicy: 'spillover', countWaitingAsActive: false },
      },
    })

    const report = buildConcurrencyReport(raw, baseCfg)
    assert.equal(report.byAgent.claude.working, 1)
    assert.equal(report.byAgent.claude.waiting, 1)
    assert.equal(report.byAgent.claude.starting, 1)
    assert.equal(report.byAgent.claude.active, 2)
    assert.deepEqual(raw.omittedHostIds, ['wsl:ubuntu-stopped'])
    assert.ok(cliInvocations.every((a) => !a.includes('listSessions')))

    // Wave 0: claude has 2 live (cap=3 -> 1 free), codex cap=1 -> deep takes claude, bal spills to codex, exec hits serialized_all_full with synthetic edge
    const waveCfg = normalizeConfig({
      ...baseCfg,
      routing: {
        ...baseCfg.routing,
        agentPolicies: {
          claude: { maxConcurrent: 3, fallbacks: [] },
          codex: { maxConcurrent: 1, fallbacks: [] },
        },
      },
    })
    const waveRes = allocateWaveConcurrencyAndFailover({
      waves: [[
        { id: 't_exec', inputIndex: 0, track: 'execution' },
        { id: 't_bal', inputIndex: 1, track: 'balanced' },
        { id: 't_deep', inputIndex: 2, track: 'deep' },
      ]],
      config: waveCfg,
      agentCatalog: MULTI_AGENT_CATALOG,
      concurrencySnapshot: raw,
    })

    assert.equal(waveRes.decisionsByTaskId.t_deep.selectedHop.agent, 'claude')
    assert.equal(waveRes.decisionsByTaskId.t_deep.routingDecision, 'primary')
    assert.equal(waveRes.decisionsByTaskId.t_bal.selectedHop.agent, 'codex')
    assert.equal(waveRes.decisionsByTaskId.t_bal.routingDecision, 'spilled_over')
    assert.equal(waveRes.decisionsByTaskId.t_exec.routingDecision, 'serialized_all_full')
    assert.ok(waveRes.concurrencySerializationEdges.length >= 1)

    // All-cooled scenario
    const now = Date.now()
    const allCooled = allocateWaveConcurrencyAndFailover({
      waves: [[{ id: 't_cooled', inputIndex: 0, track: 'deep' }]],
      config: baseCfg,
      agentCatalog: MULTI_AGENT_CATALOG,
      concurrencySnapshot: { byAgent: {}, omittedHostIds: [] },
      cooldownSnapshot: {
        entries: {
          'agent:claude': { key: 'agent:claude', scope: 'agent', agent: 'claude', expiresAt: now + 600_000, reasonKind: 'usage_limit' },
          'agent:codex': { key: 'agent:codex', scope: 'agent', agent: 'codex', expiresAt: now + 120_000, reasonKind: 'rate_limit_429' },
        },
      },
      now,
    })
    assert.equal(allCooled.decisionsByTaskId.t_cooled.routingDecision, 'degraded_all_cooled')
    assert.equal(allCooled.decisionsByTaskId.t_cooled.selectedHop.agent, 'codex', 'degraded_all_cooled picks earliest-expiring hop')
    assert.equal(allCooled.decisionsByTaskId.t_cooled.degradedAllCooled?.earliestExpiresAt, now + 120_000)
  })

  test('A5 · Dual-granularity cooldown store, resetsAt/backoff, dispatchId idempotency, probe self-heal & uncertain hard-rejection', async () => {
    await withAcceptanceSandbox(async ({ dataDir }) => {
      const now = 1_700_000_000_000
      const store = createCooldownStore({ dataDir, now: () => now })

      // 1. Hard-reject uncertain and business failures
      for (const sig of [
        { receiptState: 'outcome_unknown', agent: 'claude' },
        { errorCode: 'agent_session_operation_unknown', agent: 'claude' },
        { worktreeCreateOutcome: 'unknown', agent: 'claude' },
        { replayed: true, failureKind: 'providerUnavailable', agent: 'claude' },
        { observationKind: 'terminal_text', detailText: '429 Too Many Requests', agent: 'claude' },
        { failureKind: 'task_failed', detailText: 'TypeError: unit test failed', agent: 'claude' },
      ]) {
        const cls = classifyFailureForCooldown(sig)
        assert.equal(cls.applied, false, `must reject signal: ${JSON.stringify(sig)}`)
      }

      // 2. Model-scoped vs agent-scoped + resetsAt+30s + dispatchId idempotency
      const resetsAtIso = new Date(now + 10 * 60 * 1000).toISOString()
      const r1 = await store.setCooldown({
        agent: 'claude',
        model: 'claude-opus-4-6',
        failureKind: 'modelUnavailable',
        detailText: 'Model temporarily unavailable',
        dispatchId: 'disp-a5-1',
      })
      assert.equal(r1.applied, true)
      assert.equal(r1.entry.key, makeModelCooldownKey('claude', 'claude-opus-4-6'))

      // Same dispatchId is idempotent (no double hit increment)
      const r1Dup = await store.setCooldown({
        agent: 'claude',
        model: 'claude-opus-4-6',
        failureKind: 'modelUnavailable',
        detailText: 'Model temporarily unavailable',
        dispatchId: 'disp-a5-1',
      })
      assert.equal(r1Dup.deduplicated, true)
      assert.equal(r1Dup.entry.consecutiveHits, 1)

      // Agent-level cooldown with provider resetsAt (+30s jitter) overrides model-level lookup
      const r2 = await store.setCooldown({
        agent: 'claude',
        failureKind: 'usageLimitReached',
        resetsAt: resetsAtIso,
        dispatchId: 'disp-a5-2',
      })
      assert.equal(r2.applied, true)
      assert.equal(r2.entry.key, makeAgentCooldownKey('claude'))
      assert.equal(r2.entry.expiresAt, now + 10 * 60 * 1000 + 30_000)

      if (process.platform !== 'win32') {
        const st = await fs.stat(getCooldownStorePath(dataDir))
        assert.equal(st.mode & 0o777, 0o600, 'cooldowns.json must be written atomically with 0600 mode')
      }

      // 3. Probe self-heal clears cli_missing / auth cooldown when catalog reports available: true
      await store.setCooldown({
        agent: 'codex',
        failureKind: 'cliMissing',
        detailText: 'codex binary not found',
        dispatchId: 'disp-a5-3',
      })
      const healed = await store.reconcileWithCatalog(MULTI_AGENT_CATALOG)
      assert.ok(healed.healed.some((e: { key: string }) => e.key === 'agent:codex'))
    })
  })

  test('A6 · Path A tar_plan_team --retry-of (reuse vs recreate), TAR-META v1/v2, 5-tool MCP cooldown/routing_health & 5-step skill rules', async () => {
    await withAcceptanceSandbox(async ({ dataDir, workspaceDir, setEnv }) => {
      setEnv({ ORCA_TAR_DISABLE_IPC: '0' })
      await fs.writeFile(path.join(workspaceDir, 'README.md'), '# Demo\n', 'utf8')

      const host = createHost(workspaceDir)
      const worker = await mountWorker(workerMod, { host })
      try {
        await worker.request('router.routing.set', {
          patch: {
            routing: {
              tracks: {
                deep: {
                  agent: 'claude',
                  model: 'claude-opus-4-6',
                  effort: 'high',
                  worktreeMode: 'new-child',
                  fallbacks: [
                    { agent: 'opencode', model: 'openai/gpt-5.4', effort: 'high' },
                    { agent: 'dsh', model: '["deepseek-official","deepseek-v4"]', effort: 'high' },
                  ],
                },
              },
            },
          },
        })

        // Uncertain cooldown_set via MCP must be hard-rejected
        const rejectUncertain = await ipcExec(dataDir, 'tar_config', {
          action: 'cooldown_set',
          agent: 'claude',
          receiptState: 'outcome_unknown',
        })
        assert.equal(rejectUncertain.data?.applied, false)

        // Valid cooldown_set via MCP succeeds & reflects in tar_status(view="routing_health")
        const setCd = await ipcExec(dataDir, 'tar_config', {
          action: 'cooldown_set',
          agent: 'claude',
          failureKind: 'providerUnavailable',
          httpStatus: 429,
          dispatchId: 'disp-a6-1',
        })
        assert.equal(setCd.ok, true)
        assert.equal(setCd.data?.applied, true)

        const health = await ipcExec(dataDir, 'tar_status', { view: 'routing_health' })
        assert.equal(health.ok, true)
        const healthData = health.data as {
          cooldowns?: { entries?: Array<{ agent: string }> }
          availableAgents?: unknown[]
        }
        assert.ok(healthData.cooldowns?.entries?.some((c) => c.agent === 'claude'))
        assert.equal('plans' in (health.data || {}), false, 'routing_health view must stay minimal')

        // Clear cooldown before planning so primary=claude and fallbacks=[opencode, dsh]
        const clearCd = await ipcExec(dataDir, 'tar_config', { action: 'cooldown_clear', agent: 'claude' })
        assert.equal(clearCd.ok, true)

        const planRes = await ipcExec(dataDir, 'tar_plan_team', {
          workspace: workspaceDir,
          tasks: [
            {
              id: 't1',
              roleKey: 'builtin/architect',
              track: 'deep',
              workspaceIsolation: 'new-child',
              taskTitle: 'Design failover spec',
              taskDescription: 'Design failover contracts',
            },
          ],
        })
        assert.equal(planRes.ok, true, JSON.stringify(planRes))
        const plan = planRes.data as {
          planId: string
          planDir: string
          orchestrationRecipe: { failoverPlaybook: string[] }
          tasks: Array<{
            specFilePath: string
            failover: {
              routingDecision: string
              selectedHopIndex: number
              fallbackCandidates: Array<{
                agent: string
                retryCommand: string
                retryRecreateWorktreeCommand?: string
              }>
            }
          }>
        }

        assert.ok(Array.isArray(plan.orchestrationRecipe.failoverPlaybook) && plan.orchestrationRecipe.failoverPlaybook.length >= 4)
        const task = plan.tasks[0]
        assert.equal(task.failover.selectedHopIndex, 0)
        const ocCand = task.failover.fallbackCandidates.find((c) => c.agent === 'opencode')!
        const dshCand = task.failover.fallbackCandidates.find((c) => c.agent === 'dsh')!
        assert.ok(ocCand && dshCand)
        assert.match(ocCand.retryCommand, /--retry-of/)
        assert.ok(!ocCand.retryCommand.includes('--worktree'), 'same-machine retryCommand must omit --worktree')
        assert.ok(ocCand.retryCommand.includes('--model'), 'opencode createsWorktree=false retryCommand preserves --model')
        assert.ok(ocCand.retryRecreateWorktreeCommand && ocCand.retryRecreateWorktreeCommand.includes('--worktree new-child'))
        assert.ok(!ocCand.retryRecreateWorktreeCommand!.includes('--model'), 'opencode createsWorktree=true strips --model')
        assert.ok(!dshCand.retryCommand.includes('--model'), 'dsh Path A retryCommand strips --model')

        // TAR-META v2 & plan.json v2 + backwards compatibility with v1
        const specContent = await fs.readFile(task.specFilePath, 'utf8')
        const metaV2 = parseTarMetaFromSpec(specContent)
        assert.equal(metaV2?.v, 2)
        assert.equal(metaV2?.planId, plan.planId)
        assert.equal(metaV2?.selectedAgent, 'claude')
        assert.equal(metaV2?.hopIndex, 0)
        assert.equal('personaSha256' in (metaV2 || {}), false)

        const metaV1 = parseTarMetaFromSpec('# Title\n<!-- TAR-META: {"v":1,"planId":"p1","planTaskId":"t1","roleKey":"builtin/reviewer","personaSha256":"abc"} -->\n')
        assert.equal(metaV1?.v, 1)
        assert.equal(metaV1?.planId, 'p1')

        const planJson = JSON.parse(await fs.readFile(path.join(plan.planDir, 'plan.json'), 'utf8')) as { schemaVersion: number }
        assert.equal(planJson.schemaVersion, 2)

        // Bundled skills embed 5-step failover rules & 3x circuit_broken ban
        const routerSkill = await fs.readFile(path.join(PLUGIN_ROOT, 'skills', 'team-router', 'SKILL.md'), 'utf8')
        const roleSkill = await fs.readFile(path.join(PLUGIN_ROOT, 'skills', 'team-role', 'SKILL.md'), 'utf8')
        for (const text of [routerSkill, roleSkill]) {
          assert.match(text, /worker-show/)
          assert.match(text, /uncertain/i)
          assert.match(text, /cooldown_set/)
          assert.match(text, /--retry-of/)
          assert.match(text, /circuit_broken/)
          assert.equal(/skillopt/i.test(text), false)
        }
      } finally {
        await worker.deactivate()
      }
    })
  })

  test('A7 · Path B Quick/Confirm Dispatch failover, single switch notification, Q4=B remote block & 6-gate passive Structured Chat probe', async () => {
    await withAcceptanceSandbox(async ({ root, workspaceDir, setEnv }) => {
      const cliLog = path.join(root, 'a7-cli.ndjson')
      const fakeCli = path.join(root, 'fake-orca-a7.mjs')
      await fs.writeFile(
        fakeCli,
        `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(cliLog)}, JSON.stringify(args) + '\\n');
if (args[0] === 'agent' && args[1] === 'launch') {
  const agentIdx = args.indexOf('--agent');
  const agent = agentIdx >= 0 ? args[agentIdx + 1] : 'unknown';
  console.log(JSON.stringify({ ok: true, result: { outcome: { kind: 'structured', handle: 'orca_session_id:sess-a7-' + agent }, workspaceId: 'ws-acc-v05', prompt: { outcome: 'delivered' } } }));
  process.exit(0);
}
if (args[0] === 'agent' && args[1] === 'read') {
  console.log(JSON.stringify({
    ok: true,
    result: {
      messages: [
        {
          role: 'system',
          blocks: [
            {
              failure: {
                kind: 'providerUnavailable',
                retry: { status: 429 },
                detail: { text: 'HTTP 429 rate_limit_error' }
              }
            }
          ]
        }
      ]
    }
  }));
  process.exit(0);
}
if (args[0] === 'agent' && args[1] === 'list') {
  console.log(JSON.stringify({
    ok: true,
    result: {
      agents: [
        { hostId: 'local', kind: 'chat', paneKey: 'structured-agent-session-sess-chat-429:0', orcaSessionId: 'sess-chat-429', agent: 'dsh', state: 'done' },
        { hostId: 'local', kind: 'terminal', paneKey: 'pane-terminal-ignored', terminalId: 'term-ignored', agent: 'dsh', state: 'done' }
      ],
      omittedHostIds: []
    }
  }));
  process.exit(0);
}
console.log(JSON.stringify({ ok: true, result: { workers: [] } }));
`,
        { mode: 0o755 },
      )

      setEnv({
        ORCA_TAR_DISABLE_CLI_DISPATCH: '0',
        ORCA_CLI_COMMAND: fakeCli,
      })

      const host = createHost(workspaceDir)
      const worker = await mountWorker(workerMod, { host })
      try {
        await worker.request('router.routing.set', {
          patch: {
            routing: {
              tracks: {
                deep: {
                  agent: 'claude',
                  model: 'claude-opus-4-6',
                  effort: 'high',
                  worktreeMode: 'current',
                  fallbacks: [{ agent: 'dsh', model: '["deepseek-official","deepseek-v4"]', effort: 'high' }],
                },
              },
            },
          },
        })

        // 1. Primary healthy launch -> 0 desktop notifications
        const notifs0 = host.calls.filter((c) => c.method === 'notifications.show').length
        const qdPrimary = (await worker.request('router.quickDispatch', {
          roleKey: 'builtin/architect',
          track: 'deep',
          taskDescription: 'Normal primary dispatch',
          workspace: workspaceDir,
        })) as { ok: boolean; failoverDisclosure?: { switched?: boolean } | null }
        assert.equal(qdPrimary.ok, true)
        assert.equal(qdPrimary.failoverDisclosure?.switched ?? false, false)
        assert.equal(host.calls.filter((c) => c.method === 'notifications.show').length, notifs0, 'primary launch must send ZERO desktop notifications')

        // 2. Cooldown claude -> Quick Dispatch switches to dsh with failoverDisclosure + EXACTLY 1 notification
        await worker.request('router.cooldown.set', {
          agent: 'claude',
          reasonKind: 'manual',
          preset: '30m',
          message: 'Manual acceptance cooldown',
        })
        const qdSwitched = (await worker.request('router.quickDispatch', {
          roleKey: 'builtin/architect',
          track: 'deep',
          taskDescription: 'Should switch to dsh',
          workspace: workspaceDir,
        })) as {
          ok: boolean
          dispatch?: { agent: string }
          failoverDisclosure?: { switched: boolean; from?: { agent: string }; to?: { agent: string } }
        }
        assert.equal(qdSwitched.ok, true)
        assert.equal(qdSwitched.dispatch?.agent, 'dsh')
        assert.equal(qdSwitched.failoverDisclosure?.switched, true)
        assert.equal(qdSwitched.failoverDisclosure?.from?.agent, 'claude')
        assert.equal(qdSwitched.failoverDisclosure?.to?.agent, 'dsh')
        assert.equal(host.calls.filter((c) => c.method === 'notifications.show').length, notifs0 + 1, 'failover switch must send EXACTLY 1 notification')

        // 3. Confirm Dispatch (bypassAutoFailover: true) honors user's explicit agent without silent switch
        const confirmRes = (await worker.request('router.quickDispatch', {
          roleKey: 'builtin/architect',
          track: 'deep',
          agentOverride: 'claude',
          bypassAutoFailover: true,
          clearCooldownBeforeLaunch: true,
          taskDescription: 'Explicit Confirm Dispatch',
          workspace: workspaceDir,
        })) as { ok: boolean; dispatch?: { agent: string } }
        assert.equal(confirmRes.ok, true)
        assert.equal(confirmRes.dispatch?.agent, 'claude')

        // 4. Passive 6-gate Structured Chat probe: ignores terminal PTY, probes local chat failure -> writes auto_structured cooldown
        const nowTs = Date.now()
        await worker.emit('agent.status.changed', {
          workspaceId: 'ws-acc-v05',
          paneKey: 'pane-terminal-ignored',
          terminalId: 'term-ignored',
          state: 'done',
          mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: nowTs },
          receivedAt: nowTs,
        })
        await worker.emit('agent.status.changed', {
          workspaceId: 'ws-acc-v05',
          paneKey: 'structured-agent-session-sess-chat-429:0',
          state: 'done',
          mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: nowTs + 5 },
          receivedAt: nowTs + 5,
        })

        let dshCooled = false
        for (let i = 0; i < 30; i += 1) {
          const st = (await worker.request('router.statusRefresh', { view: 'routing_health' })) as {
            cooldowns?: { entries?: Array<{ agent: string; source?: string }> }
          }
          if (st.cooldowns?.entries?.some((e) => e.agent === 'dsh' && e.source === 'auto_structured')) {
            dshCooled = true
            break
          }
          await wait(50)
        }
        assert.equal(dshCooled, true, 'local Structured Chat failure must write auto_structured cooldown')

        const logged = (await fs.readFile(cliLog, 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as string[])
        assert.ok(logged.some((a) => a[0] === 'agent' && a[1] === 'read' && a.includes('sess-chat-429')))
        assert.ok(!logged.some((a) => a.includes('pane-terminal-ignored')), 'Terminal PTY must never be probed')
      } finally {
        await worker.deactivate()
      }

      // 5. Q4=B non-local hard disable
      const remoteHost = createHost(workspaceDir, { hostId: 'ssh:remote-dev' })
      const remoteWorker = await mountWorker(workerMod, { host: remoteHost })
      try {
        const remoteRes = (await remoteWorker.request('router.quickDispatch', {
          roleKey: 'builtin/architect',
          taskDescription: 'Blocked on SSH',
          workspace: workspaceDir,
        })) as { ok: boolean; code?: string }
        assert.equal(remoteRes.ok, false)
        assert.equal(remoteRes.code, 'REMOTE_HOST_DISPATCH_UNSUPPORTED')
      } finally {
        await remoteWorker.deactivate()
      }
    })
  })

  test('A8 · 4-level tar-status P0-P3 priority + earliest-expiry auto-clear & 4-tab narrow-sidebar UI regression', async () => {
    await withAcceptanceSandbox(async ({ dataDir, workspaceDir }) => {
      // Pre-seed a short-lived cooldown expiring in 180ms so activate() schedules the single earliest-expiry timer
      const nowMs = Date.now()
      await fs.writeFile(
        getCooldownStorePath(dataDir),
        JSON.stringify({
          schemaVersion: 1,
          updatedAt: nowMs,
          entries: {
            'agent:claude': {
              key: 'agent:claude',
              scope: 'agent',
              agent: 'claude',
              model: null,
              reasonKind: 'manual',
              source: 'manual',
              message: 'Short acceptance cooldown',
              createdAt: nowMs,
              updatedAt: nowMs,
              expiresAt: nowMs + 180,
              resetsAtSource: 'manual',
              consecutiveHits: 1,
              lastTtlMs: 180,
            },
          },
          backoffHistory: {},
          recentDedup: {},
        }),
        'utf8',
      )

      const host = createHost(workspaceDir)
      const worker = await mountWorker(workerMod, { host })
      try {
        // 1. P0 cooldown alert routes to status#cooldowns (filter='cooldowns')
        await worker.command('team-router.openStatusTarget')
        const navP0 = worker.posts.filter((m) => m.event === 'router.navigate').at(-1)
        const p0Payload = navP0?.payload as { id: string; view: string; filter?: string } | undefined
        assert.equal(p0Payload?.view, 'status')
        assert.equal(p0Payload?.filter, 'cooldowns')
        if (p0Payload?.id) {
          await worker.request('router.intent.ack', { id: p0Payload.id })
        }

        // Wait for earliest-expiry single setTimeout to auto-clear P0 without polling
        await wait(280)
        const afterExpiry = (await worker.request('router.statusRefresh', { view: 'routing_health' })) as {
          cooldowns?: { activeCount?: number }
        }
        assert.equal(afterExpiry.cooldowns?.activeCount ?? 0, 0, 'earliest-expiry timer must auto-clear expired cooldown')

        // 2. End-to-end 4-tab narrow-sidebar panel mount & render regression via real worker RPC
        const panelListeners = new Map<string, Set<(payload: unknown) => void>>()
        const frame = {
          plugin: {
            request: async <TOutput>(route: string, input: Record<string, unknown> = {}): Promise<TOutput> => {
              return (await worker.request(route as never, input as never)) as unknown as TOutput
            },
            on: (event: string, listener: (payload: unknown) => void) => {
              const set = panelListeners.get(event) || new Set()
              set.add(listener)
              panelListeners.set(event, set)
              return { dispose() { set.delete(listener) } }
            },
          },
        }
        const rpc = createTarRpcClient(frame)
        const controller = createTarPanelController(rpc)
        const sub = controller.attachHostEvents({ isVisible: () => true })
        await controller.bootstrap()
        assert.equal(controller.getState().bootstrapError, null)

        // Verify 4 tabs only (roster / routing / skills / status) & zero skillopt tab
        const rootVNode = h(TarPanelApp, { state: controller.getState(), controller })
        const htmlRoster = renderToHtml(rootVNode)
        assert.ok(htmlRoster.includes('角色') && htmlRoster.includes('路由') && htmlRoster.includes('技能') && htmlRoster.includes('态势'))
        assert.equal(htmlRoster.includes('SkillOpt'), false)
        assert.ok(findByTestId(rootVNode, 'tar-tab-roster'))
        assert.ok(findByTestId(rootVNode, 'tar-tab-routing'))
        assert.ok(findByTestId(rootVNode, 'tar-tab-skills'))
        assert.ok(findByTestId(rootVNode, 'tar-tab-status'))

        // Switch to Routing tab and render fallback/concurrency controls
        controller.setView('routing')
        const routingHtml = renderToHtml(h(TarPanelApp, { state: controller.getState(), controller }))
        assert.ok(routingHtml.includes('智能推荐') || routingHtml.includes('备用'))

        // Switch to Status tab and verify concurrency & cooldown sections
        controller.setView('status')
        const statusHtml = renderToHtml(h(TarPanelApp, { state: controller.getState(), controller }))
        assert.ok(statusHtml.includes('并发') || statusHtml.includes('冷却'))

        sub.dispose()
      } finally {
        await worker.deactivate()
      }
    })
  })
})
