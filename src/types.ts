export type ID = string;
export type TimeWindow = 'any' | 'morning' | 'afternoon' | 'evening';

/** Fester Termin. Zeiten in Minuten ab Mitternacht. Entweder einmalig (date) oder wöchentlich (weekdays, 0 = Mo). */
export interface FixedEvent {
  id: ID;
  title: string;
  start: number;
  end: number;
  date?: string;
  weekdays?: number[];
  /** Anfahrt vor dem Termin (min); gilt bei der Planung als belegt. */
  travelBefore?: number;
  /** Rückweg nach dem Termin (min); gilt bei der Planung als belegt. */
  travelAfter?: number;
  /** Nur wöchentlich: abgesagte Vorkommen ('YYYY-MM-DD'). */
  skipDates?: string[];
  /** Nur wöchentlich: an diesem Datum ('YYYY-MM-DD') andere Uhrzeit. */
  overrides?: Record<string, { start: number; end: number }>;
}

/**
 * Wochenziel, z. B. „3 h Projekt“ (hours), „3× Sport“ (sessions) oder eine tägliche Routine (daily:
 * eine Einheit an jedem erlaubten Tag; target wird dann ignoriert).
 */
export interface Goal {
  id: ID;
  title: string;
  kind: 'hours' | 'sessions' | 'daily';
  target: number;
  sessionMinutes: number;
  /** Weiche Vorliebe für die Tageszeit. */
  window: TimeWindow;
  days: number[];
  color: string;
  /** Harte Regel: nie an zwei aufeinanderfolgenden Tagen. */
  noConsecutive?: boolean;
  /** Harte Zeitgrenzen (Minuten ab Mitternacht): Blöcke liegen komplett in [earliest, latest]. */
  earliest?: number;
  latest?: number;
  /** Weiche Vorliebe: diese Wochentage (0 = Mo) werden zuerst probiert. */
  preferredDays?: number[];
  /** Höchstens so viele Blöcke pro Tag (nur für 'hours'; sonst immer 1). */
  maxPerDay?: number;
  /** Fehlbetrag der Vorwoche auf diese Woche übertragen. */
  carryOver?: boolean;
}

export interface Task {
  id: ID;
  title: string;
  minutes: number;
  deadline?: string;
  priority: 1 | 2 | 3;
  done: boolean;
  /** Länge eines Blocks in Minuten (Standard 120); kleinere Aufgaben bleiben ein Block. */
  chunkMinutes?: number;
  /** Blöcke auf verschiedene Tage bis zur Deadline verteilen (Standard: true; false = so früh wie möglich am Stück). */
  spread?: boolean;
  /** Weiche Vorliebe für die Tageszeit (erst im Fenster, dann außerhalb). */
  window?: TimeWindow;
}

export type BlockStatus = 'planned' | 'done' | 'skipped' | 'missed';

/** Vom Assistenten eingeplanter Zeitblock für ein Ziel oder eine Aufgabe. */
export interface Block {
  id: ID;
  weekStart: string;
  date: string;
  start: number;
  end: number;
  source: { type: 'goal' | 'task'; id: ID };
  status: BlockStatus;
  locked?: boolean;
}

export interface Settings {
  dayStart: number;
  dayEnd: number;
  buffer: number;
  maxPerDay: number;
  remindMin: number;
  /** Wochentage (0 = Mo), an denen keine Ziele und Aufgaben geplant werden. */
  freeDays?: number[];
}

/** Urlaub/Abwesenheit: an diesen Tagen wird nichts automatisch geplant. */
export interface Absence {
  id: ID;
  title: string;
  /** Erster Tag, 'YYYY-MM-DD' (inklusive). */
  from: string;
  /** Letzter Tag, 'YYYY-MM-DD' (inklusive). */
  to: string;
  /** Standard true: wöchentliche Termine (z. B. Arbeit) entfallen in dieser Zeit. */
  skipRecurring?: boolean;
}

export interface Data {
  version: 1;
  events: FixedEvent[];
  goals: Goal[];
  tasks: Task[];
  blocks: Block[];
  absences: Absence[];
  settings: Settings;
}

export const WINDOWS: Record<TimeWindow, [number, number] | null> = {
  any: null,
  morning: [6 * 60, 12 * 60],
  afternoon: [12 * 60, 17 * 60],
  evening: [17 * 60, 23 * 60],
};

export const WINDOW_LABEL: Record<TimeWindow, string> = {
  any: 'egal',
  morning: 'morgens',
  afternoon: 'nachmittags',
  evening: 'abends',
};

export const COLORS = ['#2f7de1', '#e0663a', '#2a9d6f', '#9b5de5', '#d4a017', '#d6457a', '#1a9bb0'];
export const TASK_COLOR = '#6b7280';
