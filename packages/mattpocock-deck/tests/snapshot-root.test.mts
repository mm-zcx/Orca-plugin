// R-06 (S1 review): createSidecarAssembly must always install its own snapshot root. The root lives in a
// module-level variable next to the handle cache (src/engine/refresh/rooms/host/snapshot-library-handles.ts),
// so before the fix an assembly built WITHOUT `snapshotRootDir` after one that set it inherited the earlier
// root and opened its snapshots under the previous data directory. Runtime A goes through the real entry
// (createDeckCoreRuntime injects <dataDir>/snapshots) and is disposed; assembly B is then built without the
// option. A handle opened through the shared cache must land under B's data directory: never under A's, never
// in the workspace (the upstream .dsh-mattskillsdeck-cache layout). Runs in its own process under node --test,
// so the module-level root starts empty here.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createSidecarAssembly } from '../src/engine/assembly.ts';
import { createDeckCoreRuntime } from '../src/engine/index.ts';
import { closeSnapshotLibraries, handleOf } from '../src/engine/refresh/rooms/host/snapshot-library-handles.ts';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_ROOT = path.resolve(PACKAGE_ROOT, '..', '..', 'plugins', 'mattpocock-deck');
const WORKSPACE_CACHE_DIR = '.dsh-mattskillsdeck-cache';
const SNAPSHOT_REL = /(^|[/\\])snapshots[/\\][0-9a-f]{16}[/\\]markdown\.sqlite$/;

async function listFiles(dir: string, base = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listFiles(path.join(dir, entry.name), rel)));
    else out.push(rel);
  }
  return out;
}

async function exists(p: string): Promise<boolean> {
  return await fs.stat(p).then(() => true, () => false);
}

async function makeSite(prefix: string): Promise<{ root: string; dataDir: string; ws: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(root, 'data');
  const ws = path.join(root, 'repo');
  await fs.mkdir(ws);
  return { root, dataDir, ws };
}

test('an assembly built without snapshotRootDir installs <dataDir>/snapshots as its own root', async () => {
  const siteA = await makeSite('mpd-snapshot-root-a-');
  const siteB = await makeSite('mpd-snapshot-root-b-');

  // A: the real runtime, which injects <dataDir>/snapshots into the module-level root, then stops.
  const runtimeA = await createDeckCoreRuntime({
    pluginRoot: PLUGIN_ROOT,
    dataDir: siteA.dataDir,
    pluginVersion: '0.2.0',
    disableIpc: true,
    openPath: async () => ({ ok: false, error: 'opening is disabled in tests' }),
    openLogDir: async () => ({ opened: false }),
  });
  await runtimeA.dispose();

  // B: everything the Orca runtime passes, except the snapshot root.
  await fs.mkdir(path.join(siteB.dataDir, 'home'), { recursive: true });
  let assemblyB: Awaited<ReturnType<typeof createSidecarAssembly>> | null = null;
  try {
    assemblyB = await createSidecarAssembly({
      pluginRoot: PLUGIN_ROOT,
      dataDir: siteB.dataDir,
      homeDir: path.join(siteB.dataDir, 'home'),
      pluginVersion: '0.2.0',
      stderrWrite: () => {},
    });
    const handle = await handleOf({ workspaceRoot: siteB.ws, backend: 'markdown', repoIdentity: siteB.ws });
    assert.ok(handle, 'the markdown snapshot did not open through the shared handle cache');

    const underB = await listFiles(siteB.dataDir);
    const underA = await listFiles(siteA.dataDir);
    assert.ok(
      underB.some((file) => SNAPSHOT_REL.test(file)),
      `no snapshot under <dataDir>/snapshots/<wsHash>/ of B: ${underB.join(', ') || '(empty)'}; A holds: ${underA.join(', ') || '(empty)'}`,
    );
    assert.equal(
      underA.some((file) => file.includes('.sqlite')),
      false,
      `assembly B inherited runtime A's snapshot root: ${underA.join(', ')}`,
    );
    assert.equal(await exists(path.join(siteB.ws, WORKSPACE_CACHE_DIR)), false, 'the snapshot fell back to the workspace cache layout');
  } finally {
    closeSnapshotLibraries();
    await assemblyB?.dispose();
    await fs.rm(siteA.root, { recursive: true, force: true });
    await fs.rm(siteB.root, { recursive: true, force: true });
  }
});
