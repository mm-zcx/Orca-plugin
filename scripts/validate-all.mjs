import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const pluginsDir = join(root, 'plugins');
let failed = false;

function runValidate(target) {
  console.log(`\n==> orca plugin validate ${target}`);
  const result = spawnSync('orca', ['plugin', 'validate', target], { stdio: 'inherit' });
  if (result.status !== 0 && result.status !== 3) {
    failed = true;
  }
}

runValidate('orca-catalog.json');

if (existsSync(pluginsDir)) {
  const entries = readdirSync(pluginsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  for (const name of entries) {
    const manifestPath = join(pluginsDir, name, 'orca-plugin.json');
    if (existsSync(manifestPath)) {
      runValidate(join('plugins', name));
    }
  }
}

if (failed) {
  process.exit(1);
}
