import { FormEvent, useState } from 'react';
import { fmtDay, minToHm, uid, weekStartOf } from './time';
import { AppleCalendarInfo, Block, Data } from './types';
import { AppleCalendarField } from './appleCalendars';
import type { CreateAt } from './WeekView';
import { DEFAULT_MIN } from './gridCreate';
import { Popup } from './Popup';
import { TimeRangeWheel } from './TimeWheel';
import { Span, withStart } from './wheel';
import { DayRange, isMultiDay, validRange, withRange } from './multiday';
import { RangeEditor } from './PopupParts';

type Kind = 'event' | 'task' | 'goal';
const KINDS: [Kind, string][] = [['event', 'Fester Termin'], ['task', 'Aufgabe hier erledigen'], ['goal', 'Einheit eines Ziels']];

interface Props {
  at: CreateAt;
  data: Data;
  update: (fn: (d: Data) => Data) => void;
  /** Beschreibbare Apple-Kalender (undefined: Feld ausblenden) */
  appleCals?: AppleCalendarInfo[];
  onClose: () => void;
}

/** Kleiner Dialog nach Klick in eine freie Stelle des Kalenders (oder nach dem Aufziehen eines Bereichs). */
export function CreateDialog({ at, data, update, appleCals, onClose }: Props) {
  const [kind, setKind] = useState<Kind>('event');
  const [title, setTitle] = useState('');
  const [goalId, setGoalId] = useState(data.goals[0]?.id ?? '');
  // Aufgezogener Bereich gibt die Dauer vor, sonst 1 Stunde; Beginn/Ende per Drehrad.
  // Feste Termine dürfen mehrtägig sein (in der Woche über Tage aufgezogen oder „Endet am“); Blöcke nicht.
  const [range, setRange] = useState<DayRange>(() => at.endDate && at.endDate > at.date && at.end !== undefined
    ? { date: at.date, start: at.start, end: at.end, endDate: at.endDate }
    : { date: at.date, start: at.start, end: Math.min(24 * 60, at.end && at.end > at.start ? at.end : at.start + DEFAULT_MIN) });
  const multi = kind === 'event' && isMultiDay(range);
  // Blöcke: nur der erste Tag (bis 24:00)
  const span: Span = { start: range.start, end: isMultiDay(range) ? 24 * 60 : range.end };
  const setSpan = (sp: Span | ((r: Span) => Span)) => setRange(r => ({ date: r.date, ...(typeof sp === 'function' ? sp(span) : sp) }));
  const { start, end } = span;
  const [appleCalendar, setAppleCalendar] = useState<string | undefined>();
  const ok = (kind === 'goal' ? data.goals.some(g => g.id === goalId) : title.trim() !== '') && (multi ? validRange(range) : end > start);

  const lockedBlock = (source: Block['source']): Block => ({
    id: uid(), weekStart: weekStartOf(range.date), date: range.date, start, end, source, status: 'planned', locked: true,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ok) return;
    const t = title.trim();
    if (kind === 'event') {
      const ev = withRange({ id: uid(), title: t, start, end, date: range.date, appleCalendar }, multi ? range : { date: range.date, start, end });
      update(d => ({ ...d, events: [...d.events, ev] }));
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

  return (
    <Popup onClose={onClose} label="Neuer Eintrag" className="create" center>
      <form className="create form pop-body" onSubmit={submit}>
        <div className="pop-head" style={{ ['--c' as string]: 'var(--accent)' }}><i className="pop-bar" aria-hidden /><h3><span className="pop-title">Neu am {fmtDay(range.date)}</span></h3></div>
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
              if (g) setSpan(r => withStart({ start: r.start, end: r.start + g.sessionMinutes }, r.start));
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
        {kind === 'event' ? <RangeEditor value={range} onChange={setRange} /> : <TimeRangeWheel value={span} onChange={setSpan} />}
        {kind !== 'goal' && <AppleCalendarField calendars={appleCals} value={appleCalendar} onChange={setAppleCalendar} />}
        <p className="muted small">
          {multi ? `${fmtDay(range.date)} ${minToHm(range.start)} – ${fmtDay(range.endDate!)} ${minToHm(range.end)}` : `${minToHm(start)}–${minToHm(end)}`}
          {kind === 'event' && (multi ? ' · mehrtägiger Termin' : ' · einmaliger Termin')}
          {kind === 'task' && ' · neue Aufgabe, an dieser Stelle fixiert'}
          {kind === 'goal' && ' · fixierte Einheit, zählt zum Wochenziel'}
        </p>
        <div className="pop-actions">
          <button type="submit" className="primary" disabled={!ok}>Anlegen</button>
          <button type="button" onClick={onClose}>Abbrechen</button>
        </div>
      </form>
    </Popup>
  );
}
