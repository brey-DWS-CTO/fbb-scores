import { focusManager, type QueryClient } from '@tanstack/react-query';
import { draftIsLive, IDLE_AFTER_MS } from '../lib/league/polling.js';
import type { StateResponse } from '../lib/league/api.js';
import type { FantasyCast } from '../lib/league/fantasyCast.js';
import type { DailyNbaScores } from '../lib/league/dailyScorers.js';
import type { ScoresWeek } from '../lib/league/scores.js';

let lastActivityAt = Date.now();
export function idleForMs(): number {
  return Date.now() - lastActivityAt;
}

// Screens people watch without touching. Ignore cached data from unmounted pages.
export function watchingLive(client: QueryClient, path: string): boolean {
  return client.getQueryCache().findAll({ type: 'active' }).some(query => {
    const key = query.queryKey[0];
    if (key === 'fantasy-cast' && path === '/scores/cast') {
      // A waiting Cast has one timer for tipoff. Let it start on its own.
      return Boolean((query.state.data as FantasyCast | undefined)?.schedule?.nextPollAt);
    }
    if (key === 'league-state' && (path === '/draft' || path === '/draft/tv')) {
      return draftIsLive((query.state.data as StateResponse | undefined)?.state);
    }
    if (key === 'daily-scorers' && path.startsWith('/scores')) {
      return (query.state.data as DailyNbaScores | undefined)?.games.some(game => game.state === 'in');
    }
    if (key === 'scores-week' && path.startsWith('/scores')) {
      return (query.state.data as ScoresWeek | undefined)?.days.some(day =>
        Object.values(day.games ?? {}).some(game => game.status === 'live'));
    }
    return false;
  });
}

/** React Query skips interval requests while unfocused and refreshes stale data on return. */
export function installActivityTracking(client: QueryClient) {
  focusManager.setEventListener(setFocused => {
    let timer: number;
    function check() {
      window.clearTimeout(timer);
      if (document.hidden) { setFocused(false); return; }
      const remaining = IDLE_AFTER_MS - idleForMs();
      const awake = remaining > 0 || watchingLive(client, window.location.pathname);
      setFocused(awake);
      if (awake) timer = window.setTimeout(check, remaining > 0 ? remaining : 30_000);
    }
    function active() {
      if (document.hidden) return;
      const idle = idleForMs() >= IDLE_AFTER_MS;
      lastActivityAt = Date.now();
      if (idle || !focusManager.isFocused()) {
        check();
        // The league query disables its own interval after five minutes.
        if (idle) void client.invalidateQueries({ queryKey: ['league-state'] });
      }
    }
    function visibility() {
      if (document.hidden) check();
      else active();
    }
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'popstate'];
    for (const event of events) window.addEventListener(event, active, { passive: true, capture: true });
    document.addEventListener('visibilitychange', visibility);
    check();
    return () => {
      window.clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, active, true);
      document.removeEventListener('visibilitychange', visibility);
    };
  });
}
