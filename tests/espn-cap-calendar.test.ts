import assert from 'node:assert/strict';
import test from 'node:test';
import axios from 'axios';
import { EspnClient } from '../src/lib/espn/client.js';
import { normalizeLeagueResponse } from '../src/lib/espn/adapter.js';
import { planWeek } from '../src/lib/league/scores.js';
import type { EspnLeagueResponse } from '../src/types/index.js';

// Minimal public-calendar capture shape: ESPN Week 8 has no scoring games on
// periods 51 (Dec 9) and 53 (Dec 11). League mSettings alone still says 30 / 7.
const scoringDays = [49, 50, 52, 54, 55];
const proTeams = [{ id: 11, proGamesByScoringPeriod: Object.fromEntries(scoringDays.map(id => [String(id), [{
  id, scoringPeriodId: id, date: Date.parse(`2026-12-${String(id - 42).padStart(2, '0')}T19:30:00-05:00`), validForLocking: true,
}]])) }];
const league = {
  id: 100537, seasonId: 2027, scoringPeriodId: 49, status: { currentMatchupPeriod: 8 },
  settings: {
    name: 'Fixture', rosterSettings: { lineupSlotStatLimits: { '15': { statId: 42, limitValue: 30 / 7 } } },
    scheduleSettings: { matchupPeriodCount: 18, playoffTeamCount: 4, playoffMatchupPeriodLength: 2,
      matchupPeriods: Object.fromEntries(Array.from({ length: 18 }, (_, i) => [String(i + 1), [i + 1]])) },
    scoringSettings: { scoringItems: [] },
  }, teams: [{ id: 7, name: 'Home', owners: [] }, { id: 6, name: 'Away', owners: [] }],
  schedule: [{ id: 1, matchupPeriodId: 8, home: { teamId: 7, totalPoints: 0 }, away: { teamId: 6, totalPoints: 0 }, winner: 'UNDECIDED' }],
} as unknown as EspnLeagueResponse;
const anchor = { scoringPeriodId: 49, date: '2026-12-07', source: 'scoring-period' as const };

test('ESPN season calendar is fetched separately without cookies, shared, and used by every cap consumer', async () => {
  const old = axios.defaults.adapter;
  const reads: string[] = [];
  axios.defaults.adapter = async config => {
    const url = new URL(config.url || '', config.baseURL);
    reads.push(url.pathname);
    const seasonRequest = !url.pathname.includes('/leagues/');
    if (seasonRequest) {
      assert.equal(config.headers?.Cookie, undefined);
      assert.equal(config.params.view, 'proTeamSchedules_wl');
    }
    return { data: seasonRequest ? { settings: { proTeams } } : structuredClone(league), status: 200, statusText: 'OK', headers: {}, config };
  };
  try {
    const client = new EspnClient({ leagueId: '100537', seasonId: 2027, cookieOverride: 'fixture-only' });
    const settings = await client.fetchWeekSettings();
    const plan = planWeek(settings, 8, anchor);
    assert.equal(plan.gamesCap, 21);
    assert.equal(plan.days.length, 7, 'off days remain available for lineup and score history');
    assert.equal(plan.days[0].date, '2026-12-07');
    assert.equal(plan.days[6].date, '2026-12-13');
    const scoreboard = await client.fetchScoreboard(49);
    assert.equal(normalizeLeagueResponse(scoreboard).matchups[0].home.maxGames, 21);
    const detail = await client.fetchMatchupDetail(49);
    assert.deepEqual(detail.settings.proTeams, proTeams);
    assert.equal(reads.filter(url => !url.includes('/leagues/')).length, 1);
  } finally { axios.defaults.adapter = old; }
});

test('normal weeks, two-week rounds and non-scoring events use the same scoring-day rule', () => {
  for (const count of [7, 14]) {
    const settings = structuredClone(league);
    settings.settings.scheduleSettings.matchupPeriods = { '8': Array.from({ length: count }, (_, i) => 49 + i) };
    settings.settings.proTeams = [{ proGamesByScoringPeriod: Object.fromEntries(Array.from({ length: count }, (_, i) => [49 + i, [{ date: Date.parse('2026-12-07T20:00:00Z') + i * 86400000 }]])) }];
    assert.equal(planWeek(settings, 8, anchor).gamesCap, count === 7 ? 30 : 60);
  }
  const settings = structuredClone(league);
  settings.settings.proTeams = [...proTeams, { proGamesByScoringPeriod: { '51': [{ date: Date.parse('2026-12-09T20:00:00Z'), validForLocking: false }] } }];
  assert.equal(planWeek(settings, 8, anchor).gamesCap, 21);
});


test('a failed season calendar read is not cached as a guessed 30-game week', async () => {
  const old = axios.defaults.adapter; let calendars = 0;
  axios.defaults.adapter = async config => {
    const url = new URL(config.url || '', config.baseURL);
    const seasonRequest = !url.pathname.includes('/leagues/');
    if (seasonRequest) calendars++;
    return { data: seasonRequest ? (calendars === 1 ? { settings: {} } : { settings: { proTeams } }) : structuredClone(league),
      status: 200, statusText: 'OK', headers: {}, config };
  };
  try {
    const client = new EspnClient({ leagueId: '100537', seasonId: 2028, cookieOverride: 'fixture-only' });
    await assert.rejects(client.fetchWeekSettings(), /scoring calendar is unavailable/);
    assert.equal(planWeek(await client.fetchWeekSettings(), 8, anchor).gamesCap, 21);
    assert.equal(calendars, 2);
  } finally { axios.defaults.adapter = old; }
});
