// The T4 delivery decisions of packages/mattpocock-deck/src/panel/shell/delivery-outcome.ts, pure so they run
// in Node: which target is preselected from the host's `deck.deliver.targets` answer and the caller's wish,
// what goes on the wire for `deck.deliver.send`, and how launch and type answers map onto the outcome the
// calling feature awaits. They replace the delivery cases of v0.1's sidecar-api.test.mts.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { DeliverTargetsData } from '../../plugins/mattpocock-deck/src/orca-types.ts';
import {
  buildDeliverSendRequest,
  deliveryFailureText,
  deliveryOutcomeOf,
  failureText,
  pickInitialMode,
} from '../src/panel/shell/delivery-outcome.ts';

const TARGETS: DeliverTargetsData = {
  modes: ['launch', 'type'],
  defaultMode: 'launch',
  defaultAgent: 'claude',
  defaultAutoEnter: false,
  workspaceId: 'ws-1',
  cwd: '/ws/demo',
  terminals: [{ id: 'term-1', title: 'zsh' }, { id: 'term-2', title: 'bash' }],
};

test('pickInitialMode: the caller’s wish wins when the host offers it', () => {
  assert.equal(pickInitialMode(TARGETS, 'new-session'), 'launch');
  assert.equal(pickInitialMode(TARGETS, 'send'), 'type');
  assert.equal(pickInitialMode(TARGETS, 'context'), 'type');
  assert.equal(pickInitialMode(TARGETS, 'auto'), 'launch', 'without a wish the host default is preselected');
  assert.equal(pickInitialMode(TARGETS, undefined), 'launch');
  // A wish the host cannot honour falls back to the host default.
  assert.equal(pickInitialMode({ ...TARGETS, modes: ['launch'] }, 'send'), 'launch');
  assert.equal(pickInitialMode({ ...TARGETS, modes: ['type'] }, 'new-session'), 'type');
  // A host default that is not offered falls back to the first offered mode.
  assert.equal(pickInitialMode({ ...TARGETS, modes: ['type'], defaultMode: 'launch' }, undefined), 'type');
  // No targets yet (still loading) is launch, which is what the preview step shows.
  assert.equal(pickInitialMode(null, undefined), 'launch');
  assert.equal(pickInitialMode(null, 'send'), 'launch');
  assert.equal(pickInitialMode({ ...TARGETS, modes: [] }, 'send'), 'launch');
});

test('buildDeliverSendRequest: launch sends the agent, type sends the terminal and the enter flag', () => {
  const base = { text: 'Diagnose 【ticket】', cwd: '/ws/demo', targetsCwd: '/ws/host', workspaceId: 'ws-1', title: 'Diagnose' };
  assert.deepEqual(
    buildDeliverSendRequest({ ...base, mode: 'launch', agent: '  glm  ', terminalId: 'term-1', autoEnter: true }),
    { mode: 'launch', cwd: '/ws/demo', workspaceId: 'ws-1', agent: 'glm', text: 'Diagnose 【ticket】', title: 'Diagnose' },
    'a launch carries no terminalId and no enter flag, and the agent is trimmed',
  );
  assert.deepEqual(
    buildDeliverSendRequest({ ...base, mode: 'type', agent: 'glm', terminalId: 'term-2', autoEnter: true }),
    { mode: 'type', cwd: '/ws/demo', workspaceId: 'ws-1', terminalId: 'term-2', text: 'Diagnose 【ticket】', title: 'Diagnose', enter: true },
    'a type carries no agent',
  );
  assert.deepEqual(
    buildDeliverSendRequest({ ...base, mode: 'type', terminalId: 'term-2' }),
    { mode: 'type', cwd: '/ws/demo', workspaceId: 'ws-1', terminalId: 'term-2', text: 'Diagnose 【ticket】', title: 'Diagnose', enter: false },
    'enter defaults to false',
  );
  // The caller's cwd wins over the host’s; otherwise the host’s is used; a null host cwd is dropped.
  assert.equal(buildDeliverSendRequest({ mode: 'launch', text: 'x', targetsCwd: '/ws/host' }).cwd, '/ws/host');
  assert.equal(buildDeliverSendRequest({ mode: 'launch', text: 'x', targetsCwd: null }).cwd, undefined);
  assert.equal(buildDeliverSendRequest({ mode: 'launch', text: 'x', workspaceId: null }).workspaceId, undefined);
  // Optional fields stay absent rather than empty.
  const minimal = buildDeliverSendRequest({ mode: 'launch', text: 'x', agent: '   ', title: '' });
  assert.deepEqual(minimal, { mode: 'launch', text: 'x' });
  const noTerminal = buildDeliverSendRequest({ mode: 'type', text: 'x' });
  assert.deepEqual(noTerminal, { mode: 'type', text: 'x', enter: false });
});

