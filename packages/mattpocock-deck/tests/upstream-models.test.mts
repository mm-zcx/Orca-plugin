// D7: the pure models the panel relies on, imported directly from src/panel: the seven
// Map V2 model modules, board-model, checks-model and skills-model.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SKILLS } from '../src/shared/matt-skills.ts';
import { projectBoardItems } from '../src/panel/features/board/board-snapshot.ts';
import { computeQuickCounts, filterBoardItems, resolveSelectedItem, scopeForItem } from '../src/panel/features/board/board-model.ts';
import { buildCandidateViews, classifyStepTone, formatBackendLabel, normalizeCheckItems } from '../src/panel/features/checks/checks-model.ts';
import {
  KNOWN_SKILL_NAME_SET,
  RECOMMENDED_SKILL_NAME,
  SKILL_STACK_MAX,
  mergeSkillCatalog,
  popSkillLayer,
  pushSkillLayer,
  resolveActiveCopyPath,
  updateSkillLayerById,
  type SkillDetailLayer,
} from '../src/panel/features/skills/skills-model.ts';
import { cardPropsOf, cardPropsListOf } from '../src/panel/features/map-v2/model/cardPropsOf.ts';
import { mapDetailPageModelOf } from '../src/panel/features/map-v2/model/mapDetailPageModel.ts';
import {
  MAP_PROFILE_CAPPED_LIMIT,
  containerKindOfRow,
  mapErrorTextOf,
  mapFeedSegmentsOf,
  mapProfileOf,
  mapProgressPercentOf,
} from '../src/panel/features/map-v2/model/mapProfile.ts';
import { boardCountsOf, orderClosedTickets, orderOpenTickets, orderTicketBoard } from '../src/panel/features/map-v2/model/ticketBoard.ts';
import {
  CARD_ACTION_BY_SOURCE,
  CARD_STATUS_COPY_KEY,
  cardActionOf,
  detailTopGate,
  rowCardIdOf,
  ticketCardFactsOf,
  ticketCardStatusOf,
  ticketFactsContextOf,
  ticketLabelNamesOf,
  ticketNumberOf,
  ticketTypeOf,
  updatedTextOf,
} from '../src/panel/features/map-v2/model/ticketCardFacts.ts';
import { ticketFeedOf } from '../src/panel/features/map-v2/model/ticketFeed.ts';
import type { MapTicketRow, TicketCardFacts, TicketFactsEnv, TicketFactsContext } from '../src/panel/features/map-v2/model/mapDetailTypes.ts';
import { mergeIncrementalSnapshot, summarizeWorkspaceCounts } from '../src/panel/state/snapshot-merge.ts';
import type { WorkspaceDraftState } from '../src/panel/state/store.ts';

// The model does not know any language: `textOf` is a stub that answers with the key, so the
// assertions below name copy keys rather than Chinese or English strings.
const env: TicketFactsEnv = { cardIdPrefix: 'map-7', colorOf: null, actionOf: () => 'execute', textOf: (key) => key };

const row = (n: number, extra: Partial<MapTicketRow> = {}): MapTicketRow => ({
  key: String(n).padStart(2, '0'),
  number: n,
  title: `Ticket ${n}`,
  state: 'OPEN',
  ...extra,
});

const contextOf = (rows: MapTicketRow[]): TicketFactsContext => ticketFactsContextOf(rows, env);
const factsOf = (rows: MapTicketRow[]): TicketCardFacts[] => rows.map((one) => ticketCardFactsOf(one, contextOf(rows)));

/**
 * One map holding every status, in a shuffled order:
 *   #2 在办 · #1 and #9 可接 · #5 blocked by the zero-padded '09' · #3 blocked by #1 · #10 blocked by #2 ·
 *   #4 blocked by #99, which is not in the map · #7 closed · #6 merged while still OPEN · one row without a number.
 */
function mixedRows(): MapTicketRow[] {
  return [
    row(6, { title: 'Merged although OPEN', mergedAt: '2026-01-02T00:00:00Z' }),
    row(10, { blockedBy: [2] }),
    row(1),
    row(7, { state: 'CLOSED', closedAt: '2026-12-10T10:00:00Z' }),
    row(4, { blockedBy: [99] }),
    { key: 'no-number', title: 'No number at all', state: 'OPEN' },
    row(9),
    row(2, { claimedBy: 'mei' }),
    row(3, { blockedBy: [1] }),
    row(5, { blockedBy: ['09'] }),
  ];
}

test('orderTicketBoard places 在办 → 可接 → 被挡 → 已完成, grouping blocked cards by their blocker', () => {
  const facts = factsOf(mixedRows());
  const board = orderTicketBoard(facts);

  assert.deepEqual(board.open.map((one) => one.status), ['doing', 'ready', 'ready', 'ready', 'blocked', 'blocked', 'blocked', 'blocked']);
  assert.deepEqual(board.open.map((one) => one.number), [2, 1, 9, null, 3, 10, 5, 4]);
  assert.deepEqual(board.closed.map((one) => one.number), [7, 6], 'the most recently closed first; a merged row counts as closed');
  // 被挡段按挡路者编号聚拢：1 挡住 3，2 挡住 10，9 挡住 5（'09' 补零后与 #9 是同一张），图外的 99 挡住 4。
  assert.deepEqual(board.open.slice(4).map((one) => one.blockedBy?.no ?? null), ['1', '2', '9', '99']);
  assert.equal(board.open[6]?.blockedBy?.no, '9');
  assert.equal(board.open[3]?.number, null, 'a row without a number sorts last inside its section and is not dropped');
  assert.equal(board.open.length + board.closed.length, 10);
});

