import { FormEvent, useMemo, useState } from 'react';
import { fmtDay, minToHm, nowInfo, uid, weekStartOf } from './time';
import { AppleCalendarInfo, Block, CalendarExtras, Data, FixedEvent, Task } from './types';
import { alarmsText } from './extras';
import { endFor, eventPatch, normTitle, suggestIndex, suggestLocations, suggestTitles, Suggestion, taskPatch } from './suggest';
import { SuggestField } from './Suggest';
import { AppleCalendarField } from './appleCalendars';
import type { CreateAt } from './WeekView';
import { DEFAULT_MIN } from './gridCreate';
import { Popup } from './Popup';
import { TimeRangeWheel } from './TimeWheel';
import { Span, withStart } from './wheel';
import { DayRange, isMultiDay, validRange, withRange } from './multiday';
import { AllDayToggle, RangeEditor } from './PopupParts';
import { allDayText } from './allday';
import { PlaceSelect } from './PlacesUI';
import { Advanced } from './Advanced';

type Kind = 'event' | 'task' | 'goal' | 'window';
const KINDS: [Kind, string][] = [['event', 'Fester Termin'], ['task', 'Aufgabe hier erledigen'], ['goal', 'Einheit eines Ziels'], ['window', 'Zeitfenster an Ort']];

interface Props {
  at: CreateAt;
  data: Data;
  update: (fn: (d: Data) => Data) => void;
  /** Beschreibbare Apple-Kalender (undefined: Feld ausblenden) */
  appleCals?: AppleCalendarInfo[];
  onClose: () => void;
}

const clean = <T extends object>(x: T): Partial<T> => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) as Partial<T>;