test('deliveryOutcomeOf: a launch starts a new session, a typed answer is a message, a refusal is null', () => {
  assert.deepEqual(deliveryOutcomeOf({ ok: true, status: 'sent', mode: 'launch', terminalId: 'term-9' }, 'launch'), { ok: true, via: 'new-session', id: 'term-9' });
  assert.deepEqual(deliveryOutcomeOf({ ok: true, status: 'sent', mode: 'launch' }, 'launch'), { ok: true, via: 'new-session' });
  assert.deepEqual(deliveryOutcomeOf({ ok: true, status: 'typed', mode: 'type', terminalId: 'term-1' }, 'type'), { ok: true, via: 'message', id: 'term-1' });
  // Either side saying type counts as typed (v0.1 rule), so a host that typed despite a launch request is a message.
  assert.deepEqual(deliveryOutcomeOf({ ok: true, status: 'typed', mode: 'type', terminalId: 'term-1' }, 'launch'), { ok: true, via: 'message', id: 'term-1' });
  assert.deepEqual(deliveryOutcomeOf({ ok: true, status: 'sent', mode: 'launch' }, 'type'), { ok: true, via: 'message' });
  assert.deepEqual(deliveryOutcomeOf({ ok: true, status: 'sent', mode: 'launch' }, 'launch'), { ok: true, via: 'new-session' });
  // Refusals are not outcomes.
  assert.equal(deliveryOutcomeOf({ ok: false, status: 'failed', mode: 'launch', detail: 'no agent' }, 'launch'), null);
  assert.equal(deliveryOutcomeOf(null, 'launch'), null);
  assert.equal(deliveryOutcomeOf(undefined, 'launch'), null);
});

test('deliveryFailureText: the worker’s reason, or the fallback when it gave none', () => {
  assert.equal(deliveryFailureText({ ok: false, status: 'failed', mode: 'launch', detail: 'no agent named glm' }, '送达失败'), 'no agent named glm');
  assert.equal(deliveryFailureText({ ok: false, status: 'failed', mode: 'launch', detail: '' }, '送达失败'), '送达失败');
  assert.equal(deliveryFailureText(null, '送达失败'), undefined, 'a missing answer is not a refusal to report');
  assert.equal(deliveryFailureText({ ok: true, status: 'sent', mode: 'launch' }, '送达失败'), undefined);
});

test('failureText: a DeckRpcError’s message, any error’s message, or the value itself', async () => {
  const { DeckRpcError } = await import('../src/panel/rpc/OrcaRpcClient.ts');
  assert.equal(failureText(new DeckRpcError('timeout', '请求超时：deck.deliver.send')), '请求超时：deck.deliver.send');
  assert.equal(failureText(new Error('  bridge dropped  ')), 'bridge dropped');
  assert.equal(failureText({ message: 'from a plain object' }), 'from a plain object');
  assert.equal(failureText({ message: '   ' }), '[object Object]');
  assert.equal(failureText('plain string'), 'plain string');
  assert.equal(failureText(undefined), 'undefined');
});