test('the sort does not read input order, drop a ticket or loop on dirty blocking data', () => {
  const rows = mixedRows();
  const forward = orderTicketBoard(factsOf(rows));
  const backward = orderTicketBoard(factsOf([...rows].reverse()));
  assert.deepEqual(backward.open.map((one) => one.rowKey), forward.open.map((one) => one.rowKey));
  assert.deepEqual(backward.closed.map((one) => one.rowKey), forward.closed.map((one) => one.rowKey));

  const dirty: MapTicketRow[] = [
    row(11, { blockedBy: [12] }),
    row(12, { blockedBy: [11] }),
    row(13, { blockedBy: [13] }),
    row(14, { key: '14-a', title: 'same number A' }),
    row(14, { key: '14-b', title: 'same number B' }),
    { key: 'k1', title: 'key only', blockedBy: ['k2'] },
  ];
  const facts = factsOf(dirty);
  const board = orderTicketBoard(facts);
  const keys = [...board.open, ...board.closed].map((one) => one.rowKey);
  assert.deepEqual([...keys].sort(), ['11', '12', '13', '14-a', '14-b', 'k1'], 'each row appears exactly once');
  assert.deepEqual(board.open.map((one) => one.status), ['ready', 'ready', 'blocked', 'blocked', 'blocked', 'blocked']);
  assert.equal(orderOpenTickets(facts).length, 6);
  assert.deepEqual(orderClosedTickets(facts), []);
  const ids = facts.map((one) => one.cardId);
  assert.equal(new Set(ids).size, 6, 'duplicate numbers with distinct keys get distinct card ids');
  assert.deepEqual(facts.map((one) => [one.rowKey, one.status]), [
    ['11', 'blocked'], ['12', 'blocked'], ['13', 'blocked'], ['14-a', 'ready'], ['14-b', 'ready'], ['k1', 'blocked'],
  ], 'a cycle, a self-block and an unresolvable key all end up blocked, never dropped');
  // Fully identical rows (same number, key and title) keep their input order, as the model documents.
  const twins = factsOf([row(20, { title: 'Twin' }), row(20, { title: 'Twin' })]);
  assert.deepEqual(orderTicketBoard(twins).open.map((one) => one.number), [20, 20]);
});

test('a blocker outside the map blocks unless it is explicitly read as closed', () => {
  const openMap: Record<string, boolean> = { 1: true };

  assert.equal(ticketCardStatusOf(row(1, { blockedBy: [42] }), openMap), 'blocked', 'no reference table: unknown counts as blocking');
  assert.equal(ticketCardStatusOf(row(1, { blockedBy: [42] }), openMap, {}), 'blocked', 'a reference without a state is still unknown');
  assert.equal(ticketCardStatusOf(row(1, { blockedBy: [42] }), openMap, { 42: 'open' }), 'blocked');
  assert.equal(ticketCardStatusOf(row(1, { blockedBy: [42] }), openMap, { 42: 'closed' }), 'ready', 'only an explicit CLOSED lets the ticket through');
  assert.equal(ticketCardStatusOf(row(1, { blockedBy: [42, 43] }), openMap, { 42: 'closed' }), 'blocked', 'one remaining blocker is enough');
  assert.equal(ticketCardStatusOf(row(1, { blockedBy: [42] }), openMap, { 43: 'closed' }), 'blocked');

  // A blocker inside the map is judged by its own row, whatever the reference table says.
  const inMap = factsOf([
    row(1, { blockedBy: [2, 3], blockedByRefs: [{ key: 2, state: 'OPEN' }, { key: 3, state: 'CLOSED' }] }),
    row(2, { state: 'CLOSED' }),
    row(3),
  ]);
  assert.equal(inMap[0]?.status, 'blocked', '#3 is open, so #1 stays blocked');
  const onlyClosed = factsOf([row(1, { blockedBy: [2], blockedByRefs: [{ key: 2, state: 'OPEN' }] }), row(2, { state: 'CLOSED' })]);
  assert.equal(onlyClosed[0]?.status, 'ready', 'the closed row wins over a reference that says OPEN');
  const refOnAnotherRow = factsOf([row(1, { blockedBy: [3] }), row(2, { blockedBy: [3], blockedByRefs: [{ key: 3, state: 'OPEN' }] })]);
  assert.equal(refOnAnotherRow[0]?.status, 'blocked', 'the reference table is shared: what #2 read about #3 also applies to #1');

  // Conflicting references for one off-map blocker resolve to "open", the safe side.
  for (const refs of [
    [{ key: 42, state: 'CLOSED' }, { key: 42, state: 'OPEN' }],
    [{ key: 42, state: 'OPEN' }, { key: 42, state: 'CLOSED' }],
  ]) {
    const facts = factsOf([
      row(1, { blockedBy: [42], blockedByRefs: [refs[0]!] }),
      row(2, { blockedBy: [42], blockedByRefs: [refs[1]!] }),
    ]);
    assert.deepEqual(facts.map((one) => one.status), ['blocked', 'blocked']);
  }
});

test('在办 wins over 被挡, and the blocked seal and the blocking chip agree with each other', () => {
  const facts = factsOf([
    row(1, { blockedBy: [2] }),
    row(2, { claimedBy: 'mei', blockedBy: [3] }),
    row(3, { blockedBy: [2] }),
  ]);
  assert.deepEqual(facts.map((one) => one.status), ['blocked', 'doing', 'blocked']);
  assert.equal(facts[1]?.blockedBy, null, 'a claimed card carries no seal even though it lists blockers');
  assert.equal(facts[1]?.claimedBy, 'mei');
  assert.equal(facts[1]?.pickCorner, 'doing');
  assert.equal(facts[0]?.pickCorner, null);

  // #2 blocks #1 and #3; the chip on #2 points at the smaller of the two, and both seals point back at #2's card.
  assert.equal(facts[0]?.blockedBy?.no, '2');
  assert.equal(facts[2]?.blockedBy?.no, '2');
  assert.equal(facts[1]?.blocks?.no, '1');
  assert.equal(facts[0]?.blockedBy?.cardId, facts[1]?.cardId);
  assert.equal(facts[1]?.blocks?.cardId, facts[0]?.cardId);
  assert.equal(facts[0]?.blocks, null, 'a blocked card does not claim to block anything');
});

