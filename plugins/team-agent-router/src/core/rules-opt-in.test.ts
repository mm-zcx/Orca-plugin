import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assert, describe, test } from 'orca/testing';
import {
  RULES_END_MARKER,
  RULES_START_MARKER,
  getSnippet,
  remove,
  status,
  write,
} from './rules-opt-in.js';

async function makeTempWorkspace(t: { after: (fn: () => void | Promise<void>) => void }): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tar-rules-optin-'));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

describe('rules-opt-in · AGENTS.md idempotent marker engine', () => {
  test('getSnippet returns v1 marker block referencing tar_catalog_search and tar_plan_team with zero removed tool references', () => {
    const snippet = getSnippet();
    assert.equal(snippet.startsWith(RULES_START_MARKER), true);
    assert.equal(snippet.endsWith(RULES_END_MARKER), true);
    assert.match(snippet, /\btar_catalog_search\b/);
    assert.match(snippet, /\btar_plan_team\b/);
    assert.match(snippet, /\/team-role/);
    assert.match(snippet, /\/team-router/);
    assert.equal(/\btar_dispatch\b|\btar_session_mode\b|\btar_skillopt_apply\b|\btar_skillopt\b|SkillOpt|SkillLens/i.test(snippet), false);
  });

  test('creates AGENTS.md when absent, is idempotent on repeat writes, and deletes empty file on remove', async (t) => {
    const ws = await makeTempWorkspace(t);
    const agentsFile = path.join(ws, 'AGENTS.md');

    const s0 = await status(ws);
    assert.equal(s0.ok, true);
    assert.equal(s0.state, 'absent');
    assert.equal(s0.exists, false);

    const w1 = await write(ws);
    assert.equal(w1.ok, true);
    assert.equal(w1.action, 'created');
    assert.equal(w1.changed, true);
    const createdBytes = await fs.readFile(agentsFile, 'utf8');
    assert.equal(createdBytes, `${getSnippet()}\n`);

    const s1 = await status(ws);
    assert.equal(s1.ok, true);
    assert.equal(s1.state, 'installed');
    assert.equal(s1.version, 1);

    // Repeat write is a zero-change no-op
    const w2 = await write(ws);
    assert.equal(w2.ok, true);
    assert.equal(w2.action, 'unchanged');
    assert.equal(w2.changed, false);
    assert.equal(await fs.readFile(agentsFile, 'utf8'), createdBytes);

    // Remove deletes the file cleanly when only the TAR block existed
    const r1 = await remove(ws);
    assert.equal(r1.ok, true);
    assert.equal(r1.action, 'deleted-empty-file');
    assert.equal(r1.changed, true);
    assert.equal(await exists(agentsFile), false);

    // Repeat remove on absent file is idempotent
    const r2 = await remove(ws);
    assert.equal(r2.ok, true);
    assert.equal(r2.action, 'absent');
    assert.equal(r2.changed, false);
  });

  test('appends to existing LF file and restores exact original bytes on remove', async (t) => {
    const ws = await makeTempWorkspace(t);
    const agentsFile = path.join(ws, 'AGENTS.md');
    const original = '# Project Agents\n\n- Keep commits atomic.\n- 中文注释与特殊符号 © ™\n';
    await fs.writeFile(agentsFile, original, 'utf8');

    const s0 = await status(ws);
    assert.equal(s0.ok, true);
    assert.equal(s0.state, 'not-installed');

    const w1 = await write(ws);
    assert.equal(w1.ok, true);
    assert.equal(w1.action, 'appended');
    const afterWrite = await fs.readFile(agentsFile, 'utf8');
    assert.equal(afterWrite.startsWith(original), true);
    assert.equal(afterWrite.includes(RULES_START_MARKER), true);
    assert.equal(afterWrite.includes(RULES_END_MARKER), true);

    const r1 = await remove(ws);
    assert.equal(r1.ok, true);
    assert.equal(r1.action, 'removed');
    assert.equal(await fs.readFile(agentsFile, 'utf8'), original);
  });

  test('preserves CRLF line endings and surrounding bytes byte-for-byte across append, update, and remove', async (t) => {
    const ws = await makeTempWorkspace(t);
    const agentsFile = path.join(ws, 'AGENTS.md');
    const originalCrlf = '\uFEFF# Windows Repo\r\n\r\n- Rule 1\r\n';
    await fs.writeFile(agentsFile, originalCrlf, 'utf8');

    const w1 = await write(ws);
    assert.equal(w1.ok, true);
    assert.equal(w1.eol, '\r\n');
    const written = await fs.readFile(agentsFile, 'utf8');
    // Every newline must be CRLF, zero stray LF
    assert.equal(/(?<!\r)\n/.test(written), false);
    assert.equal(written.startsWith(originalCrlf), true);

    const r1 = await remove(ws);
    assert.equal(r1.ok, true);
    assert.equal(await fs.readFile(agentsFile, 'utf8'), originalCrlf);

    // Now place an outdated marker block in the MIDDLE between header and footer (CRLF + BOM)
    const header = '\uFEFF# Top Section\r\n\r\nIntro paragraph.\r\n\r\n';
    const oldBlock = '<!-- team-agent-router:rules:start v1 -->\r\nOld rules text\r\n<!-- team-agent-router:rules:end -->';
    const footer = '\r\n\r\n## Bottom Section\r\nKeep exact bytes:  trailing spaces  \r\n';
    await fs.writeFile(agentsFile, `${header}${oldBlock}${footer}`, 'utf8');

    const sOutdated = await status(ws);
    assert.equal(sOutdated.ok, true);
    assert.equal(sOutdated.state, 'outdated');

    const wUpdate = await write(ws);
    assert.equal(wUpdate.ok, true);
    assert.equal(wUpdate.action, 'updated');
    const updated = await fs.readFile(agentsFile, 'utf8');
    assert.equal(updated, `${header}${getSnippet({ eol: '\r\n' })}${footer}`);

    const rMid = await remove(ws);
    assert.equal(rMid.ok, true);
    assert.equal(await fs.readFile(agentsFile, 'utf8'), `${header}## Bottom Section\r\nKeep exact bytes:  trailing spaces  \r\n`);
  });

  test('refuses malformed, unpaired, reversed, duplicate, and unclosed markers without modifying disk', async (t) => {
    const ws = await makeTempWorkspace(t);
    const agentsFile = path.join(ws, 'AGENTS.md');

    const malformedCases = [
      {
        label: 'start without end',
        content: `# Rules\n\n${RULES_START_MARKER}\nSome content\n`,
      },
      {
        label: 'end without start',
        content: `# Rules\n\nSome content\n${RULES_END_MARKER}\n`,
      },
      {
        label: 'end before start',
        content: `# Rules\n${RULES_END_MARKER}\nMiddle\n${RULES_START_MARKER}\n`,
      },
      {
        label: 'duplicate start markers',
        content: `${RULES_START_MARKER}\nA\n${RULES_START_MARKER}\nB\n${RULES_END_MARKER}\n`,
      },
      {
        label: 'duplicate end markers',
        content: `${RULES_START_MARKER}\nA\n${RULES_END_MARKER}\nB\n${RULES_END_MARKER}\n`,
      },
      {
        label: 'unclosed marker comment',
        content: '# Rules\n<!-- team-agent-router:rules:start v1\nBroken\n',
      },
    ];

    for (const tc of malformedCases) {
      await fs.writeFile(agentsFile, tc.content, 'utf8');

      const st = await status(ws);
      assert.equal(st.ok, false, `${tc.label}: status must report not ok`);
      assert.equal(st.state, 'malformed', `${tc.label}: status state`);
      assert.equal(st.errorCode, 'MALFORMED_MARKERS', `${tc.label}: status errorCode`);

      const wr = await write(ws);
      assert.equal(wr.ok, false, `${tc.label}: write must refuse`);
      assert.equal(wr.action, 'refused', `${tc.label}: write action`);
      assert.equal(wr.errorCode, 'MALFORMED_MARKERS', `${tc.label}: write errorCode`);
      assert.equal(await fs.readFile(agentsFile, 'utf8'), tc.content, `${tc.label}: write must leave bytes untouched`);

      const rm = await remove(ws);
      assert.equal(rm.ok, false, `${tc.label}: remove must refuse`);
      assert.equal(rm.action, 'refused', `${tc.label}: remove action`);
      assert.equal(rm.errorCode, 'MALFORMED_MARKERS', `${tc.label}: remove errorCode`);
      assert.equal(await fs.readFile(agentsFile, 'utf8'), tc.content, `${tc.label}: remove must leave bytes untouched`);
    }
  });

  test('refuses symlink AGENTS.md on status, write, and remove', async (t) => {
    const ws = await makeTempWorkspace(t);
    const outsideTarget = path.join(ws, 'outside.md');
    await fs.writeFile(outsideTarget, '# Outside\n', 'utf8');
    await fs.symlink(outsideTarget, path.join(ws, 'AGENTS.md'));

    const st = await status(ws);
    assert.equal(st.ok, false);
    assert.equal(st.state, 'symlink-blocked');
    assert.equal(st.errorCode, 'SYMLINK_NOT_ALLOWED');

    const wr = await write(ws);
    assert.equal(wr.ok, false);
    assert.equal(wr.errorCode, 'SYMLINK_NOT_ALLOWED');

    const rm = await remove(ws);
    assert.equal(rm.ok, false);
    assert.equal(rm.errorCode, 'SYMLINK_NOT_ALLOWED');

    assert.equal(await fs.readFile(outsideTarget, 'utf8'), '# Outside\n');
  });
});
