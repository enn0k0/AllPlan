/**
 * Mehrtägige Apple-Termine: Der Server liefert sie je Tag zerlegt (ein ExternalEvent je Tag, id
 * "<uid>|<Vorkommen-Schlüssel>|<date>", siehe server/src/ics/events.ts). Hier werden die Teile eines Vorkommens
 * wieder zusammengesetzt – für zusammenhängende Darstellung (Monatsbalken, Ganztagszeile, verbundene Abschnitte im
 * Raster) und für das Popup (ganzer Zeitraum statt nur des Tagesteils). Ohne DOM, testbar.
 */
import { dayDiff } from './multiday';
import { ExternalEvent } from './types';

/** Vorkommen eines Apple-Termins (id ohne das Datum am Ende). */
export const occurrenceKey = (x: Pick<ExternalEvent, 'id'>) => {
  const i = x.id.lastIndexOf('|');
  return i > 0 ? x.id.slice(0, i) : x.id;
};

/** Ganzer Zeitraum eines (ggf. zerlegten) Apple-Termins. */
export interface ExternalRange {
  key: string;
  date: string;
  start: number;
  /** letzter Tag (= date bei eintägigen) */
  endDate: string;
  end: number;
  allDay: boolean;
  /** Teile über mehrere aufeinanderfolgende Tage */
  multi: boolean;
}

/**
 * Zeiträume aller Apple-Termine, je Vorkommen. Mehrtägig nur, wenn die Teile lückenlos aufeinanderfolgende Tage
 * belegen und an den Tagesgrenzen anschließen (Ende 24:00 bzw. Beginn 0:00) – sonst bleiben es einzelne Einträge.
 */
export function externalRanges(external: readonly ExternalEvent[] = []): Map<string, ExternalRange> {
  const parts = new Map<string, ExternalEvent[]>();
  for (const x of external) {
    const k = occurrenceKey(x);
    const l = parts.get(k);
    if (l) l.push(x); else parts.set(k, [x]);
  }
  const out = new Map<string, ExternalRange>();
  for (const [key, l] of parts) {
    l.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.start - b.start));
    const first = l[0], last = l[l.length - 1];
    let multi = l.length > 1;
    for (let i = 1; multi && i < l.length; i++) {
      const a = l[i - 1], b = l[i];
      if (dayDiff(a.date, b.date) !== 1 || a.end !== 1440 || b.start !== 0 || !!a.allDay !== !!b.allDay) multi = false;
    }
    out.set(key, multi
      ? { key, date: first.date, start: first.start, endDate: last.date, end: last.end, allDay: !!first.allDay, multi: true }
      : { key, date: first.date, start: first.start, endDate: first.date, end: first.end, allDay: !!first.allDay, multi: false });
  }
  return out;
}

/** Zeitraum des Apple-Termins, zu dem dieser Tagesteil gehört (eintägig: der Teil selbst). */
export function externalRange(external: readonly ExternalEvent[] | undefined, x: ExternalEvent): ExternalRange {
  const r = externalRanges((external ?? []).filter(y => y.uid === x.uid)).get(occurrenceKey(x));
  return r && r.multi && x.date >= r.date && x.date <= r.endDate ? r
    : { key: occurrenceKey(x), date: x.date, start: x.start, endDate: x.date, end: x.end, allDay: !!x.allDay, multi: false };
}

/** Erster/letzter Tag eines Tagesteils innerhalb seines Zeitraums. */
export const rangeEdges = (r: Pick<ExternalRange, 'date' | 'endDate'>, d: string) => ({ first: d === r.date, last: d === r.endDate });