test('the action gate greys out only for explicitly unfinished blockers', () => {
  const gate = (rows: MapTicketRow[], n: number) => factsOf(rows).find((one) => one.number === n)?.actionGate;

  assert.deepEqual(gate([row(1, { blockedBy: [42] })], 1), { clickable: true, reason: 'none', blockedNumbers: [] }, 'unknown off-map: blocked seal, button still usable');
  assert.deepEqual(gate([row(1, { blockedBy: [42], blockedByRefs: [{ key: 42 }] })], 1), { clickable: true, reason: 'none', blockedNumbers: [] });
  assert.deepEqual(gate([row(1, { blockedBy: [42], blockedByRefs: [{ key: 42, state: 'CLOSED' }] })], 1), { clickable: true, reason: 'none', blockedNumbers: [] });
  assert.deepEqual(gate([row(1, { blockedBy: [42], blockedByRefs: [{ key: 42, state: 'OPEN' }] })], 1), { clickable: false, reason: 'blocked', blockedNumbers: [42] });
  assert.deepEqual(gate([row(3, { blockedBy: [1, 2] }), row(1), row(2, { state: 'CLOSED' })], 3), { clickable: false, reason: 'blocked', blockedNumbers: [1] });
  assert.deepEqual(gate([row(3, { blockedBy: [2, 2, 1] }), row(1), row(2)], 3)?.blockedNumbers, [1, 2], 'sorted and deduplicated');
  assert.deepEqual(gate([row(1, { state: 'CLOSED' })], 1), { clickable: false, reason: 'closed', blockedNumbers: [] });
  assert.deepEqual(gate([row(1, { mergedAt: '2026-01-01T00:00:00Z' })], 1), { clickable: false, reason: 'closed', blockedNumbers: [] });
  const greyed = factsOf([row(3, { blockedBy: [42], blockedByRefs: [{ key: 42, state: 'OPEN' }] }), row(4, { state: 'CLOSED' })]);
  assert.equal(greyed[0]?.actionTip, 'tip.detailBlockedBy', 'a greyed-out button explains itself');
  assert.equal(greyed[1]?.actionTip, 'tip.detailClosedReadonly');
  const unknown = factsOf([row(5, { blockedBy: [42] })]);
  assert.deepEqual([unknown[0]?.status, unknown[0]?.actionTip], ['blocked', ''], 'an unknown blocker seals the card but leaves the button and its tip alone');

  assert.deepEqual(detailTopGate(row(1, { blockedBy: [2] }), [{ number: 2, state: 'open' }]), { clickable: false, reason: 'blocked', blockedNumbers: [2] });
  assert.deepEqual(detailTopGate(row(1), [{ number: 0 }, { number: -1 }, { number: 1.5 }, {}, { number: 2 }]), { clickable: true, reason: 'none', blockedNumbers: [] });
  assert.deepEqual(detailTopGate(null), { clickable: true, reason: 'none', blockedNumbers: [] }, 'no row means nothing is known to block');
});

test('the small fact builders in ticketCardFacts read both backend shapes', () => {
  assert.equal(ticketNumberOf(row(7)), 7);
  assert.equal(ticketNumberOf({ key: '01' }), 1);
  assert.equal(ticketNumberOf({ key: 'abc' }), null);
  assert.equal(ticketNumberOf({}), null);
  assert.equal(ticketNumberOf({}), null);

  assert.deepEqual(ticketLabelNamesOf({ labels: ['Bug', 'wayfinder:task', 'bug', { name: 'ui', color: 'ff0000' }, { name: 'Bug' }, { name: '' }] }), ['Bug', 'wayfinder:task', 'bug', 'ui']);
  assert.deepEqual(ticketLabelNamesOf({}), []);

  assert.equal(ticketTypeOf({ labels: ['wayfinder:research'] }), 'research');
  assert.equal(ticketTypeOf({ labels: [{ name: 'wayfinder:grilling' }] }), 'grilling');
  assert.equal(ticketTypeOf({ type: ' spec ' }), 'spec');
  assert.equal(ticketTypeOf({ labels: ['wayfinder:unknown'], type: '' }), 'issue');
  assert.equal(ticketTypeOf({}), 'issue');

  assert.equal(cardActionOf('takeover'), 'claim');
  assert.equal(cardActionOf('discuss'), 'grill');
  assert.equal(cardActionOf('prototype'), 'proto');
  assert.equal(cardActionOf('nonsense'), 'execute');
  assert.equal(cardActionOf(''), 'execute');
  assert.deepEqual(Object.keys(CARD_ACTION_BY_SOURCE).sort(), ['diagnose', 'discuss', 'execute', 'fix', 'implement', 'prototype', 'research', 'supplement', 'takeover']);
  assert.deepEqual(new Set(Object.values(CARD_ACTION_BY_SOURCE)), new Set(['diagnose', 'fix', 'execute', 'claim', 'supplement', 'research', 'grill', 'proto', 'implement']));
  assert.deepEqual(CARD_STATUS_COPY_KEY, { ready: 'card.pickReady', doing: 'card.doing', blocked: 'card.blockedCount', closed: 'card.closedState' });
  assert.deepEqual(factsOf(mixedRows()).reduce((acc, one) => ({ ...acc, [one.status]: one.footText }), {}), CARD_STATUS_COPY_KEY);

  assert.equal(updatedTextOf({ updatedAt: '2026-12-05T08:00:00Z' }), '12-05');
  assert.equal(updatedTextOf({ updatedAt: '2026-99-99' }), '');
  assert.equal(updatedTextOf({ updatedAt: 'yesterday' }), '');
  assert.equal(updatedTextOf({}), '');

  assert.equal(rowCardIdOf('map-7', '12', '12'), 'map-7-12');
  assert.equal(rowCardIdOf('map-7', '1', '01'), 'map-7-1-01', 'a row key that differs from the number is part of the id');
  assert.equal(rowCardIdOf('map-7', '', '01'), null);
  assert.equal(rowCardIdOf(null, '1', '1'), null);
  assert.equal(factsOf([{ key: '01', number: 1 }])[0]?.cardId, 'map-7-1-01', 'a zero-padded key is kept in the id');
  assert.equal(factsOf([{ key: '01' }])[0]?.cardId, 'map-7-1-01', 'the number is parsed from the key');
  assert.equal(factsOf([{ key: '01' }])[0]?.number, 1);
  assert.equal(factsOf([{ key: '1', number: 1 }])[0]?.cardId, 'map-7-1');
});

