import { useMemo, useState } from 'react';
import { Data } from './types';
import { Now, nowInfo, fmtDay, weekStartOf } from './time';
import { Popup } from './Popup';
import { weekLabel } from './WeekView';
import { safeHex } from './appleCalendars';
import {
  affected, applyAction, editableWeek, pausableDays, pauseLabel, pausesIn, preview, ReplanAction, resetGoals,
} from './reset';
import { weekPause } from './scheduler';

type Step = { kind: 'menu' } | { kind: 'goals' } | { kind: 'days' } | { kind: 'confirm'; action: ReplanAction };

interface Props {
  data: Data;
  /** angezeigte Woche (Montag) */
  ws: string;
  now: Now;
  update: (fn: (d: Data) => Data) => void;
  /** plant einen Stand wie `update` (für „Danach sind n Blöcke geplant“ in der Vorschau) */
  plan: (d: Data) => Data;
  /** Rechteck des Knopfs bzw. der angetippten „Pause“ (Popup daneben auf breiten Bildschirmen) */
  anchor?: DOMRect | null;
  /** Direkt mit der Bestätigung einer Aktion öffnen (z. B. „Pause aufheben“ vom Tageskopf) */
  initial?: ReplanAction;
  onMessage: (text: string) => void;
  onClose: () => void;
}

const blocksText = (n: number) => (n === 1 ? '1 Block' : `${n} Blöcke`);

/**
 * Menü „Neu planen…“ der Wochenansicht (siehe reset.ts): Woche bzw. ein Ziel neu planen, Tag/Woche leeren
 * (pausieren), Pausen aufheben. Jede Aktion zeigt erst eine Bestätigung mit Vorschau; ausgeführt wird sie als
 * normale Nutzeränderung (↶ macht sie rückgängig).
 */