/** Kleiner Dialog nach Klick in eine freie Stelle des Kalenders (oder nach dem Aufziehen eines Bereichs). */
export function CreateDialog({ at, data, update, appleCals, onClose }: Props) {
  const [kind, setKind] = useState<Kind>('event');
  const [title, setTitle] = useState('');
  const [goalId, setGoalId] = useState(data.goals[0]?.id ?? '');
  const places = data.places ?? [];
  const [placeId, setPlaceId] = useState(places[0]?.id ?? '');
  const place = places.find(p => p.id === placeId);
  // Aufgezogener Bereich gibt die Dauer vor, sonst 1 Stunde; Beginn/Ende per Drehrad.
  // Feste Termine dürfen mehrtägig sein (in der Woche über Tage aufgezogen oder „Endet am“); Blöcke nicht.
  const [range, setRange] = useState<DayRange>(() => at.endDate && at.endDate > at.date && at.end !== undefined
    ? { date: at.date, start: at.start, end: at.end, endDate: at.endDate }
    : { date: at.date, start: at.start, end: Math.min(24 * 60, at.end && at.end > at.start ? at.end : at.start + DEFAULT_MIN) });
  // Ganztägig nur für feste Termine (Tippen in die Ganztagszeile schlägt es vor)
  const [allDayOn, setAllDayOn] = useState(!!at.allDay);
  const allDay = kind === 'event' && allDayOn;
  // Termine und Zeitfenster dürfen mehrtägig sein
  const ranged = kind === 'event' || kind === 'window';
  const multi = ranged && isMultiDay(range);
  // Blöcke: nur der erste Tag (bis 24:00)
  const span: Span = { start: range.start, end: isMultiDay(range) ? 24 * 60 : range.end };
  const setSpan = (sp: Span | ((r: Span) => Span)) => setRange(r => ({ date: r.date, ...(typeof sp === 'function' ? sp(span) : sp) }));
  const { start, end } = span;
  const [appleCalendar, setAppleCalendar] = useState<string | undefined>();
  // Aus einem Vorschlag übernommen (wie Apple): Ort, Erinnerungen, Fahrzeit; bei Aufgaben auch Vorlieben
  const [extras, setExtras] = useState<Pick<FixedEvent, 'placeId' | 'location' | 'alarms' | 'travelBefore' | 'travelAfter'>>({});
  const [taskExtra, setTaskExtra] = useState<Partial<Pick<Task, 'priority' | 'window' | 'preferredPlaces' | 'excludedPlaces'>>>({});
  const idx = useMemo(() => suggestIndex(data, nowInfo().date), [data]);
  const pickTitle = (s: Suggestion) => {
    setTitle(s.title);
    const a = s.attrs;
    if (s.kind === 'window' && a.placeId && places.some(p => p.id === a.placeId)) {
      setKind('window');
      setPlaceId(a.placeId);
    } else if (s.kind === 'goal' && kind !== 'task') {
      const g = data.goals.find(x => normTitle(x.title) === s.key);
      if (g) { setKind('goal'); setGoalId(g.id); }
    }
    if (a.appleCalendar) setAppleCalendar(a.appleCalendar);
    if (kind === 'event' && a.allDay) setAllDayOn(true);
    else if (a.duration && !(kind === 'event' && allDayOn)) setSpan(r => ({ start: r.start, end: endFor(r.start, a.duration!) }));
    const p = kind === 'task' ? taskPatch(s) : eventPatch(s, range.start);
    setExtras(x => ({
      ...x,
      ...(p.placeId ? { placeId: p.placeId, location: undefined } : p.location ? { placeId: undefined, location: p.location } : {}),
      ...(p.alarms ? { alarms: p.alarms } : {}),
      ...('travelBefore' in p && (p.travelBefore || p.travelAfter) ? { travelBefore: p.travelBefore, travelAfter: p.travelAfter } : {}),
    }));
    if (kind === 'task') {
      const t = taskPatch(s);
      setTaskExtra({ priority: t.priority, window: t.window, preferredPlaces: t.preferredPlaces, excludedPlaces: t.excludedPlaces });
    }
  };
  const locPlace = places.find(p => p.id === extras.placeId);
  const locText = locPlace ? locPlace.name : extras.location ?? '';
  const ext = (x: CalendarExtras): CalendarExtras => {
    const out: CalendarExtras = {};
    if (locPlace) out.placeId = locPlace.id; else if (x.location?.trim()) out.location = x.location.trim();
    if (x.alarms) out.alarms = x.alarms;
    return out;
  };
  const travel = !allDay && kind === 'event' ? { travelBefore: extras.travelBefore || undefined, travelAfter: extras.travelAfter || undefined } : {};
  const carried = [
    extras.alarms && `🔔 ${alarmsText(extras.alarms)}`,
    travel.travelBefore || travel.travelAfter ? `Fahrt ${(travel.travelBefore ?? 0) + (travel.travelAfter ?? 0)} min` : '',
  ].filter(Boolean).join(' · ');
  const ok = (kind === 'goal' ? data.goals.some(g => g.id === goalId) : kind === 'window' ? !!place : title.trim() !== '') && (allDay || (multi ? validRange(range) : end > start));
  const toggleAllDay = (on: boolean) => {
    setAllDayOn(on);
    // aus der Ganztagszeile (0–24 Uhr) zurück auf Uhrzeit: 9:00–10:00
    if (!on && range.start === 0 && range.end >= 24 * 60) setRange(r => ({ ...r, start: 9 * 60, end: 10 * 60 }));
  };

  const lockedBlock = (source: Block['source']): Block => ({
    id: uid(), weekStart: weekStartOf(range.date), date: range.date, start, end, source, status: 'planned', locked: true,
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ok) return;
    const t = title.trim();
    if (kind === 'window') {
      // Spontanes Zeitfenster (einmalig): blockiert nichts, Titel = Name des Orts
      const ev = withRange({ id: uid(), kind: 'window' as const, placeId: place!.id, title: place!.name, start, end, date: range.date, appleCalendar }, multi ? range : { date: range.date, start, end });
      update(d => ({ ...d, events: [...d.events, ev] }));
    } else if (allDay) {
      // Ganztägig (auch mehrtägig): 0–24 Uhr je Tag, blockiert die Planung nicht
      const ev = withRange({ id: uid(), title: t, allDay: true, start: 0, end: 24 * 60, date: range.date, appleCalendar, ...ext(extras) },
        { date: range.date, start: 0, endDate: range.endDate, end: 24 * 60 });
      update(d => ({ ...d, events: [...d.events, ev] }));
    } else if (kind === 'event') {
      const ev = withRange({ id: uid(), title: t, start, end, date: range.date, appleCalendar, ...ext(extras), ...travel }, multi ? range : { date: range.date, start, end });
      update(d => ({ ...d, events: [...d.events, ev] }));
    } else if (kind === 'task') {
      const id = uid();
      update(d => ({
        ...d,
        tasks: [...d.tasks, { id, title: t, minutes: end - start, priority: 2, done: false, appleCalendar, ...ext(extras), ...clean(taskExtra) }],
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
          {KINDS.filter(([k]) => k !== 'window' || places.length > 0).map(([k, l]) => (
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
        ) : kind === 'window' ? (
          <PlaceSelect places={places} value={placeId} onChange={setPlaceId} />
        ) : (
          <SuggestField label="Titel" autoFocus value={title} onChange={setTitle} enterKeyHint="done"
            placeholder={kind === 'event' ? 'z. B. Zahnarzt' : 'z. B. Steuererklärung'}
            suggestions={q => suggestTitles(idx, q)} onPick={pickTitle} />
        )}
        {kind === 'event' && <AllDayToggle value={allDayOn} onChange={toggleAllDay} />}
        {ranged ? <RangeEditor value={range} onChange={setRange} allDay={allDay} /> : <TimeRangeWheel value={span} onChange={setSpan} />}
        {(kind === 'event' || kind === 'task' || (kind === 'window' && appleCals)) && (
          <Advanced form="create" summary={[kind !== 'window' && locText.trim() && `📍 ${locText.trim()}`, !!appleCalendar && 'Apple-Kalender']}>
            {(kind === 'event' || kind === 'task') && (
              <SuggestField label="Ort (optional)" className="create-loc" value={locText} placeholder={places.length ? 'Ort oder Adresse' : 'z. B. Fitnessstudio'}
                onChange={v => setExtras(x => ({ ...x, placeId: undefined, location: v }))}
                suggestions={q => suggestLocations(idx, q)} heading="Orte"
                onPick={s => setExtras(x => ({ ...x, placeId: s.attrs.placeId, location: s.attrs.placeId ? undefined : s.attrs.location ?? s.title }))} />
            )}
            <AppleCalendarField calendars={appleCals} value={appleCalendar} onChange={setAppleCalendar} />
          </Advanced>
        )}
        <p className="muted small">
          {allDay ? allDayText(range) + (multi ? ` (${fmtDay(range.date)} – ${fmtDay(range.endDate!)})` : '')
            : multi ? `${fmtDay(range.date)} ${minToHm(range.start)} – ${fmtDay(range.endDate!)} ${minToHm(range.end)}` : `${minToHm(start)}–${minToHm(end)}`}
          {allDay ? ' · blockiert die Planung nicht' : kind === 'event' && (multi ? ' · mehrtägiger Termin' : ' · einmaliger Termin')}
          {kind === 'window' && ' · Zeitfenster: blockiert nichts, der Assistent plant hier bevorzugt'}
          {kind === 'task' && ' · neue Aufgabe, an dieser Stelle fixiert'}
          {kind === 'goal' && ' · fixierte Einheit, zählt zum Wochenziel'}
          {carried && (kind === 'event' || kind === 'task') && ` · übernommen: ${carried}`}
        </p>
        <div className="pop-actions">
          <button type="submit" className="primary" disabled={!ok}>Anlegen</button>
          <button type="button" onClick={onClose}>Abbrechen</button>
        </div>
      </form>
    </Popup>
  );
}