test('cardPropsOf translates facts into the card contract without losing a badge', () => {
  const [blocked, blocker] = factsOf([row(1, { blockedBy: [2], labels: ['bug'] }), row(2, { labels: [{ name: 'wayfinder:task', color: '8b5cf6' }] })]);
  assert.ok(blocked && blocker);

  const closed = cardPropsOf(factsOf([row(3, { state: 'CLOSED' })])[0]!);
  assert.equal(closed.closed, true);
  assert.equal(closed.bugCorner, false);
  assert.equal(closed.claimedBy, null);
  assert.equal(closed.blockedBy, null);
  assert.equal(closed.blocksChip, null);
  assert.equal(closed.note, undefined);

  const props = cardPropsOf(blocked, null, { bug: 'd73a4a' });
  assert.equal(props.noText, '#1');
  assert.equal(props.title, 'Ticket 1');
  assert.equal(props.closed, false);
  assert.equal(props.bugCorner, true);
  assert.equal(props.footActionText, 'card.blockedCount');
  assert.deepEqual(props.blockedBy, { no: '2', title: 'Ticket 2', cardId: blocker.cardId });
  assert.deepEqual(props.actionGate, { disabled: true, tip: 'tip.detailBlockedBy', reason: 'blocked', blockedNumbers: [2] });
  assert.deepEqual(props.tags, [], 'a bug is drawn as the corner triangle, not as a type tag');
  assert.equal(props.colorOf?.bug, 'd73a4a');
  assert.equal(props.onMain, null, 'no handler, no callback');
  assert.equal(props.onNew, null);

  const blockerProps = cardPropsOf(blocker);
  assert.deepEqual(blockerProps.blocksChip, { no: '1', title: 'Ticket 1' });
  assert.deepEqual(blockerProps.tags, [{ text: 'type.task', color: '8b5cf6' }], 'a label colour travels with the label; the caption is a copy key');

  const seen: TicketCardFacts[] = [];
  const bound = cardPropsListOf(factsOf([row(1), row(2)]), { onMain: (one) => seen.push(one), onCopy: (one) => seen.push(one) });
  assert.equal(bound.length, 2);
  bound[1]?.onMain?.();
  bound[0]?.onCopy?.();
  assert.deepEqual(seen.map((one) => one.number), [2, 1], 'a callback receives the ticket of the card it was bound to');
});

test('ticketFeedOf merges a fetched page into the snapshot by ticket number instead of replacing it', () => {
  const one = row(1);
  const two = row(2, { title: 'Old title' });
  const three = row(3);
  const snapshotRows = [one, two, three];
  const snapshot = { tickets: snapshotRows, stats: { total: 3, open: 3, closed: 0 } };
  const snapshotJson = JSON.stringify(snapshot);

  const changedTwo = row(2, { title: 'New title', state: 'CLOSED', closedAt: '2026-12-01T00:00:00Z' });
  const four = row(4);
  const feed = ticketFeedOf({ mode: 'real', items: [changedTwo, four], stats: { total: 4, open: 3, closed: 1 }, total: 4 }, snapshot);

  assert.deepEqual(feed.rows.map((r) => r.key), ['01', '02', '03', '04'], 'snapshot rows first, changed ones in place, new ones appended');
  assert.equal(feed.rows[1]?.title, 'New title');
  assert.equal(feed.rows[0], one, 'untouched rows are the same objects');
  assert.equal(feed.rows[3], four);
  assert.equal(JSON.stringify(snapshot), snapshotJson, 'neither input array is mutated');
  assert.equal(two.title, 'Old title');
  assert.equal(feed.state, 'ready');
  assert.equal(feed.source, 'requested');
  assert.equal(feed.total, 4);
  assert.equal(feed.capped, false);
  assert.equal(feed.missing, 0);
  assert.equal(feed.empty, false);
  assert.equal(feed.stats?.total, 4, 'a successful fetch reports its own stats');

  // A short reply (truncated or partial) must not make known tickets disappear (#1695).
  const short = ticketFeedOf({ mode: 'real', items: [row(9)], total: 500, capped: true, missing: 496 }, snapshot);
  assert.deepEqual(short.rows.map((r) => r.key), ['01', '02', '03', '09']);
  assert.equal(short.capped, true);
  assert.equal(short.missing, 496);

  // The merge key is the number when there is one, otherwise the raw key (no zero-padding is inferred).
  const sameNumber = ticketFeedOf({ mode: 'real', items: [{ key: '09', number: 9, title: 'Padded key, same number' }] }, { tickets: [row(9)] });
  assert.deepEqual(sameNumber.rows.map((r) => r.title), ['Padded key, same number']);
  const keyOnly = ticketFeedOf({ mode: 'real', items: [{ key: '09', title: 'Key only' }] }, { tickets: [row(9)] });
  assert.equal(keyOnly.rows.length, 2, "'09' as a bare key is not recognised as #9 and arrives as a second row");

  // Rows without any identity cannot be merged, so they are appended as they come.
  const anonymous = ticketFeedOf({ mode: 'real', items: [{ title: 'No key' }, { title: 'No key either' }] }, { tickets: [row(1)] });
  assert.equal(anonymous.rows.length, 2, 'a row with neither number nor key is appended, and a second one replaces the first');
  assert.equal(anonymous.rows[1]?.title, 'No key either');
});