export function ReplanMenu({ data, ws, now, update, plan, anchor, initial, onMessage, onClose }: Props) {
  const [step, setStep] = useState<Step>(initial ? { kind: 'confirm', action: initial } : { kind: 'menu' });
  const editable = editableWeek(ws, now);
  const current = ws === weekStartOf(now.date);
  const todayIn = current && !weekPause(data, ws) && pausableDays(data, ws, now).includes(now.date);
  const days = pausableDays(data, ws, now);
  const pauses = pausesIn(data, ws);
  const count = (date: string) => affected(data, { kind: 'day', date }, now).length;
  const back = <button type="button" className="linkish replan-back" onClick={() => setStep({ kind: 'menu' })}>‹ Zurück</button>;
  const ask = (action: ReplanAction) => setStep({ kind: 'confirm', action });

  const confirmStep = step.kind === 'confirm' ? step : null;
  const pv = useMemo(() => (confirmStep ? preview(data, confirmStep.action, ws, now, plan) : null), [confirmStep, data, ws, now, plan]);

  const run = (action: ReplanAction, done: string) => {
    // Zeitpunkt der Ausführung (nicht der Vorschau): was inzwischen begonnen hat, bleibt
    update(d => applyAction(d, action, ws, nowInfo()));
    onMessage(done);
    onClose();
  };

  let body;
  if (confirmStep && pv) {
    body = (
      <>
        <h3>{pv.title}</h3>
        <p className="replan-preview" role="status">{pv.text}</p>
        <p className="pop-hint">{pv.note}</p>
        <div className="pop-actions">
          <button className={'primary' + (confirmStep.action.type === 'release' ? '' : ' danger')} autoFocus
            onClick={() => run(confirmStep.action, pv.done)}>{pv.confirm}</button>
          <button onClick={() => (initial ? onClose() : setStep({ kind: 'menu' }))}>Abbrechen</button>
        </div>
        {confirmStep.action.type !== 'release' && <p className="pop-hint">Rückgängig jederzeit mit ↶ (oben links).</p>}
      </>
    );
  } else if (step.kind === 'goals') {
    const goals = resetGoals(data);
    body = (
      <>
        {back}
        <h3>Ein Ziel neu planen</h3>
        {goals.length === 0 && <p className="muted">Keine Ziele mit eigenen Blöcken.</p>}
        <ul className="replan-list" role="list">
          {goals.map(g => {
            const n = affected(data, { kind: 'goal', ws, goalId: g.id }, now).length;
            return (
              <li key={g.id}>
                <button type="button" onClick={() => ask({ type: 'goal', goalId: g.id })}>
                  <span className="replan-dot" style={{ background: safeHex(g.color) ?? 'var(--accent)' }} aria-hidden />
                  <span className="replan-label">{g.title}</span>
                  <span className="replan-sub">{n ? blocksText(n) : 'keine offenen'}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </>
    );
  } else if (step.kind === 'days') {
    body = (
      <>
        {back}
        <h3>Tag leeren</h3>
        <p className="pop-hint">Der Tag bleibt frei, bis du die Pause aufhebst; die Zeit der Ziele wandert auf andere Tage.</p>
        <ul className="replan-list" role="list">
          {days.map(d => (
            <li key={d}>
              <button type="button" onClick={() => ask({ type: 'pauseDay', date: d })}>
                <span className="replan-label">{d === now.date ? `Heute (${fmtDay(d)})` : fmtDay(d)}</span>
                <span className="replan-sub">{count(d) ? blocksText(count(d)) : 'keine offenen'}</span>
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  } else {
    const weekPaused = !!weekPause(data, ws);
    body = (
      <>
        <h3>Neu planen</h3>
        <p className="muted small replan-week">{weekLabel(ws)}</p>
        {!editable && <p className="pop-hint">Vergangene Wochen bleiben, wie sie sind.</p>}
        {editable && (
          <ul className="replan-list" role="list">
            {!weekPaused && <>
              <li><button type="button" onClick={() => ask({ type: 'week' })}>
                <span className="replan-label">Woche neu planen</span>
                <span className="replan-sub">{current ? 'Alle offenen Blöcke ab jetzt neu verteilen' : 'Alle Blöcke der Woche neu verteilen'}</span>
              </button></li>
              <li><button type="button" onClick={() => setStep({ kind: 'goals' })}>
                <span className="replan-label">Ein Ziel neu planen…</span>
                <span className="replan-sub">Nur die Blöcke eines Ziels (auch Fokuszeit)</span>
              </button></li>
            </>}
            {!weekPaused && <li className="replan-head" aria-hidden>Nur leeren</li>}
            {todayIn && <li><button type="button" onClick={() => ask({ type: 'pauseDay', date: now.date })}>
              <span className="replan-label">Heute leeren</span>
              <span className="replan-sub">Heute bleibt frei, der Planer pausiert</span>
            </button></li>}
            {!weekPaused && days.some(d => d !== now.date) && <li><button type="button" onClick={() => setStep({ kind: 'days' })}>
              <span className="replan-label">{todayIn ? 'Anderen Tag leeren…' : 'Tag leeren…'}</span>
              <span className="replan-sub">Einen Tag dieser Woche frei halten</span>
            </button></li>}
            {!weekPaused && <li><button type="button" onClick={() => ask({ type: 'pauseWeek' })}>
              <span className="replan-label">Woche pausieren</span>
              <span className="replan-sub">Nichts planen, keine Warnungen zu Zielen</span>
            </button></li>}
            {pauses.length > 0 && <li className="replan-head" aria-hidden>Pausen</li>}
            {pauses.map(p => (
              <li key={p.id}><button type="button" onClick={() => ask({ type: 'release', id: p.id })}>
                <span className="replan-label">Pause aufheben</span>
                <span className="replan-sub">{pauseLabel(p)}</span>
              </button></li>
            ))}
          </ul>
        )}
      </>
    );
  }

  return (
    <Popup onClose={onClose} anchor={anchor} label="Neu planen" className="replan-pop">
      <div className="pop-body replan">{body}</div>
    </Popup>
  );
}
