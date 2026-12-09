/**
 * Teilmenge des Datenmodells der App (siehe ../src/types.ts im Hauptprojekt), soweit der Server sie braucht.
 * Unbekannte Felder werden immer unverändert durchgereicht.
 */

/** Optionale Zusatzangaben, die als Ort/Notiz/Link/Erinnerungen in Apple Kalender landen. */
export interface CalendarExtras {
  location?: string;
  notes?: string;
  url?: string;
  /** Erinnerungen in Minuten vor Beginn. Leeres Array = ausdrücklich keine Erinnerung. */
  alarms?: number[];
}

export interface Block extends CalendarExtras {
  id: string;
  weekStart: string;
  date: string;
  start: number;
  end: number;
  source: { type: 'goal' | 'task'; id: string };
  status: 'planned' | 'done' | 'skipped' | 'missed';
  locked?: boolean;
  [k: string]: unknown;
}

export interface Source extends CalendarExtras {
  id: string;
  title: string;
  [k: string]: unknown;
}

/** Vom Server aus Apple Kalender gelesener Termin (pro Tag ein Eintrag). */
export interface ExternalEvent {
  /** Eindeutig je Vorkommen und Tag: `<uid>|<Vorkommen>|<date>`. */
  id: string;
  /** UID des VEVENT (bei Serien für alle Vorkommen gleich). */
  uid: string;
  /** Anzeigename des Kalenders. */
  calendar: string;
  /** Stabile Kennung des Kalenders (absolute CalDAV-URL). */
  calendarId: string;
  color?: string;
  title: string;
  date: string;
  start: number;
  end: number;
  allDay: boolean;
  location?: string;
  notes?: string;
  url?: string;
  alarms?: number[];
}

export interface Data {
  version: 1;
  events: Array<Source & Record<string, unknown>>;
  goals: Source[];
  tasks: Source[];
  blocks: Block[];
  settings: { defaultAlarms?: number[]; [k: string]: unknown };
  external?: ExternalEvent[];
  [k: string]: unknown;
}