test('ticketFeedOf names the five fetch situations without inventing data', () => {
  const snapshot = { tickets: [row(1)], stats: { total: 1 } };

  const loading = ticketFeedOf({ mode: 'loading' }, snapshot);
  assert.deepEqual([loading.state, loading.source, loading.rows.length, loading.empty], ['loading', 'snapshot', 1, false]);

  const unsupported = ticketFeedOf({ mode: 'err', error: { kind: 'unsupported', message: 'not here' } }, snapshot);
  assert.deepEqual([unsupported.state, unsupported.failedMessage, unsupported.rows.length], ['unsupported', '', 1]);

  const failed = ticketFeedOf({ mode: 'err', error: { kind: 'network', message: 'x'.repeat(300) } }, snapshot);
  assert.deepEqual([failed.state, failed.source, failed.failedMessage.length, failed.rows.length], ['failed', 'snapshot', 120, 1], 'the reason is cut to 120 characters');
  assert.equal(ticketFeedOf({ mode: 'err', error: 'plain reason' }, snapshot).failedMessage, 'plain reason');

  const lying = ticketFeedOf({ mode: 'real' }, snapshot);
  assert.deepEqual([lying.state, lying.source, lying.rows.length, lying.empty], ['failed', 'snapshot', 1, false], 'a "successful" bucket without items is not passed off as complete');

  const none = ticketFeedOf(null, snapshot);
  assert.deepEqual([none.state, none.source, none.rows.length, none.total], ['ready', 'snapshot', 1, null], 'before the first fetch the snapshot is drawn without a loading notice');
  assert.deepEqual([ticketFeedOf(undefined, undefined).rows, ticketFeedOf(undefined, undefined).empty], [[], true]);
  assert.equal(ticketFeedOf(null, { tickets: [], stats: { total: 7 } }).empty, false, 'a closed map whose snapshot carries no tickets is not "empty"');
  assert.equal(ticketFeedOf(null, { tickets: [] }).empty, true);
  assert.equal(ticketFeedOf({ mode: 'loading' }, { tickets: [] }).empty, false);
});

test('mergeIncrementalSnapshot patches changed rows, drops missing ones and keeps the rest in order', () => {
  const prev = {
    version: 3,
    issues: [{ key: 'a', effortId: '', title: 'A', state: 'OPEN' }, { key: 'b', title: 'B' }, { key: 'c', title: 'C' }],
    maps: [{ key: 'm', effortId: 'eff', tickets: [{ key: '01', effortId: 'eff', title: 'T1' }, { key: '02', effortId: 'eff', title: 'T2' }] }],
    deck: { counts: { ready: 1 } },
    repo: 'kept',
  };
  const prevJson = JSON.stringify(prev);
  const delta = {
    changed: [
      { key: 'a', title: 'A2', state: 'CLOSED' },
      { key: '02', effortId: 'eff', title: 'T2b' },
      { key: 'new', title: 'New' },
    ],
    missing: ['b', 'eff:01'],
    counts: { bugs: 2 },
    version: 4,
  };

  const next = mergeIncrementalSnapshot(prev, delta) as typeof prev;
  assert.equal(JSON.stringify(prev), prevJson, 'the previous snapshot is not mutated');
  assert.deepEqual(next.issues.map((i) => [i.key, i.title, i.state]), [['a', 'A2', 'CLOSED'], ['c', 'C', undefined], ['02', 'T2b', undefined], ['new', 'New', undefined]], 'a changed row is patched where it was and appended where it was not');
  assert.deepEqual((next.maps[0] as { tickets: Array<{ key: string; title: string }> }).tickets.map((t) => [t.key, t.title]), [['02', 'T2b']]);
  assert.deepEqual(next.deck, { counts: { ready: 1 }, bugs: 2 }, 'count fields land on deck beside the ones already there');
  assert.equal(next.version, 4);
  assert.equal(next.repo, 'kept');
});

test('boardCountsOf agrees with the cards on the wall and with the map profile', () => {
  const rows = mixedRows();
  const facts = factsOf(rows);
  const counts = boardCountsOf(facts);

  assert.deepEqual(counts, { total: 10, closed: 2, ready: 3, doing: 1, blocked: 4 });
  assert.equal(counts.ready + counts.doing + counts.blocked + counts.closed, counts.total, 'the four buckets add up to the total');
  const recount = { ready: 0, doing: 0, blocked: 0, closed: 0 } as Record<string, number>;
  for (const one of facts) recount[one.status] += 1;
  assert.deepEqual(counts, { total: 10, ...recount });
  assert.deepEqual(boardCountsOf([]), { total: 0, closed: 0, ready: 0, doing: 0, blocked: 0 });

  const model = mapDetailPageModelOf({
    map: { key: '00', number: 0, title: 'Mixed map', tickets: rows, stats: { total: 10 } },
    bucket: { mode: 'real', items: rows, stats: { total: 10, open: 8, closed: 2 } },
    cardIdPrefix: 'map-7',
    actionOf: () => 'execute',
    textOf: (key) => key,
    effortId: 'demo',
  });
  assert.deepEqual(model.counts, counts, 'the page counts equal a separate count of the same cards');
  assert.deepEqual(model.profile.counts, counts, 'the profile shows the counts of what is drawn, not the fetch stats');
  assert.equal(model.feed.rows.length, counts.total);
  assert.equal(model.cards.sequence.length, counts.total);
  assert.equal(model.cards.open.length + model.cards.closed.length, counts.total);
  assert.deepEqual(model.cards.open.map((card) => card.closed), model.cards.open.map(() => false));
  assert.deepEqual(model.cards.closed.map((card) => card.closed), model.cards.closed.map(() => true));
  assert.deepEqual(model.cards.sequence.slice(0, 4).map((card) => card.noText), ['#2', '#1', '#9', ''], 'a ticket without a number has an empty number plate and still gets a card');
  assert.equal(model.profile.progressPercent, 20, '2 of 10 closed');
  assert.equal(model.profile.badgeKey, '00');
  assert.equal(model.profile.badgeEffortId, 'demo');
  assert.equal(model.profile.title, 'Mixed map');
});

