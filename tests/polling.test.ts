import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { watchingLive } from '../src/hooks/useActivity.ts';

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACTIVE_POLL_MS,
  IDLE_AFTER_MS,
  LIVE_DRAFT_POLL_MS,
  draftIsLive,
  pollInterval,
} from '../src/lib/league/polling.js';

const draft = (startedAt: string | null, closedAt?: string | null) => ({
  draft: { picks: {}, startedAt, closedAt },
});

test('the draft is live from the start until the commissioner closes it', () => {
  assert.equal(draftIsLive(undefined), false, 'no state yet');
  assert.equal(draftIsLive(draft(null)), false, 'not started');
  assert.equal(draftIsLive(draft('2026-10-18T21:00:00Z')), true);
  assert.equal(draftIsLive(draft('2026-10-18T21:00:00Z', null)), true);
  assert.equal(draftIsLive(draft('2026-10-18T21:00:00Z', '2026-10-18T23:30:00Z')), false, 'closed');
});

test('a page in use asks every 30 seconds', () => {
  assert.equal(pollInterval({ fast: false, draftLive: false, idleForMs: 0 }), ACTIVE_POLL_MS);
  assert.equal(pollInterval({ fast: false, draftLive: true, idleForMs: 0 }), ACTIVE_POLL_MS);
  assert.equal(pollInterval({ fast: true, draftLive: false, idleForMs: 0 }), ACTIVE_POLL_MS, 'the draft page before the draft');
});

test('an idle page stops asking, so the database can sleep', () => {
  assert.equal(pollInterval({ fast: false, draftLive: false, idleForMs: IDLE_AFTER_MS - 1 }), ACTIVE_POLL_MS);
  assert.equal(pollInterval({ fast: false, draftLive: false, idleForMs: IDLE_AFTER_MS }), false);
  assert.equal(pollInterval({ fast: true, draftLive: false, idleForMs: IDLE_AFTER_MS }), false);
});

test('the draft board keeps up during the draft, even with nobody touching it', () => {
  assert.equal(pollInterval({ fast: true, draftLive: true, idleForMs: 0 }), LIVE_DRAFT_POLL_MS);
  assert.equal(pollInterval({ fast: true, draftLive: true, idleForMs: 3 * 3600_000 }), LIVE_DRAFT_POLL_MS);
});

test('idle gives the database its five quiet minutes', () => {
  // Neon suspends after five minutes with no query. Anything slower than
  // that never lets it rest.
  assert.ok(IDLE_AFTER_MS <= 5 * 60_000);
  assert.ok(ACTIVE_POLL_MS < IDLE_AFTER_MS);
});

test('only the mounted live scoreboard or draft keeps polling while idle', () => {
  const client = new QueryClient();
  const key = ['scores-week', 'current'];
  client.setQueryData(key, { days: [{ games: { BOS: { status: 'live' } } }] });
  assert.equal(watchingLive(client, '/scores'), false);
  const observer = new QueryObserver(client, { queryKey: key, staleTime: Infinity });
  const stop = observer.subscribe(() => {});
  assert.equal(watchingLive(client, '/scores'), true);
  assert.equal(watchingLive(client, '/activity'), false);
  client.setQueryData(key, { days: [{ games: { BOS: { status: 'final' } } }] });
  assert.equal(watchingLive(client, '/scores'), false);
  stop();
  const draft = ['league-state', 'anon', 'league'];
  client.setQueryData(draft, { state: { draft: { startedAt: '2026-10-18' } } });
  const leave = new QueryObserver(client, { queryKey: draft, staleTime: Infinity }).subscribe(() => {});
  assert.equal(watchingLive(client, '/draft/tv'), true);
  assert.equal(watchingLive(client, '/teams'), false);
  leave();
  client.clear();
});
