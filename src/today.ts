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

/** Vorgabe für „Neuer Eintrag“ (Plus-Knopf): nächste volle Stunde (spätestens 23:00). */
export const nextFullHour = (min: number) => Math.min(23 * 60, fullHour(min) + 60);