test('mapProfile reads container kind, progress, the ticket sentence and snapshot errors', () => {
  assert.equal(containerKindOfRow({ type: 'spec' }), 'spec');
  assert.equal(containerKindOfRow({ type: 'map' }), 'map');
  assert.equal(containerKindOfRow({}), 'map');
  assert.equal(containerKindOfRow(null), 'map');

  assert.equal(mapProgressPercentOf(null), 0, 'an empty map does not draw a full progress bar');
  assert.equal(mapProgressPercentOf({ total: 0, closed: 0, ready: 0, doing: 0, blocked: 0 }), 0);
  assert.equal(mapProgressPercentOf({ total: 3, closed: 1, ready: 1, doing: 1, blocked: 0 }), 33);
  assert.equal(mapProgressPercentOf({ total: 8, closed: 3, ready: 0, doing: 0, blocked: 5 }), 38);
  assert.equal(mapProgressPercentOf({ total: 2, closed: 2, ready: 0, doing: 0, blocked: 0 }), 100);

  const stats = { total: 12, closed: 5 };
  assert.deepEqual(mapFeedSegmentsOf({ state: 'loading', stats, rows: [], capped: false, missing: 0, failedMessage: '', empty: false, source: 'snapshot', total: null }, 'map'), [{ key: 'map.subCount', params: { n: 12, c: 5 } }], 'while loading, known numbers are shown rather than placeholders');
  assert.deepEqual(mapFeedSegmentsOf({ state: 'loading', stats: null, rows: [] } as never, 'spec'), [{ key: 'map.specSubCount', params: { n: '–', c: '–' } }]);
  assert.deepEqual(mapFeedSegmentsOf({ state: 'unsupported' } as never, 'map'), [], 'an unsupported backend adds no sentence at all');
  assert.deepEqual(mapFeedSegmentsOf({ state: 'failed', failedMessage: 'boom' } as never, 'map'), [{ key: 'map.subCountFail', params: { msg: 'boom' } }]);
  assert.deepEqual(
    mapFeedSegmentsOf({ state: 'ready', stats: null, rows: new Array(9).fill(0), capped: true, missing: 4 } as never, 'map'),
    [{ key: 'map.subCount', params: { n: 9, c: 0 } }, { key: 'map.subCountCapped', params: { n: MAP_PROFILE_CAPPED_LIMIT } }, { key: 'map.subCountShort', params: { n: 4 } }],
  );
  assert.equal(MAP_PROFILE_CAPPED_LIMIT, 1000);
  assert.deepEqual(mapFeedSegmentsOf(null), []);

  assert.equal(mapErrorTextOf(null), '');
  assert.equal(mapErrorTextOf({}), '');
  assert.equal(mapErrorTextOf({ error: 'x'.repeat(400) }).length, 160);
  assert.equal(mapErrorTextOf({ error: { error: 'nested' } }), 'nested');

  const spec = mapProfileOf({ type: 'spec', key: '07', number: 7, title: 'Spec', destination: '' }, ticketFeedOf({ mode: 'loading' }, { stats: { total: 4, closed: 1 } }), { total: 4, closed: 1, ready: 1, doing: 0, blocked: 2 }, 'dir');
  assert.deepEqual(
    spec,
    {
      kind: 'spec', title: 'Spec', destination: '', hasDestination: false, counts: { total: 4, closed: 1, ready: 1, doing: 0, blocked: 2 }, progressPercent: 25,
      feedSegments: [{ key: 'map.specSubCount', params: { n: 4, c: 1 } }], errorText: '', badgeKey: '07', badgeEffortId: 'dir',
    },
  );
  assert.equal(mapProfileOf({ number: 3 }, null, null, null).badgeKey, 3, 'without a key the number is the badge');
  assert.equal(mapProfileOf({ title: 'x' }, null, null).badgeKey, null, 'nothing to show is better than an empty badge');
  assert.equal(mapProfileOf({ destination: 'Ship it' }, null, null).hasDestination, true);
});

