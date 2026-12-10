import { Now, weekStartOf } from './time';
import type { CalView } from './DayView';

/** Ziel des „Heute“-Knopfs: Tag, Woche und die Minute, die oben im Zeitraster stehen soll. */
export interface TodayTarget {
  /** gespeicherte Ansicht: „Woche“ auf breiten Bildschirmen, sonst „Tag“ (Handy quer zeigt daraus automatisch die Woche) */
  view: CalView;
  /** tatsächlich angezeigte Ansicht */
  shown: CalView;
  day: string;
  ws: string;
  /** volle Stunde, die oben stehen soll (z. B. 14:37 → 14:00) */
  scrollMin: number;
}

/** volle Stunde zu einer Minute des Tages */
export const fullHour = (min: number) => Math.floor(Math.max(0, Math.min(min, 24 * 60 - 1)) / 60) * 60;

/**
 * „Heute“: aktuelle volle Stunde oben, dazu
 *  - breiter Bildschirm (Mac/Desktop/Tablet, siehe WIDE in media.ts): Wochenansicht der aktuellen Woche,
 *  - Handy hochkant: Tagesansicht von heute,
 *  - Handy quer: aktuelle Woche (gespeichert bleibt „Tag“, damit hochkant wieder der Tag erscheint).
 */
export function todayTarget(now: Now, landscape: boolean, wide = false): TodayTarget {
  const view: CalView = wide && !landscape ? 'week' : 'day';
  return { view, shown: landscape ? 'week' : view, day: now.date, ws: weekStartOf(now.date), scrollMin: fullHour(now.min) };
}

/** Luft (px) über der vollen Stunde, damit ihre Beschriftung sichtbar bleibt (scrollGridTo in WeekView.tsx) */
export const TODAY_PAD = 8;
/** Toleranz (px), innerhalb der das Raster schon „richtig“ gescrollt gilt */
export const TODAY_TOLERANCE = 8;

/** scrollTop des Zeitrasters, bei dem `scrollMin` oben steht (`hourPx` = Pixel pro Stunde) */
export const todayScrollTop = (scrollMin: number, hourPx: number, pad = TODAY_PAD) => Math.max(0, (scrollMin / 60) * hourPx - pad);

/** Sichtbarer Kalenderzustand für den Vergleich mit dem „Heute“-Ziel */
export interface CalState {
  /** tatsächlich angezeigte Ansicht */
  shown: CalView;
  day: string;
  ws: string;
  /** senkrechte Scrollposition des Zeitrasters; null = kein Raster (Monat/Jahr) oder unbekannt */
  scrollTop: number | null;
}

/**
 * Ist der Kalender schon sichtbar im „Heute“-Zustand? Gleiche angezeigte Ansicht, heute (Tag) bzw. die aktuelle
 * Woche (Woche) und das Raster steht bis auf `tol` px bei der vollen Stunde. Dann bewirkt „Heute“ nichts Sichtbares
 * (kein Scrollen, kein Hereinschieben). Unsichtbare Unterschiede (gespeicherte Ansicht bzw. Tag hinter der Woche
 * im Querformat) zählen nicht.
 */
export function isAtToday(t: TodayTarget, cur: CalState, hourPx: number, tol = TODAY_TOLERANCE): boolean {
  if (cur.shown !== t.shown) return false;
  if (t.shown === 'day' ? cur.day !== t.day : cur.ws !== t.ws) return false;
  if (cur.scrollTop === null || !Number.isFinite(cur.scrollTop)) return false;
  return Math.abs(cur.scrollTop - todayScrollTop(t.scrollMin, hourPx)) <= tol;
}

/** Vorgabe für „Neuer Eintrag“ (Plus-Knopf): nächste volle Stunde (spätestens 23:00). */
export const nextFullHour = (min: number) => Math.min(23 * 60, fullHour(min) + 60);
