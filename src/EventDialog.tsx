import { useState } from 'react';
import { eventsOn, isFocusEvent } from './scheduler';
import { FocusRunner } from './FocusPanel';
import { slotOf } from './focus';
import { hasException, moveOccurrence, resetOccurrence, skipOccurrence } from './exceptions';
import { fmtDay, minToHm, WEEKDAYS } from './time';
import { Data, FixedEvent, FocusRef } from './types';
import { assignedCalendar, safeHex } from './appleCalendars';
import { entryIcons } from './entryIcon';
import { itemColor } from './DayColumn';
import { CalendarRow } from './BlockDialog';
import { AllDayRangeText, AllDayToggle, ExtrasRows, fmtLongDay, Meta, MetaIcons, MetaRow, PopupHead, RangeEditor, RangeText, TimeEditor, TimeRow } from './PopupParts';
import { isAllDay, setAllDay } from './allday';
import { DayRange, isMultiDay, validRange, withRange } from './multiday';
import { Span } from './wheel';
import { eventTitle, isWindow, itemPlace, placeById, windowColor } from './places';

interface Props {
  data: Data;
  ev: FixedEvent;
  /** Datum des angeklickten Vorkommens */
  date: string;
  update: (fn: (d: Data) => Data) => void;
  onClose: () => void;
  /** Zum Reiter „Termine“ wechseln */
  onEdit: () => void;
  /** Feste Fokuszeit: Punkt in der Fokuszeit erledigt (siehe FocusRunner) */
  onFocusDone?: (ref: FocusRef) => void;
}

/** „Jede Woche Mo, Mi“ */
export const repeatText = (ev: FixedEvent) => `Jede Woche ${[...(ev.weekdays ?? [])].sort((a, b) => a - b).map(w => WEEKDAYS[w]).join(', ')}`;

/**
 * Inhalt des Popups beim Antippen eines Termins. Einmalige Termine: Datum und Uhrzeit direkt mit Drehrädern ändern;
 * wöchentliche Termine: nur dieses Vorkommen absagen oder verschieben (Drehräder), Serie unter „Termine“.
 */