test('board-model filters, counts and resolves items from the same projection', () => {
  const projection = projectBoardItems({
    canonicalCwd: '/w', rawCwd: '/w', rev: 1, backendId: 'markdown', syncState: 'idle', updatedAt: null, lastError: null, notifications: { items: [], unreadCount: 0 }, labelColors: [],
    snapshot: {
      maps: [{ key: 'm1', title: 'Map', tickets: [
        { key: '01', title: 'Fix login', state: 'OPEN', labels: ['bug'] },
        { key: '02', title: 'Write docs', state: 'OPEN', labels: ['ready-for-agent'] },
        { key: '03', title: 'Needs info', state: 'OPEN', labels: ['needs-info'] },
        { key: '04', title: 'On hold', state: 'OPEN', labels: ['ready-for-human'] },
        { key: '05', title: 'Blocked by 01', state: 'OPEN', blockedBy: ['01'] },
      ] }],
      issues: [{ key: '06', title: 'Standalone', state: 'OPEN', labels: ['Ready-For-Agent'] }, { key: '07', title: 'Done', state: 'CLOSED' }],
    },
  } as unknown as Parameters<typeof projectBoardItems>[0]);
  // The map itself is the first item; its five tickets and the two standalone issues follow.
  const items = projection.items;
  assert.deepEqual(items.map((item) => [item.key, item.kind, item.state]), [
    ['m1', 'map', 'open'], ['01', 'issue', 'open'], ['02', 'issue', 'open'], ['03', 'issue', 'open'], ['04', 'issue', 'open'], ['05', 'issue', 'open'], ['06', 'issue', 'open'], ['07', 'issue', 'closed'],
  ]);
  assert.equal(items[5]?.isBlocked, true);
  assert.equal(items[5]?.blockedBy[0]?.state, 'open', 'a blocker that is in the snapshot is resolved to its state');
  assert.equal(items[5]?.parentKey, 'm1');
  assert.equal(projection.containers.length, 1);

  assert.deepEqual(computeQuickCounts(items, 'all'), { total: 8, open: 7, closed: 1, all: 8, ready: 3, bug: 1, triage: 1 });
  assert.deepEqual(computeQuickCounts(items, 'open'), { total: 8, open: 7, closed: 1, all: 7, ready: 3, bug: 1, triage: 1 });
  assert.deepEqual(computeQuickCounts(items, 'closed'), { total: 8, open: 7, closed: 1, all: 1, ready: 0, bug: 0, triage: 0 });

  const draft = (patch: Partial<WorkspaceDraftState>): WorkspaceDraftState => ({ searchQuery: '', filterState: 'all', filterLabels: [], selectedTicketKey: null, commentDraft: '', quickFilter: 'all', ...patch });
  const keys = (d: WorkspaceDraftState) => filterBoardItems(items, d).map((item) => item.key);
  assert.deepEqual(keys(draft({})), ['m1', '01', '02', '03', '04', '05', '06', '07']);
  assert.deepEqual(keys(draft({ quickFilter: 'bug' })), ['01']);
  assert.deepEqual(keys(draft({ quickFilter: 'triage' })), ['03']);
  assert.deepEqual(keys(draft({ quickFilter: 'ready' })), ['m1', '02', '06'], 'a bug, a diagnostic and a ready-for-human ticket are not takeable');
  assert.deepEqual(keys(draft({ filterState: 'closed' })), ['07']);
  assert.deepEqual(keys(draft({ filterLabels: [' ready-for-agent '] })), ['02', '06'], 'label filters ignore case and surrounding space');
  assert.deepEqual(keys(draft({ filterLabels: ['bug', 'ready-for-agent'] })), []);
  assert.deepEqual(keys(draft({ searchQuery: '  DOCS ' })), ['02']);
  assert.deepEqual(keys(draft({ searchQuery: '#05' })), ['05']);

  assert.equal(resolveSelectedItem(items, items[2]!.id)?.key, items[2]!.key);
  assert.equal(resolveSelectedItem(items, '07')?.title, 'Done');
  assert.equal(resolveSelectedItem(items, 'nope'), null);
  assert.equal(resolveSelectedItem(items, ''), null);
  assert.deepEqual(scopeForItem(' eff ', 'map'), { effort: 'eff' });
  assert.deepEqual(scopeForItem('feat', 'spec'), { feature: 'feat' });
  assert.deepEqual(scopeForItem('x', 'issue'), { effort: 'x' });
  assert.deepEqual(scopeForItem('   '), {});

  const counts = summarizeWorkspaceCounts({ snapshot: { issues: [{ key: 'a', labels: ['ready-for-agent'] }, { key: 'b', state: 'CLOSED' }, { key: 'c', labels: ['bug'] }] }, checks: { items: [], passed: 2, total: 3 } });
  assert.deepEqual(counts, { ready: 1, bugs: 1, diagnostics: 0, openTotal: 2, closedTotal: 1, checksPassed: 2, checksTotal: 3 });
});

