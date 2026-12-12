import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { defineCheck } from 'orca/testing'

// The check mounts the real worker, so keep its config, logs, IPC endpoint and skills out of
// ~/.orca/team-agent-router: a check run must never overwrite a live worker's discovery file or token.
const env = process.env as Record<string, string | undefined>
const ISOLATED_DIRS: ReadonlyArray<readonly [name: string, sub: string]> = [
  ['ORCA_TAR_DATA_DIR', 'data'],
  ['ORCA_TAR_ENDPOINT_DIR', 'endpoint'],
  ['ORCA_TAR_SKILLS_DIR', 'skills'],
]

if (ISOLATED_DIRS.some(([name]) => !env[name]?.trim())) {
  const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-tar-check-'))
  for (const [name, sub] of ISOLATED_DIRS) {
    if (!env[name]?.trim()) env[name] = path.join(isolatedRoot, sub)
  }
  process.once('exit', () => {
    try {
      fs.rmSync(isolatedRoot, { recursive: true, force: true })
    } catch {
      // Best effort: a read-only or already removed temp dir is left for the OS to clean up
    }
  })
}

// Isolate check runs from touching live Orca Worker IPC or spawning external CLI probes
process.env.ORCA_TAR_DISABLE_IPC = '1'
process.env.ORCA_TAR_DISABLE_CLI_PROBE = '1'
process.env.ORCA_TAR_DISABLE_CLI_DISPATCH = '1'

export default defineCheck({
  fresh: {
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-demo',
        branch: 'main',
        displayName: 'Orca-plugin',
        terminals: [],
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-demo',
            kind: 'worktree',
            name: 'Orca-plugin',
            projectId: 'proj-1',
            path: '/tmp/orca-check-workspace',
            branch: 'main',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-1',
            title: 'Claude Code',
            agent: 'claude',
            state: 'working',
            stateStartedAt: Date.now() - 15_000,
          },
        ],
      },
    },
  },
})
