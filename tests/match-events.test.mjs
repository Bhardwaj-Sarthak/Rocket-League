import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MatchEventStore, clusterTimeline, playbackWindow } from '../web/match-events.mjs';

const events = [
  { id: 'd', timestamp: 5, severity: 'major', category: 'scoring', team: 1, primaryPlayer: { index: 1 }, relatedPlayers: [] },
  { id: 'a', timestamp: 1, severity: 'telemetry', category: 'boost', team: 0, primaryPlayer: { index: 0 }, relatedPlayers: [] },
  { id: 'b', timestamp: 2, severity: 'minor', category: 'contact', team: 0, primaryPlayer: { index: 0 }, relatedPlayers: [{ index: 1 }] },
  { id: 'c', timestamp: 2, severity: 'major', category: 'scoring', team: 0, primaryPlayer: { index: 0 }, relatedPlayers: [] },
];

test('the event index includes equal timestamps and returns consistent prefixes across seeks', () => {
  const store = new MatchEventStore(events);
  const visible = (time) => store.events.slice(0, store.bound(time)).map(({ id }) => id);
  assert.deepEqual(visible(2), ['a', 'b', 'c']);
  assert.deepEqual(visible(0), []);
  assert.deepEqual(visible(5), ['a', 'b', 'c', 'd']);
  assert.deepEqual(visible(1), ['a']);
  assert.deepEqual(visible(2), ['a', 'b', 'c']);
  assert.equal(store.adjacent(2, null, 1).id, 'd');
  assert.equal(store.adjacent(2, null, -1).id, 'a');
  assert.equal(store.adjacent(2, store.events[1], 1).id, 'c');
});

test('severity, category, team and involvement filters compose independently', () => {
  const store = new MatchEventStore(events);
  const filters = { severities: new Set(['major', 'minor']), team: 0, player: 1 };
  assert.deepEqual(store.filter(filters).events.map(({ id }) => id), ['b']);
  assert.deepEqual(store.filter({ ...filters, category: 'scoring' }).events, []);
  assert.deepEqual(store.filter({ ...filters, team: 1, category: 'scoring' }).events.map(({ id }) => id), ['d']);
});

test('timeline clusters prefer major events and replay windows clamp to match boundaries', () => {
  const { events: ordered } = new MatchEventStore(events);
  assert.deepEqual(clusterTimeline(ordered, 5, 2).map(({ event, count }) => [event.id, count]), [['c', 3], ['d', 1]]);
  assert.deepEqual(playbackWindow(1, 20, 3, 3), [0, 4]);
  assert.deepEqual(playbackWindow(19, 20, 3, 3), [16, 20]);
});
