/**
 * Ausnahmen bei wöchentlichen Terminen: einzelne Vorkommen absagen, verschieben oder zurücksetzen.
 * Alle Funktionen sind rein (Data rein, Data raus) und lassen einmalige Termine unverändert.
 */
import { uid } from './time';
import { Data, FixedEvent } from './types';

export interface EventException { date: string; kind: 'skip' | 'override'; start?: number; end?: number }

/** Entfernt leere Ausnahme-Felder, damit die Daten sauber bleiben. */
function tidy(e: FixedEvent): FixedEvent {
  const out = { ...e };
  if (!out.skipDates?.length) delete out.skipDates;
  if (!out.overrides || !Object.keys(out.overrides).length) delete out.overrides;
  return out;
}

const without = (o: FixedEvent['overrides'], date: string) => {
  if (!o) return o;
  const rest = { ...o };
  delete rest[date];
  return rest;
};

const mapEvent = (d: Data, id: string, fn: (e: FixedEvent) => FixedEvent): Data => ({
  ...d,
  events: d.events.map(e => (e.id === id && !e.date ? tidy(fn(e)) : e)),
});

/** Hat dieses Vorkommen eine Ausnahme (abgesagt oder andere Uhrzeit)? */
export const hasException = (e: FixedEvent, date: string) =>
  !e.date && (!!e.skipDates?.includes(date) || !!e.overrides?.[date]);

/** Alle Ausnahmen eines wöchentlichen Termins, nach Datum sortiert. */
export function exceptionsOf(e: FixedEvent): EventException[] {
  if (e.date) return [];
  const list: EventException[] = [
    ...(e.skipDates ?? []).map(date => ({ date, kind: 'skip' as const })),
    ...Object.entries(e.overrides ?? {})
      .filter(([date]) => !e.skipDates?.includes(date))
      .map(([date, o]) => ({ date, kind: 'override' as const, start: o.start, end: o.end })),
  ];
  return list.sort((a, b) => a.date.localeCompare(b.date));
}

/** Sagt ein einzelnes Vorkommen ab. */
export const skipOccurrence = (d: Data, id: string, date: string): Data =>
  mapEvent(d, id, e => ({
    ...e,
    skipDates: [...(e.skipDates ?? []).filter(x => x !== date), date].sort(),
    overrides: without(e.overrides, date),
  }));

/** Setzt die Ausnahme eines Vorkommens zurück (wieder wie die Serie). */
export const resetOccurrence = (d: Data, id: string, date: string): Data =>
  mapEvent(d, id, e => ({ ...e, skipDates: e.skipDates?.filter(x => x !== date), overrides: without(e.overrides, date) }));

/**
 * Verschiebt ein Vorkommen: gleiches Datum → Override (bzw. keine Ausnahme, wenn es wieder der Serienzeit entspricht),
 * anderes Datum → Vorkommen absagen und einmaligen Termin anlegen (Titel, Fahrtzeiten, Art, Ort und Zusatzangaben kopiert).
 */
export function moveOccurrence(d: Data, id: string, from: string, to: string, start: number, end: number): Data {
  const ev = d.events.find(e => e.id === id);
  if (!ev || ev.date || end <= start) return d;
  if (to === from) {
    return mapEvent(d, id, e => ({
      ...e,
      skipDates: e.skipDates?.filter(x => x !== from),
      overrides: start === e.start && end === e.end ? without(e.overrides, from) : { ...e.overrides, [from]: { start, end } },
    }));
  }
  const copy: FixedEvent = { id: uid(), title: ev.title, start, end, date: to };
  if (ev.travelBefore) copy.travelBefore = ev.travelBefore;
  if (ev.travelAfter) copy.travelAfter = ev.travelAfter;
  // Art (Zeitfenster, ganztägig), Ort, Apple-Kalender und Zusatzangaben bleiben erhalten
  for (const k of ['kind', 'placeId', 'allDay', 'appleCalendar', 'location', 'notes', 'url', 'alarms'] as const)
    if (ev[k] !== undefined) (copy as unknown as Record<string, unknown>)[k] = ev[k];
  const skipped = skipOccurrence(d, id, from);
  return { ...skipped, events: [...skipped.events, copy] };
}
