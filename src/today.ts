import { Now, weekStartOf } from './time';
import type { CalView } from './DayView';

/** Ziel des „Heute“-Knopfs: Tag, Woche und die Minute, die oben im Zeitraster stehen soll. */
export interface TodayTarget {
  /** gespeicherte Ansicht: immer „Tag“ – auf dem Handy quer wird daraus automatisch die Woche */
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

/** „Heute“: Tagesansicht von heute (Handy quer: aktuelle Woche), aktuelle volle Stunde oben. */
export function todayTarget(now: Now, landscape: boolean): TodayTarget {
  return { view: 'day', shown: landscape ? 'week' : 'day', day: now.date, ws: weekStartOf(now.date), scrollMin: fullHour(now.min) };
}

/** Vorgabe für „Neuer Eintrag“ (Plus-Knopf): nächste volle Stunde (spätestens 23:00). */
export const nextFullHour = (min: number) => Math.min(23 * 60, fullHour(min) + 60);
