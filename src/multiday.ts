/**
 * Mehrtägige Termine (einmalige FixedEvents mit `endDate`): Umrechnung zwischen Datum/Minute und einer fortlaufenden
 * Minutenachse, Tagesabschnitte für die Anzeige und Planung, Ziehen über Tagesgrenzen. Ohne DOM, testbar.
 *
 * Datenmodell: `date` + `start` = Beginn, `endDate` + `end` = Ende (end in 0–1440 am Tag endDate). Fehlt endDate
 * (oder ist es nicht nach date), endet der Termin am selben Tag – alte Daten bleiben unverändert gültig.
 * Wöchentliche Termine sind immer eintägig.
 */
import { clamp, floor15, snap15 } from './dnd';
import { addDays, parseISODate } from './time';
import { FixedEvent } from './types';

const DAY = 24 * 60;

/** Ganze Tage von a bis b (b − a). */
export function dayDiff(a: string, b: string) {
  return Math.round((parseISODate(b).getTime() - parseISODate(a).getTime()) / 86_400_000);
}

/** Einmaliger Termin, der nach seinem Beginntag endet. */
export const isMultiDay = (e: Pick<FixedEvent, 'date' | 'endDate'>) => !!e.date && !!e.endDate && e.endDate > e.date;

/** Letzter Tag eines Termins (bei eintägigen und wöchentlichen undefined bzw. das Datum). */
export const lastDay = (e: Pick<FixedEvent, 'date' | 'endDate'>) => (isMultiDay(e) ? e.endDate! : e.date);

/** Ein Zeitpunkt als Datum + Minute; `end`-Zeitpunkte dürfen 1440 (= 24:00) sein. */
export interface DateMin { date: string; min: number }

/** Zeitraum über Tagesgrenzen hinweg; endDate fehlt bzw. = date bei eintägigen. */
export interface DayRange { date: string; start: number; endDate?: string; end: number }

/** Fortlaufende Minute relativ zu Mitternacht von `base`. */
export const absMin = (base: string, p: DateMin) => dayDiff(base, p.date) * DAY + p.min;

/** Umkehrung von absMin. `asEnd`: genau Mitternacht wird als 24:00 des Vortags dargestellt. */
export function fromAbs(base: string, abs: number, asEnd = false): DateMin {
  let days = Math.floor(abs / DAY);
  let min = abs - days * DAY;
  if (asEnd && min === 0) { days -= 1; min = DAY; }
  return { date: addDays(base, days), min };
}

/** Zeitraum aus zwei fortlaufenden Minuten (relativ zu base); endDate nur, wenn er über den Tag hinausgeht. */
export function rangeFromAbs(base: string, s: number, e: number): DayRange {
  const a = fromAbs(base, s), b = fromAbs(base, e, true);
  return b.date > a.date ? { date: a.date, start: a.min, endDate: b.date, end: b.min } : { date: a.date, start: a.min, end: b.min };
}

/** Dauer in Minuten (über Tagesgrenzen). */
export const rangeMinutes = (r: DayRange) => absMin(r.date, { date: r.endDate ?? r.date, min: r.end }) - r.start;

/**
 * Abschnitt eines (einmaligen) Termins an Tag d: Beginn am ersten Tag, sonst 0:00; Ende am letzten Tag, sonst 24:00.
 * Anfahrt gilt nur am ersten, Rückweg nur am letzten Tag. null, wenn der Termin an d nicht stattfindet.
 */
export function segmentOn<T extends FixedEvent>(e: T, d: string): T | null {
  if (!e.date) return null;
  const last = lastDay(e)!;
  if (d < e.date || d > last) return null;
  if (last === e.date) return e;
  const seg: T = { ...e, start: d === e.date ? e.start : 0, end: d === last ? e.end : DAY };
  if (d !== e.date) delete seg.travelBefore;
  if (d !== last) delete seg.travelAfter;
  return seg;
}

