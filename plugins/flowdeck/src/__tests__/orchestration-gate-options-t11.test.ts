/**
 * plugins/flowdeck/src/__tests__/orchestration-gate-options-t11.test.ts
 *
 * Tests for #172 [T11]:
 *   1. Real CLI gate-list shape where `options` is a JSON string (`"[\"A\",\"B\"]"`).
 *   2. Invalid / non-array / non-string-element / blank JSON string `options` -> `undefined`.
 *   3. Array `options` preserved as-is.
 *   4. Deterministic run ordering preserved across parallel expansion when middle `run-show` resolves last.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'

import { createChatRegistry } from '../chat-registry.ts'
import { createOrchestrationService, parseGateOptions } from '../orchestration.ts'
import { createDefaultFlowDeckConfigV1 } from '../routing/config-store.ts'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function getFlagValue(args: readonly string[], flag: string): string {
  const idx = args.indexOf(flag)
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1]! : ''
}

describe('orchestration T11: gate options normalization and stable run ordering (#172)', () => {
  test('1. real CLI shape with JSON-string options maps to ["A", "B"] and trims/drops blank entries', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t11-gate-str-'))
    try {
      const orch = createOrchestrationService({
        dataDir: tmpDir,
        getWorkspaces: () => [],
        getFocusedCwd: () => tmpDir,
        chatRegistry: createChatRegistry({ dataDir: tmpDir }),
        getConfig: () => createDefaultFlowDeckConfigV1(),
        cliDeps: {
          resolveCli: async () => '/usr/local/bin/orca',
          bypassCache: true,
          execFile: async (_cmd, args) => {
            if (args[0] === 'orchestration' && args[1] === 'run-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: { runs: [{ id: 'run_a4', objective: 'fd-a4 drill' }] },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'run-show') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: { run: { id: 'run_a4' } },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'task-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: { tasks: [{ id: 'task_71ba3415bf51', title: '[#172] fd-a4 drill', status: 'in_progress' }] },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'worker-list') {
              return { stdout: JSON.stringify({ ok: true, result: { workers: [] } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'gate-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: {
                    gates: [
                      {
                        id: 'gate_f9fd0b4c34b8',
                        taskId: 'task_71ba3415bf51',
                        status: 'pending',
                        question: 'fd-a4 drill: answer A',
                        options: '["A","B"]',
                      },
                      {
                        id: 'gate_trimmed',
                        taskId: 'task_71ba3415bf51',
                        status: 'pending',
                        question: 'trimmed options',
                        options: '[" A ", "", "   ", "B "]',
                      },
                    ],
                  },
                }),
                stderr: '',
              }
            }
            return { stdout: JSON.stringify({ ok: true, result: { agents: [] } }), stderr: '' }
          },
        },
      })

      const snap = await orch.snapshot({ forceRefresh: true })
      assert.equal(snap.available, true)
      assert.equal(snap.runs.length, 1)
      const [realGate, trimmedGate] = snap.runs[0]!.gates
      assert.equal(realGate?.id, 'gate_f9fd0b4c34b8')
      assert.equal(realGate?.taskId, 'task_71ba3415bf51')
      assert.equal(realGate?.question, 'fd-a4 drill: answer A')
      assert.deepEqual(realGate?.options, ['A', 'B'])
      assert.deepEqual(trimmedGate?.options, ['A', 'B'])
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('2. invalid JSON, non-array JSON, non-string array items, or empty string lists yield undefined options', async () => {
    assert.equal(parseGateOptions('{broken json'), undefined)
    assert.equal(parseGateOptions('{"a":"b"}'), undefined)
    assert.equal(parseGateOptions('"A"'), undefined)
    assert.equal(parseGateOptions('123'), undefined)
    assert.equal(parseGateOptions('["A", 2]'), undefined)
    assert.equal(parseGateOptions('["A", null]'), undefined)
    assert.equal(parseGateOptions('[1, 2]'), undefined)
    assert.equal(parseGateOptions('[]'), undefined)
    assert.equal(parseGateOptions('["", "   "]'), undefined)
    assert.equal(parseGateOptions(null), undefined)
    assert.equal(parseGateOptions(undefined), undefined)

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t11-gate-invalid-'))
    try {
      const orch = createOrchestrationService({
        dataDir: tmpDir,
        getWorkspaces: () => [],
        getFocusedCwd: () => tmpDir,
        chatRegistry: createChatRegistry({ dataDir: tmpDir }),
        getConfig: () => createDefaultFlowDeckConfigV1(),
        cliDeps: {
          resolveCli: async () => '/usr/local/bin/orca',
          bypassCache: true,
          execFile: async (_cmd, args) => {
            if (args[0] === 'orchestration' && args[1] === 'run-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: { runs: [{ id: 'run_invalid', objective: 'invalid gate options' }] },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'run-show') {
              return { stdout: JSON.stringify({ ok: true, result: { run: { id: 'run_invalid' } } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'task-list') {
              return { stdout: JSON.stringify({ ok: true, result: { tasks: [] } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'worker-list') {
              return { stdout: JSON.stringify({ ok: true, result: { workers: [] } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'gate-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: {
                    gates: [
                      { id: 'g_bad_json', taskId: 't1', status: 'pending', question: 'bad json', options: '[bad' },
                      { id: 'g_not_array', taskId: 't1', status: 'pending', question: 'not array', options: '{"A":1}' },
                      { id: 'g_non_str', taskId: 't1', status: 'pending', question: 'non string', options: '["A", 42]' },
                    ],
                  },
                }),
                stderr: '',
              }
            }
            return { stdout: JSON.stringify({ ok: true, result: { agents: [] } }), stderr: '' }
          },
        },
      })

      const snap = await orch.snapshot({ forceRefresh: true })
      const gates = snap.runs[0]!.gates
      assert.equal(gates.length, 3)
      for (const gate of gates) {
        assert.equal(gate.options, undefined, `gate ${gate.id} must have undefined options`)
        assert.equal('options' in gate, false, `gate ${gate.id} must omit options key`)
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('3. array options are preserved as-is', async () => {
    assert.deepEqual(parseGateOptions(['继续', '暂停']), ['继续', '暂停'])

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t11-gate-arr-'))
    try {
      const orch = createOrchestrationService({
        dataDir: tmpDir,
        getWorkspaces: () => [],
        getFocusedCwd: () => tmpDir,
        chatRegistry: createChatRegistry({ dataDir: tmpDir }),
        getConfig: () => createDefaultFlowDeckConfigV1(),
        cliDeps: {
          resolveCli: async () => '/usr/local/bin/orca',
          bypassCache: true,
          execFile: async (_cmd, args) => {
            if (args[0] === 'orchestration' && args[1] === 'run-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: { runs: [{ id: 'run_arr', objective: 'array options' }] },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'run-show') {
              return { stdout: JSON.stringify({ ok: true, result: { run: { id: 'run_arr' } } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'task-list') {
              return { stdout: JSON.stringify({ ok: true, result: { tasks: [] } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'worker-list') {
              return { stdout: JSON.stringify({ ok: true, result: { workers: [] } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'gate-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: {
                    gates: [
                      {
                        id: 'gate_arr_1',
                        taskId: 't_arr',
                        status: 'pending',
                        question: 'choose option',
                        options: ['Alpha', 'Beta'],
                      },
                    ],
                  },
                }),
                stderr: '',
              }
            }
            return { stdout: JSON.stringify({ ok: true, result: { agents: [] } }), stderr: '' }
          },
        },
      })

      const snap = await orch.snapshot({ forceRefresh: true })
      assert.deepEqual(snap.runs[0]?.gates[0]?.options, ['Alpha', 'Beta'])
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('5. snapshot preserves run-list order even when middle run-show resolves last', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t11-run-order-'))
    try {
      const middleRunShowGate = createDeferred<{ stdout: string; stderr: string }>()
      const showCompleted: string[] = []
      const outerShowsDone = new Set<string>()

      const orch = createOrchestrationService({
        dataDir: tmpDir,
        getWorkspaces: () => [],
        getFocusedCwd: () => tmpDir,
        chatRegistry: createChatRegistry({ dataDir: tmpDir }),
        getConfig: () => createDefaultFlowDeckConfigV1(),
        cliDeps: {
          resolveCli: async () => '/usr/local/bin/orca',
          bypassCache: true,
          execFile: async (_cmd, args) => {
            if (args[0] === 'orchestration' && args[1] === 'run-list') {
              return {
                stdout: JSON.stringify({
                  ok: true,
                  result: {
                    runs: [
                      { id: 'run_first', objective: 'First run' },
                      { id: 'run_middle', objective: 'Middle run' },
                      { id: 'run_last', objective: 'Last run' },
                    ],
                  },
                }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'run-show') {
              const runId = getFlagValue(args, '--id')
              if (runId === 'run_middle') {
                const res = await middleRunShowGate.promise
                showCompleted.push(runId)
                return res
              }
              showCompleted.push(runId)
              outerShowsDone.add(runId)
              if (outerShowsDone.has('run_first') && outerShowsDone.has('run_last')) {
                setImmediate(() => {
                  middleRunShowGate.resolve({
                    stdout: JSON.stringify({ ok: true, result: { run: { id: 'run_middle' } } }),
                    stderr: '',
                  })
                })
              }
              return {
                stdout: JSON.stringify({ ok: true, result: { run: { id: runId } } }),
                stderr: '',
              }
            }
            if (args[0] === 'orchestration' && args[1] === 'task-list') {
              return { stdout: JSON.stringify({ ok: true, result: { tasks: [] } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'worker-list') {
              return { stdout: JSON.stringify({ ok: true, result: { workers: [] } }), stderr: '' }
            }
            if (args[0] === 'orchestration' && args[1] === 'gate-list') {
              return { stdout: JSON.stringify({ ok: true, result: { gates: [] } }), stderr: '' }
            }
            return { stdout: JSON.stringify({ ok: true, result: { agents: [] } }), stderr: '' }
          },
        },
      })

      const snap = await orch.snapshot({ forceRefresh: true })
      assert.equal(showCompleted.length, 3, 'all three run-show calls must complete')
      assert.equal(showCompleted[showCompleted.length - 1], 'run_middle', 'middle run-show must finish last')
      assert.deepEqual(
        snap.runs.map((r) => r.runId),
        ['run_first', 'run_middle', 'run_last'],
        'snapshot runs must keep exact run-list order',
      )
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