test('checks-model tones, backend labels, candidate order and step titles', () => {
  assert.equal(classifyStepTone('done'), 'pass');
  assert.equal(classifyStepTone(' PASS '), 'pass');
  assert.equal(classifyStepTone('ok'), 'pass');
  for (const s of ['fail', 'FAILED', 'error', 'missing', 'current']) assert.equal(classifyStepTone(s), 'fail', s);
  assert.equal(classifyStepTone('pending'), 'pending');
  assert.equal(classifyStepTone(''), 'pending');

  assert.equal(formatBackendLabel('GitHub', 'zh'), 'GitHub');
  assert.equal(formatBackendLabel('markdown', 'zh'), '本地 Markdown');
  assert.equal(formatBackendLabel('markdown', 'en'), 'Local Markdown');
  assert.equal(formatBackendLabel(null, 'en'), 'Unselected');
  assert.equal(formatBackendLabel(null, 'zh'), '未选择');

  const detect = {
    backendId: 'gitea',
    source: 'matches',
    candidates: [{ id: 'GitHub', available: true }, { id: 'gitlab', available: false }, { id: 'custom', available: true, reason: 'configured' }],
  };
  const views = buildCandidateViews(detect as never, null, 'en');
  assert.deepEqual(views.map((v) => v.id), ['markdown', 'github', 'gitlab', 'gitea', 'custom'], 'known backends in their fixed order, others after');
  assert.deepEqual(views.map((v) => [v.available, v.active]), [[false, false], [true, false], [false, false], [true, true], [true, false]]);
  assert.equal(views[0]?.reason, 'No local .scratch directory or Markdown tickets detected');
  assert.equal(views[1]?.reason, '', 'an available backend has no reason');
  assert.equal(views[2]?.reason, 'No matching GitLab repository configuration detected');
  assert.equal(views[3]?.reason, '', 'the active backend counts as available even when detection could not confirm it');
  assert.equal(views[4]?.reason, '', 'an available backend has no reason');
  assert.equal(buildCandidateViews({ candidates: [{ id: 'custom', available: false, reason: ' configured ' }] } as never, null, 'en')[4]?.reason, 'configured', 'a backend-specific reason is passed through');
  assert.equal(buildCandidateViews(detect as never, null, 'zh')[0]?.reason, '当前工作区未检测到本地 .scratch 目录或 Markdown 工单文件');
  assert.deepEqual(buildCandidateViews(null, null, 'en').map((v) => v.id), ['markdown', 'github', 'gitlab', 'gitea']);
  assert.equal(buildCandidateViews(null, 'markdown', 'en')[0]?.active, true, 'the stored backend is active when detection has not answered');

  const tr = (key: string): string => ({ 'check.md:scratchWritable.fail': '目录不可写', 'check.gh:authed.pass': '已登录' })[key] ?? key;
  const steps = normalizeCheckItems([
    { id: 'md:scratchWritable', status: 'fail', detail: ' EACCES ', hint: '' },
    { id: 'gh:authed', status: 'pass' },
    { id: 'custom:step', status: 'pending', title: 'Custom' },
    { id: 'custom:titled', status: 'done', title: 'custom:titled' },
    null,
  ] as never, tr);
  assert.deepEqual(steps, [
    { id: 'md:scratchWritable', title: '目录不可写', status: 'fail', tone: 'fail', detail: 'EACCES', hint: '' },
    { id: 'gh:authed', title: '已登录', status: 'pass', tone: 'pass', detail: '', hint: '' },
    { id: 'custom:step', title: 'Custom', status: 'pending', tone: 'pending', detail: '', hint: '' },
    { id: 'custom:titled', title: 'custom:titled', status: 'done', tone: 'pass', detail: '', hint: '' },
  ], 'an unmapped step keeps a real title but never echoes its own id as a title');
});

test('skills-model keeps the 27-skill catalog whole and manages the reading stack', () => {
  assert.equal(SKILLS.length, 27);
  assert.equal(KNOWN_SKILL_NAME_SET.size, 27);
  assert.equal(RECOMMENDED_SKILL_NAME, 'ask-matt');
  assert.equal(KNOWN_SKILL_NAME_SET.has('ask-matt'), true);

  const catalog = mergeSkillCatalog([{ name: SKILLS[3]!.name, installed: true, source: 'user-global', path: '/home/.claude/skills/x/SKILL.md' }, { name: 'not-a-skill', installed: true }, { name: ' ' }, null, 'x'] as unknown as Parameters<typeof mergeSkillCatalog>[0]);
  assert.deepEqual(catalog.map((item) => item.name), SKILLS.map((item) => item.name), 'source order and full list are kept');
  assert.equal(catalog.filter((item) => item.installed).length, 1);
  assert.deepEqual([catalog[3]?.installed, catalog[3]?.source, catalog[3]?.path], [true, 'user-global', '/home/.claude/skills/x/SKILL.md']);
  assert.deepEqual([catalog[0]?.installed, catalog[0]?.source, catalog[0]?.path], [false, null, null]);
  assert.deepEqual(catalog.filter((item) => item.recommended).map((item) => item.name), ['ask-matt']);
  assert.equal(mergeSkillCatalog(null).every((item) => !item.installed), true);
  assert.equal(mergeSkillCatalog(undefined).length, 27);

  assert.equal(SKILL_STACK_MAX, 3);
  const layer = (n: number, patch: Partial<SkillDetailLayer> = {}): SkillDetailLayer => ({
    layerId: n, skillName: `skill-${n}`, phase: 'loading', bodyLang: 'zh', en: null, zh: null, path: null, pathZh: null, errorMessage: null, copied: false, ...patch,
  });
  const base = [layer(1), layer(2)];
  assert.deepEqual(pushSkillLayer(base, layer(3)).map((l) => l.layerId), [1, 2, 3]);
  const pushed = pushSkillLayer(pushSkillLayer(base, layer(3)), layer(4));
  assert.deepEqual(pushed.map((l) => l.layerId), [2, 3, 4], 'the oldest layer falls off the bottom');
  assert.equal(base.length, 2, 'pushing does not mutate the stack below');
  assert.deepEqual(pushSkillLayer([layer(1)], layer(2), 1).map((l) => l.layerId), [2]);
  assert.deepEqual(popSkillLayer(pushed).map((l) => l.layerId), [2, 3]);
  assert.deepEqual(popSkillLayer([]), []);

  const ready = layer(2, { phase: 'ready', en: '# English', zh: '# 中文', path: '/en/SKILL.md', pathZh: '/zh/SKILL.md' });
  const updated = updateSkillLayerById(pushed, 2, (current) => ({ ...current, ...ready }));
  assert.equal(updated[0]?.phase, 'ready');
  assert.equal(pushed[0]?.phase, 'loading', 'the old stack is untouched');
  assert.deepEqual(updateSkillLayerById(pushed, 99, () => layer(99)), pushed, 'a late answer for a layer that is gone changes nothing');
  assert.equal(resolveActiveCopyPath(updated[0]!), '/zh/SKILL.md', 'Chinese reading copies the Chinese path');
  assert.equal(resolveActiveCopyPath({ ...updated[0]!, bodyLang: 'en' }), '/en/SKILL.md');
  assert.equal(resolveActiveCopyPath({ ...updated[0]!, bodyLang: 'zh', zh: null }), '/en/SKILL.md', 'no Chinese body falls back to the English path');
  assert.equal(resolveActiveCopyPath(layer(1)), null);
  assert.equal(resolveActiveCopyPath(null), null);
});
