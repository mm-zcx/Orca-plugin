import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteText } from './atomic-fs.ts';

export const MCP_SERVER_FILENAME = 'mcp-server.mjs';

export async function syncMcpServerBundle(
  pluginRoot: string,
  dataDir: string,
  log: (msg: string) => void,
): Promise<string> {
  const sourcePath = path.join(pluginRoot, 'bundle', MCP_SERVER_FILENAME);
  const destPath = path.join(dataDir, MCP_SERVER_FILENAME);

  let source: Buffer;
  try {
    source = await fs.readFile(sourcePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      log(`[mcp-sync] bundle not found at ${sourcePath}; keeping the existing copy (if any)`);
      return destPath;
    }
    throw err;
  }

  try {
    const existing = await fs.readFile(destPath);
    if (existing.equals(source)) {
      log(`[mcp-sync] ${destPath} is up to date (${source.length} bytes)`);
      return destPath;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      log(`[mcp-sync] cannot read ${destPath} (${(err as Error).message}); rewriting it`);
    }
  }

  await atomicWriteText(destPath, source.toString('utf8'), { dirMode: 0o700 });
  log(`[mcp-sync] wrote ${destPath} (${source.length} bytes)`);
  return destPath;
}