/** Ist dieser Tagesabschnitt der erste bzw. letzte des Termins? (eintägige: beides) */
export const segmentEdges = (e: Pick<FixedEvent, 'date' | 'endDate'>, d: string) =>
  ({ first: !e.date || d === e.date, last: !e.date || d === lastDay(e) });

/** Normalisiert einen Zeitraum: endDate nur, wenn wirklich mehrtägig; sonst wird es entfernt. */
export function withRange<T extends FixedEvent>(e: T, r: DayRange): T {
  // Ende genau um 0:00 eines Folgetags = 24:00 des Vortags
  const n = r.endDate && r.endDate > r.date ? rangeFromAbs(r.date, r.start, absMin(r.date, { date: r.endDate, min: r.end })) : r;
  const out: T = { ...e, date: n.date, start: n.start, end: n.end };
  if (n.endDate && n.endDate > n.date) out.endDate = n.endDate;
  else delete out.endDate;
  return out;
}

/** Gültiger Zeitraum: Ende nach Beginn (über Tagesgrenzen gerechnet). */
export const validRange = (r: DayRange) => rangeMinutes(r) > 0 && r.start >= 0 && r.start < DAY && r.end >= 0 && r.end <= DAY;

/**
 * Anlegen per Ziehen über mehrere Tage (Wochenansicht): Anker = Tag und Minute beim Drücken, cur = aktuelle Stelle.
 * Wie dragRange (gridCreate.ts): Anker auf 15 min abgerundet, gezogenes Ende auf 15 min gerundet, mindestens 15 min;
 * nach oben/links gezogen ist das Ende der Anker. Genau Mitternacht am Ende heißt 24:00 des Vortags.
 */
export function dragRangeDays(anchor: DateMin, cur: DateMin): DayRange {
  const a = clamp(floor15(anchor.min), 0, DAY - 15);
  const c = absMin(anchor.date, { date: cur.date, min: clamp(snap15(cur.min), 0, DAY) });
  let s = Math.min(a, c), e = Math.max(a, c);
  if (e - s < 15) { s = a; e = a + 15; }
  return rangeFromAbs(anchor.date, s, e);
}

/** Verschiebt einen Zeitraum so, dass er an `to` beginnt (Dauer bleibt, auch über Tagesgrenzen). */
export function moveRange(r: DayRange, to: DateMin): DayRange {
  const dur = rangeMinutes(r);
  const s = absMin(to.date, to);
  return rangeFromAbs(to.date, s, s + dur);
}

/** Neues Ende (z. B. Ziehen am unteren Rand, auch in einen späteren Tag): mindestens 15 min nach dem Beginn. */
export function resizeRangeEnd(r: DayRange, end: DateMin): DayRange {
  const e = Math.max(r.start + 15, absMin(r.date, end));
  return rangeFromAbs(r.date, r.start, e);
}

/** Abschnitt eines Zeitraums an Tag d (für Vorschau beim Ziehen); null, wenn er d nicht berührt. */
export function rangeSegment(r: DayRange, d: string): { start: number; end: number; first: boolean; last: boolean } | null {
  const last = r.endDate && r.endDate > r.date ? r.endDate : r.date;
  if (d < r.date || d > last) return null;
  return { start: d === r.date ? r.start : 0, end: d === last ? r.end : DAY, first: d === r.date, last: d === last };
}

/** Anderer Beginntag: der ganze Zeitraum wandert mit (Dauer bleibt). */
export const withStartDate = (r: DayRange, date: string): DayRange => moveRange(r, { date, min: r.start });

/**
 * Anderer Endtag (Popup „Endet am“): nie vor dem Beginntag. Wird der Termin dadurch eintägig und läge das Ende
 * nicht mehr nach dem Beginn, dauert er bis 1 Stunde nach Beginn (höchstens 24:00).
 */
export function withEndDate(r: DayRange, endDate: string): DayRange {
  if (endDate > r.date) return { ...r, endDate };
  const out: DayRange = { date: r.date, start: r.start, end: r.end };
  if (out.end <= out.start) out.end = Math.min(DAY, out.start + 60);
  return out;
}
