import { FormEvent, useEffect, useState } from 'react';
import { fmtDay, fmtDuration, hmToMin, minToHm, uid, weekStartOf } from './time';
import { AppleCalendarInfo, Block, Data } from './types';
import { AppleCalendarField } from './appleCalendars';
import type { CreateAt } from './WeekView';

type Kind = 'event' | 'task' | 'goal';
const KINDS: [Kind, string][] = [['event', 'Fester Termin'], ['task', 'Aufgabe hier erledigen'], ['goal', 'Einheit eines Ziels']];
const DURATIONS = [15, 30, 45, 60, 90, 120, 150, 180, 240];

interface Props {
  at: CreateAt;
  data: Data;
  update: (fn: (d: Data) => Data) => void;
  /** Beschreibbare Apple-Kalender (undefined: Feld ausblenden) */
  appleCals?: AppleCalendarInfo[];
  onClose: () => void;
}

/** Kleiner Dialog nach Klick in eine freie Stelle des Kalenders. */
export function CreateDialog({ at, data, update, appleCals, onClose }: Props) {
  const [kind, setKind] = useState<Kind>('event');
  const [title, setTitle] = useState('');
  const [goalId, setGoalId] = useState(data.goals[0]?.id ?? '');
  const [start, setStart] = useState(at.start);
  const [dur, setDur] = useState(60);
  const [appleCalendar, setAppleCalendar] = useState<string | undefined>();
  const end = Math.min(24 * 60, start + dur);
  const ok = kind === 'goal' ? data.goals.some(g => g.id === goalId) : title.trim() !== '';

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  const lockedBlock = (source: Block['source']): Block => ({
    id: uid(), weekStart: weekStartOf(at.date), date: at.date, start, end, source, status: 'planned', locked: true,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ok || end <= start) return;
    const t = title.trim();
    if (kind === 'event') {
      update(d => ({ ...d, events: [...d.events, { id: uid(), title: t, start, end, date: at.date, appleCalendar }] }));
    } else if (kind === 'task') {
      const id = uid();
      update(d => ({
        ...d,
        tasks: [...d.tasks, { id, title: t, minutes: end - start, priority: 2, done: false, appleCalendar }],
        blocks: [...d.blocks, lockedBlock({ type: 'task', id })],
      }));
    } else {
      update(d => ({ ...d, blocks: [...d.blocks, lockedBlock({ type: 'goal', id: goalId })] }));
    }
    onClose();
  };

  // Die gewählte Dauer immer anbieten (z. B. Einheitenlänge eines Ziels)
  const durations = [...new Set([...DURATIONS, dur])].sort((a, b) => a - b);

  return (
    <div className="overlay" onClick={onClose}>
      <form className="dialog create form" onClick={e => e.stopPropagation()} onSubmit={submit} aria-label="Neuer Eintrag">
        <h3>Neu am {fmtDay(at.date)}</h3>
        <div className="seg wide" role="radiogroup" aria-label="Art">
          {KINDS.map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''}
              disabled={k === 'goal' && !data.goals.length} onClick={() => setKind(k)}>{l}</button>
          ))}
        </div>
        {kind === 'goal' ? (
          <label className="field">
            <span>Ziel</span>
            <select value={goalId} autoFocus onChange={e => {
              setGoalId(e.target.value);
              const g = data.goals.find(x => x.id === e.target.value);
              if (g) setDur(g.sessionMinutes);
            }}>
              {data.goals.map(g => <option key={g.id} value={g.id}>{g.title}</option>)}
            </select>
          </label>
        ) : (
          <label className="field">
            <span>Titel</span>
            <input autoFocus value={title} onChange={e => setTitle(e.target.value)}
              placeholder={kind === 'event' ? 'z. B. Zahnarzt' : 'z. B. Steuererklärung'} />
          </label>
        )}
        <div className="grid2">
          <label className="field">
            <span>Beginn</span>
            <input type="time" step={900} value={minToHm(start)}
              onChange={e => { if (e.target.value) setStart(hmToMin(e.target.value)); }} />
          </label>
          <label className="field">
            <span>Dauer</span>
            <select value={dur} onChange={e => setDur(Number(e.target.value))}>
              {durations.map(m => <option key={m} value={m}>{fmtDuration(m)}</option>)}
            </select>
          </label>
        </div>
        {kind !== 'goal' && <AppleCalendarField calendars={appleCals} value={appleCalendar} onChange={setAppleCalendar} />}
        <p className="muted small">
          {minToHm(start)}–{minToHm(end)}
          {kind === 'event' && ' · einmaliger Termin'}
          {kind === 'task' && ' · neue Aufgabe, an dieser Stelle fixiert'}
          {kind === 'goal' && ' · fixierte Einheit, zählt zum Wochenziel'}
        </p>
        <div className="row">
          <button type="submit" className="primary" disabled={!ok || end <= start}>Anlegen</button>
          <button type="button" onClick={onClose}>Abbrechen</button>
        </div>
      </form>
    </div>
  );
}
