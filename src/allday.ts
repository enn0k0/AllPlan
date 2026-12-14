/**
 * Eigene ganztägige Termine (FixedEvent mit `allDay`): wie in Apple Kalender stehen sie in der Ganztagszeile und
 * blockieren die Planung nicht (wie ganztägige Apple-Termine, siehe activeEvents in scheduler.ts). Einmalig (auch
 * mehrtägig über `endDate`) oder wöchentlich. Gespeichert mit start 0 und end 1440, damit ältere App-Versionen und
 * der Server sie als „ganzer Tag“ verstehen. Ohne DOM, testbar.
 */
import { eventsOn } from './scheduler';
import { dayDiff } from './multiday';
import { addDays } from './time';
import { Data, FixedEvent } from './types';

const DAY = 24 * 60;

/** Ganztägiger eigener Termin (Zeitfenster sind nie ganztägig). */
export const isAllDay = (e: Pick<FixedEvent, 'allDay' | 'kind'>) => !!e.allDay && e.kind !== 'window';

/**
 * Eigene ganztägige Termine an diesem Tag (mehrtägige an jedem ihrer Tage). Wöchentliche entfallen an
 * Abwesenheitstagen wie wöchentliche Termine (außer skipRecurring: false). Mehrtägige zuerst, dann nach Titel.
 */
export function allDayOn(data: Pick<Data, 'events' | 'absences'>, date: string): FixedEvent[] {
  const evs = eventsOn(date, data.events).filter(isAllDay);
  const away = (data.absences ?? []).filter(a => a.from <= date && date <= a.to);
  const out = away.some(a => a.skipRecurring !== false) ? evs.filter(e => !!e.date) : evs;
  const span = (e: FixedEvent) => (e.date && e.endDate && e.endDate > e.date ? dayDiff(e.date, e.endDate) : 0);
  return out.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || span(b) - span(a) || a.title.localeCompare(b.title));
}

/**
 * Schaltet „Ganztägig“ um. Ein: start 0, end 1440, ohne Anfahrt/Rückweg und Uhrzeit-Ausnahmen (Absagen bleiben).
 * Aus: wieder mit Uhrzeit (Standard 9:00–10:00, mehrtägige vom ersten bis zum letzten Tag).
 */
export function setAllDay<T extends FixedEvent>(e: T, on: boolean, time: { start: number; end: number } = { start: 9 * 60, end: 10 * 60 }): T {
  const out: T = { ...e };
  if (on) {
    out.allDay = true;
    out.start = 0;
    out.end = DAY;
    delete out.travelBefore;
    delete out.travelAfter;
    delete out.overrides;
    return out;
  }
  delete out.allDay;
  if (e.allDay || (e.start === 0 && e.end === DAY)) { out.start = time.start; out.end = time.end; }
  return out;
}

/** Tage eines ganztägigen Termins: erster und letzter Tag (endDate nur, wenn mehrtägig). */
export interface DaySpan { date: string; endDate?: string }

const norm = (date: string, last: string): DaySpan => (last > date ? { date, endDate: last } : { date });

/** Letzter Tag. */
export const spanLast = (r: DaySpan) => (r.endDate && r.endDate > r.date ? r.endDate : r.date);

/** Verschieben (Ganztagszeile): um so viele Tage, wie der Zeiger von `grab` nach `to` gewandert ist; Länge bleibt. */
export function moveDays(r: DaySpan, grab: string, to: string): DaySpan {
  const n = dayDiff(grab, to);
  return norm(addDays(r.date, n), addDays(spanLast(r), n));
}

/** Ende ziehen: neuer letzter Tag, nie vor dem ersten. */
export const resizeDays = (r: DaySpan, last: string): DaySpan => norm(r.date, last < r.date ? r.date : last);

/** Übernimmt erste/letzte Tage in einen (ganztägigen) Termin. */
export function withDays<T extends FixedEvent>(e: T, r: DaySpan): T {
  const out: T = { ...e, date: r.date, start: 0, end: DAY };
  if (r.endDate && r.endDate > r.date) out.endDate = r.endDate;
  else delete out.endDate;
  return out;
}

/** Liegt Tag d im Zeitraum? Plus erster/letzter Tag (für die Darstellung als zusammenhängender Balken). */
export function daySegment(r: DaySpan, d: string): { first: boolean; last: boolean } | null {
  const last = spanLast(r);
  return d < r.date || d > last ? null : { first: d === r.date, last: d === last };
}

/** „ganztägig“ bzw. „ganztägig · 3 Tage“ */
export const allDayText = (r: DaySpan) => {
  const n = dayDiff(r.date, spanLast(r)) + 1;
  return n > 1 ? `ganztägig · ${n} Tage` : 'ganztägig';
};
