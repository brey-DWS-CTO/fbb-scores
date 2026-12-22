import { shortName } from '../../lib/league/format.js';
import { useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import PlayerCombobox from './PlayerCombobox.js';
import { useIdentity, useLeagueData, useLeagueState } from '../../hooks/useLeague.js';
import {
  apiErrorMessage,
  denyLmAdd,
  fetchLmWeekend,
  lmAddChecksOf,
  requestLmAdd,
  retryLmAdd,
} from '../../lib/league/api.js';
import { hourLabel, lmAddButtonReason, lmAddText, ownOpenLmRequests, type LmAddCheck, type LmAddRequest } from '../../lib/league/lmWeekend.js';
import type { DatasetPlayer } from '../../lib/keeper/types.js';

/** "12:00 PM" in Pacific, the league's clock. */
const tipLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });

/** "Sat, Oct 24" for a Pacific date. */
const dayLabel = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });

/** "9:12 AM" in the viewer's clock. */
const whenLabel = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

const STATUS_LABEL: Record<LmAddRequest['status'], string> = {
  queued: 'QUEUED',
  processing: 'PROCESSING',
  cancelled: 'CANCELLED',
  requested: 'REQUESTED',
  'waiting-for-drop': 'WAITING',
  added: 'ADDED',
  failsafe: 'FAILSAFE',
  denied: 'DENIED',
};

/** How often the panel asks again while open. */
const REFRESH_MS = 60_000;

/** The weekend LM rules on the ACTIVITY page: waiver hour, early days, LM add requests. */
export default function LmAddPanel({ compact = false, always = false, historyOnly = false }: { compact?: boolean; always?: boolean; historyOnly?: boolean }) {
  const { seasonMode } = useLeagueState();
  const { identity } = useIdentity();
  return always || seasonMode === 'in-season' ? <LmAddContent key={`${identity?.owner ?? 'anonymous'}:${identity?.isCommissioner === true}`} compact={compact} historyOnly={historyOnly} /> : null;
}

