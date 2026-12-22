import { reconcileFinalScores } from '../lib/finalScoresService.js';
import { runProjectionEvaluationClock } from '../lib/projectionEvaluationService.js';
import { runMissedGamesClock } from '../lib/missedGamesService.js';
import { Router, type Request, type Response } from 'express';
import { scheduleAutoBench } from '../lib/autoBenchQueue.js';
import { runDueReminders } from '../lib/notifier.js';
import { runGamesWarnings } from '../lib/gamesWarningService.js';
import { refreshTeamNamesNow } from '../lib/teamNameService.js';
import { pacific } from "../../src/lib/league/lmWeekend.js";
import { pullTransactions } from "../lib/transactionService.js";
import { retryPastAdds, runLmClock, runLmClaimClock } from '../lib/lmWeekendService.js';
import { appOrigin } from './auth.js';

const router = Router();

/** Loopback only. A request that came through a proxy is not local. */
function fromLocalhost(req: Request): boolean {
  const address = req.socket.remoteAddress ?? '';
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

/**
 * Who may run the clock.
 *
 * With CRON_SECRET set, the bearer token has to match it and nothing else gets
 * in. With no secret set, only a request from this machine is allowed, so a
 * deployment that forgot the secret can never be poked into mailing the whole
 * league.
 */
function allowed(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (secret) return req.header('authorization') === `Bearer ${secret}`;
  return fromLocalhost(req);
}

router.get('/final-scores', async (req: Request, res: Response) => {
  if (!allowed(req)) { res.status(401).json({ error: 'Not for you' }); return; }
  try { res.json(await reconcileFinalScores()); }
  catch (error) { console.error('[final-scores]', error); res.status(502).json({ error: error instanceof Error ? error.message : 'Final score reconciliation failed' }); }
});

// Daily score snapshots have their own Pacific 7 and 8 AM guards.
router.get('/scoring', async (req: Request, res: Response) => {
  if (!allowed(req)) { res.status(401).json({ error: 'Not for you' }); return; }
  const now = new Date();
  const [evaluation, retries, missedGames] = await Promise.all([
    runProjectionEvaluationClock(now).catch(() => ({ error: 'Forecast evaluation failed' })),
    pacific(now).hour === 8 ? retryPastAdds(now) : null,
    runMissedGamesClock(now).catch(() => ({ error: 'Missed-games refresh failed' })),
  ]);
  res.json({ evaluation, missedGames, retries });
});

/** GET /api/notify/tick: send whatever the clock says is due. */
router.get('/tick', async (req: Request, res: Response) => {
  if (!allowed(req)) {
    res.status(401).json({ error: 'Not for you' });
    return;
  }
  try {
    // A failed ESPN read must not prevent the other league reminders.
    const games = await runGamesWarnings(new Date(), appOrigin(req)).catch((err: unknown) => {
      console.error('[notify] lineup warnings failed:', err instanceof Error ? err.message : err);
      return { due: 0, sent: 0, error: 'Lineup warnings failed' };
    });
    const now = new Date();
    const pt = pacific(now);
    if (pt.weekday === 0 && pt.hour === 7) await pullTransactions();
    const run = await runDueReminders(now, appOrigin(req));
    // Counts only. Who was mailed is not something a log needs to carry.
    console.log(`[notify] tick: ${run.sent} of ${run.due} due reminders sent`);
    res.json({ ...run, games });
  } catch (err) {
    console.error('[notify] tick failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'The reminder run failed' });
  }
});

/**
 * GET /api/notify/team-names: pick up new ESPN team names.
 *
 * Best effort. If ESPN is down the last known names stay, and next week's run
 * tries again.
 */
router.get('/team-names', async (req: Request, res: Response) => {
  if (!allowed(req)) {
    res.status(401).json({ error: 'Not for you' });
    return;
  }
  try {
    const refreshed = await refreshTeamNamesNow();
    res.json({ changed: refreshed.changed });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.error('[teams] weekly refresh failed:', reason);
    res.json({ changed: 0, error: reason });
  }
});

/**
 * GET /api/notify/lm-clock, twice daily: keep ESPN's waiver hour
 * where the league wants it and run any LM adds that are due.
 */
router.get('/lm-clock', async (req: Request, res: Response) => {
  if (!allowed(req)) {
    res.status(401).json({ error: 'Not for you' });
    return;
  }
  try {
    const run = await runLmClock(new Date());
    // One line every run, so the log shows the clock is alive even when
    // nothing needed changing. Nobody can read a silence.
    const waiver = run.waiver
      ? `target ${run.waiver.target.hourPT} PT (${run.waiver.target.hourET} ET), ESPN has ${run.waiver.current ?? '?'}, ${run.waiver.changed ? 'changed' : run.waiver.note}`
      : 'hour not checked';
    console.log(`[lm-clock] ${run.date}: ${run.skipped ?? waiver}; adds ${run.adds.length}`);
    if (run.waiver?.changed || run.adds.length > 0) console.log('[lm-clock]', JSON.stringify(run));
    res.json(run);
  } catch (err) {
    console.error('[lm-clock] failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'The LM clock failed' });
  }
});

/** One daily planner creates a delayed delivery for that day's varying waiver time. */
router.get('/auto-bench-schedule', async (req: Request, res: Response) => {
  if (!allowed(req)) { res.status(401).json({ error: 'Not for you' }); return; }
  try { res.json(await scheduleAutoBench(new Date())); }
  catch { res.status(500).json({ error: 'Could not schedule the daily auto-bench job.' }); }
});

router.get('/lm-claims', async (req: Request, res: Response) => {
  if (!allowed(req)) { res.status(401).json({ error: 'Not for you' }); return; }
  try { res.json({ adds: await runLmClaimClock(new Date()) }); }
  catch (error) { console.error('[lm-claims]', error instanceof Error ? error.message : error); res.status(500).json({ error: 'LM claim processing failed' }); }
});

export default router;
