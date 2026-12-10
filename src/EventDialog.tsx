import { useState } from 'react';
import { eventsOn } from './scheduler';
import { hasException, moveOccurrence, resetOccurrence, skipOccurrence } from './exceptions';
import { fmtDay, hmToMin, minToHm, WEEKDAYS } from './time';
import { Data, FixedEvent } from './types';
import { ExtrasView } from './Details';
import { CalendarBadge } from './appleCalendars';

interface Props {
  data: Data;
  ev: FixedEvent;
  /** Datum des angeklickten Vorkommens */
  date: string;
  update: (fn: (d: Data) => Data) => void;
  onClose: () => void;
  /** Zum Reiter „Termine“ wechseln */
  onEdit: () => void;
}

/** Inhalt des Dialogs beim Klick auf einen Termin; bei wöchentlichen Terminen mit Ausnahmen für dieses Vorkommen. */
export function EventDialog({ data, ev, date, update, onClose, onEdit }: Props) {
  const weekly = !ev.date;
  // Uhrzeit dieses Vorkommens (ggf. mit Override)
  const occ = eventsOn(date, data.events).find(e => e.id === ev.id) ?? ev;
  const [moving, setMoving] = useState(false);
  const [to, setTo] = useState(date);
  const [start, setStart] = useState(occ.start);
  const [end, setEnd] = useState(occ.end);
  const changed = weekly && hasException(ev, date);
  const apply = (fn: (d: Data) => Data) => { update(fn); onClose(); };

  return (
    <div className="event-dialog">
      <h3>{ev.title}</h3>
      <p className="muted">
        {weekly ? `${fmtDay(date)} · jede Woche ${(ev.weekdays ?? []).map(w => WEEKDAYS[w]).join(', ')}` : fmtDay(ev.date!)}
        {' · '}{minToHm(occ.start)}–{minToHm(occ.end)}
        {changed ? ` · Ausnahme (Serie ${minToHm(ev.start)}–${minToHm(ev.end)})` : ''}
      </p>
      <CalendarBadge data={data} id={ev.appleCalendar} />
      <ExtrasView x={ev} />
      {weekly && !moving && (
        <div className="row">
          <button onClick={() => apply(d => skipOccurrence(d, ev.id, date))}>Nur diesen Termin absagen</button>
          <button onClick={() => setMoving(true)}>Nur diesen verschieben</button>
          {changed && <button onClick={() => apply(d => resetOccurrence(d, ev.id, date))}>Ausnahme zurücksetzen</button>}
        </div>
      )}
      {weekly && moving && (
        <form className="form move-form" onSubmit={e => { e.preventDefault(); if (end > start && to) apply(d => moveOccurrence(d, ev.id, date, to, start, end)); }}>
          <div className="grid3">
            <label className="field"><span>Datum</span><input type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
            <label className="field"><span>Von</span><input type="time" value={minToHm(start)} onChange={e => e.target.value && setStart(hmToMin(e.target.value))} /></label>
            <label className="field"><span>Bis</span><input type="time" value={minToHm(end)} onChange={e => e.target.value && setEnd(hmToMin(e.target.value))} /></label>
          </div>
          {end <= start && <p className="err">Ende muss nach dem Beginn liegen.</p>}
          <p className="muted small">{to && to !== date
            ? `Der Termin am ${fmtDay(date)} wird abgesagt und am ${fmtDay(to)} einmalig eingetragen.`
            : 'Nur die Uhrzeit dieses Vorkommens ändert sich.'}</p>
          <div className="row">
            <button className="primary" type="submit" disabled={end <= start || !to}>Verschieben</button>
            <button type="button" onClick={() => setMoving(false)}>Abbrechen</button>
          </div>
        </form>
      )}
      <div className="row">
        <button onClick={onEdit}>{weekly ? 'Serie bearbeiten unter „Termine“' : 'Bearbeiten unter „Termine“'}</button>
        <button className="danger" onClick={() => apply(d => ({ ...d, events: d.events.filter(x => x.id !== ev.id) }))}>
          {weekly ? 'Serie löschen' : 'Löschen'}
        </button>
      </div>
    </div>
  );
}