function LmAddContent({ compact, historyOnly }: { compact: boolean; historyOnly: boolean }) {
  const { dataset } = useLeagueData();
  const { identity } = useIdentity();
  const query = useQuery({ queryKey: ['lm-claims', identity?.owner ?? null, identity?.isCommissioner === true], queryFn: () => fetchLmWeekend(identity), staleTime: 20_000, refetchInterval: historyOnly ? false : REFRESH_MS });
  const data = query.data ?? null;
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<LmAddCheck[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = query.refetch;
  const load = useCallback(() => { void refresh(); }, [refresh]);

  const ask = async (player: DatasetPlayer) => {
    if (!identity || !player.espnId) return;
    if (!window.confirm(`Ask for ${shortName(player.name)} to be LM added to your team? Drop someone in ESPN first if your roster is full.`)) return;
    setBusy(true);
    setFailed([]);
    setNotice(null);
    try {
      const result = await requestLmAdd(identity, player.espnId);
      setNotice(lmAddText(result.request));
      setAsking(false);
      load();
    } catch (e) {
      const checks = lmAddChecksOf(e).filter((check) => !check.ok);
      setFailed(checks);
      if (checks.length === 0) setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const act = async (run: () => Promise<LmAddRequest>) => {
    setBusy(true);
    try {
      const request = await run();
      setNotice(lmAddText(request));
      load();
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const isCommish = identity?.isCommissioner === true;
  const today = data?.today;
  const candidates = dataset.players.filter((player) => player.espnId !== null);
  const canAsk = identity !== null && today?.window.open === true;
  const reason = lmAddButtonReason(today?.window ?? null, today?.date ?? null, identity !== null);
  const requests = historyOnly ? (data?.requests ?? []).filter(row => !['queued', 'processing'].includes(row.status)) : compact ? ownOpenLmRequests(data?.requests ?? [], identity?.owner ?? null) : data?.requests ?? [];

  return (
    <section className="panel lm-panel">
      <div className="lm-panel-head">
        <div className="hub-heading lm-title">{historyOnly ? 'RECENT LM ADDS' : compact ? 'LM ADDS' : 'WAIVERS AND LM ADDS'}</div>
        {compact && <Link to="/lm-adds" className="mock-mini-btn">SEE ALL</Link>}
      </div>
      {error && <p className="rules-draft-error">{error}</p>}
      {query.isError && <p role="alert" className="rules-draft-error">Could not refresh LM results. <button type="button" onClick={load}>Retry</button></p>}
      {data?.espnWriteTrouble && <p className="rules-draft-error">ESPN sign-in expired: {data.espnWriteTrouble}</p>}
      {data?.dryRun && <p className="rules-draft-note">Dry run is on. The app logs what it would send to ESPN and sends nothing.</p>}

      {today && (
        <p className="lm-today">
          Waivers run at <strong>{hourLabel(today.waiver.hourPT)}</strong> today
          {today.waiver.early && today.waiver.firstTip ? ` (first tip ${tipLabel(today.waiver.firstTip)})` : ''}.
          {today.games === 0 ? ' No NBA games today.' : ''}
        </p>
      )}

      {!historyOnly && !compact && data && data.earlyDays.length > 0 && (
        <ul className="lm-early">
          {data.earlyDays.map((day) => (
            <li key={day.date}>
              <span>{dayLabel(day.date)}</span>
              <span>waivers at {hourLabel(day.hourPT)}, first tip {tipLabel(day.firstTip)}</span>
            </li>
          ))}
        </ul>
      )}

      {!historyOnly && <><button type="button" className="lm-ask" onClick={() => setAsking(true)} disabled={!canAsk || busy} aria-describedby={compact ? 'lm-hq-reason' : 'lm-activity-reason'}>
        REQUEST LM ADD
      </button>
      <p id={compact ? 'lm-hq-reason' : 'lm-activity-reason'} className="rules-draft-note">{reason}</p></>}
      {asking && canAsk && (
        <div className="lm-form">
          <PlayerCombobox players={candidates} placeholder="Who do you want added?" onSelect={(player) => { void ask(player); }} autoFocus />
          <button type="button" className="activity-chip" onClick={() => setAsking(false)} disabled={busy}>CANCEL</button>
        </div>
      )}

      {failed.length > 0 && (
        <ul className="lm-checks">
          {failed.map((check) => (
            <li key={check.rule}>
              <strong>{check.text}.</strong> {check.detail}
            </li>
          ))}
        </ul>
      )}
      {notice && <p className="rules-draft-note">{notice}</p>}

      {requests.length > 0 && (
        <ol className="league-activity lm-requests">
          {requests.map((request) => (
            <li key={request.id}>
              <div className="league-activity-head">
                <span className={`activity-kind lm-status is-${request.status}`}>{STATUS_LABEL[request.status]}</span>
                <strong>{lmAddText(request)}</strong>
                <span>{dayLabel(request.forDate)}, {whenLabel(request.requestedAt)}</span>
              </div>
              {request.note && <div className="league-activity-line">{request.note}</div>}
              {!compact && isCommish && identity && !['added', 'denied', 'queued', 'processing', 'cancelled'].includes(request.status) && (
                <div className="lm-actions">
                  <button type="button" className="activity-chip" disabled={busy} onClick={() => { void act(() => retryLmAdd(identity, request.id)); }}>SEND TO ESPN AGAIN</button>
                  <button
                    type="button"
                    className="activity-chip"
                    disabled={busy}
                    onClick={() => {
                      const note = window.prompt('Why? One line for the feed.', '');
                      if (note === null) return;
                      void act(() => denyLmAdd(identity, request.id, note));
                    }}
                  >
                    DENY
                  </button>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      {historyOnly && data && requests.length === 0 && <p className="rules-draft-note">No recent results. Your queued claims appear above.</p>}

      <p className="lm-rule">
        Saturdays and Sundays only, before the first tip. Drop first in ESPN if your roster is full; the app never drops. Post the add in the group chat too, the rule still asks for it.
      </p>
    </section>
  );
}