export function EventDialog({ data, ev, date, update, onClose, onEdit, onFocusDone }: Props) {
  const weekly = !ev.date;
  // Uhrzeit dieses Vorkommens (ggf. mit Override); einmalige Termine: der ganze (ggf. mehrtägige) Zeitraum
  const occ = weekly ? eventsOn(date, data.events).find(e => e.id === ev.id) ?? ev : ev;
  const full: DayRange = { date: ev.date ?? date, start: ev.start, end: ev.end, endDate: isMultiDay(ev) ? ev.endDate : undefined };
  const [editing, setEditing] = useState(false);
  const [to, setTo] = useState(date);
  const [span, setSpan] = useState<Span>({ start: occ.start, end: occ.end });
  const [range, setRange] = useState<DayRange>(full);
  const wasAllDay = isAllDay(ev);
  const [allDay, setAllDayState] = useState(wasAllDay);
  const changed = weekly && hasException(ev, date);
  const apply = (fn: (d: Data) => Data) => { update(fn); onClose(); };
  const same = (a: DayRange, b: DayRange) => a.date === b.date && a.start === b.start && a.end === b.end && (a.endDate ?? a.date) === (b.endDate ?? b.date);
  const moved = weekly ? to !== date || span.start !== occ.start || span.end !== occ.end
    : allDay !== wasAllDay || (!same(range, full) && validRange(range));
  const cal = assignedCalendar(data, ev.appleCalendar);
  const win = isWindow(ev) && !!placeById(data, ev.placeId);
  // „Ganztägig“ umschalten: Tage bleiben; ohne Uhrzeit wieder 9:00–10:00 (wie in Apple Kalender)
  const toggleAllDay = (on: boolean) => {
    setAllDayState(on);
    setRange(r => (on ? { date: r.date, start: 0, end: 24 * 60, endDate: r.endDate } : r.start === 0 && r.end === 24 * 60 ? { ...r, start: 9 * 60, end: 10 * 60 } : r));
  };
  const cancelEdit = () => { setEditing(false); setTo(date); setSpan({ start: occ.start, end: occ.end }); setRange(full); setAllDayState(wasAllDay); };
  const save = () => apply(d => weekly
    ? moveOccurrence(d, ev.id, date, to, span.start, span.end)
    : { ...d, events: d.events.map(x => (x.id === ev.id ? withRange(setAllDay(x, allDay), allDay ? { date: range.date, start: 0, end: 24 * 60, endDate: range.endDate } : range) : x)) });

  return (
    <div className="pop-body event-dialog">
      <PopupHead color={win ? windowColor(data, ev) : itemColor(data, { kind: 'event', ev })} icons={win ? [] : entryIcons({ kind: 'event', ev })}
        title={win ? `📍 ${eventTitle(data, ev)}` : ev.title} />
      <Meta>
        {win && <MetaRow icon={MetaIcons.place} label="Zeitfenster">Zeitfenster an einem Ort<span className="pm-sub">blockiert nichts – hier plant der Assistent bevorzugt</span></MetaRow>}
        <MetaRow icon={MetaIcons.date} label="Datum">{fmtLongDay(weekly ? date : full.date)}</MetaRow>
        <TimeRow span={{ start: occ.start, end: occ.end }} editable open={editing} onToggle={() => (editing ? cancelEdit() : setEditing(true))}
          text={wasAllDay ? <AllDayRangeText r={full} /> : weekly ? undefined : <RangeText r={full} />}
          extra={changed ? <span className="pm-sub pm-exc">Ausnahme · Serie {minToHm(ev.start)} – {minToHm(ev.end)}</span> : undefined} />
        {weekly && <MetaRow icon={MetaIcons.repeat} label="Wiederholung">{repeatText(ev)}</MetaRow>}
        {cal && <CalendarRow name={cal.name} color={safeHex(cal.color)} />}
        <ExtrasRows x={{ ...ev, location: itemPlace(data, ev).location }} />
      </Meta>
      {isFocusEvent(ev) && !editing && <FocusRunner data={data} update={update} slot={slotOf(data, { eventId: ev.id, date })} onDone={onFocusDone} />}
      {editing && !weekly && (
        <RangeEditor value={range} onChange={setRange} allDay={allDay}>
          {!win && <AllDayToggle value={allDay} onChange={toggleAllDay} />}
          <div className="pop-actions">
            <button className="primary" disabled={!moved} onClick={save}>Übernehmen</button>
            <button onClick={cancelEdit}>Abbrechen</button>
          </div>
        </RangeEditor>
      )}
      {editing && weekly && (
        <TimeEditor date={to} onDate={setTo} span={span} onSpan={setSpan} noTime={wasAllDay}>
          {weekly && <p className="pop-hint">{to !== date
            ? `Nur dieser Termin: am ${fmtDay(date)} abgesagt und am ${fmtDay(to)} einmalig eingetragen.`
            : 'Nur die Uhrzeit dieses Vorkommens ändert sich; die Serie bleibt.'}</p>}
          <div className="pop-actions">
            <button className="primary" disabled={!moved} onClick={save}>{weekly ? 'Nur diesen verschieben' : 'Übernehmen'}</button>
            <button onClick={cancelEdit}>Abbrechen</button>
          </div>
        </TimeEditor>
      )}
      {!editing && (
        <div className="pop-actions">
          {weekly && <button onClick={() => apply(d => skipOccurrence(d, ev.id, date))}>Nur diesen absagen</button>}
          {weekly && <button onClick={() => setEditing(true)}>Nur diesen verschieben</button>}
          {changed && <button onClick={() => apply(d => resetOccurrence(d, ev.id, date))}>Ausnahme zurücksetzen</button>}
          <button onClick={onEdit}>{weekly ? 'Serie bearbeiten' : 'Bearbeiten'}</button>
          <button className="danger" onClick={() => apply(d => ({ ...d, events: d.events.filter(x => x.id !== ev.id) }))}>
            {weekly ? 'Serie löschen' : 'Löschen'}
          </button>
        </div>
      )}
    </div>
  );
}
