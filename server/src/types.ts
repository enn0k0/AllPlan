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

/**
 * Beschreibbarer Apple-Kalender, wie ihn der Server in `data.appleCalendars` einträgt (gehört dem Server).
 * Ziele, Aufgaben und feste Termine verweisen mit `appleCalendar` auf `id`.
 */
export interface AppleCalendarInfo {
  /** Kalender-URL (= calendars[].id in /api/apple/status). */
  id: string;
  name: string;
  /** Nur „#RRGGBB“. */
  color?: string;
  /** Der eigene Kalender „AllPlan“ (Standard, wenn nichts zugewiesen ist). */
  allplan?: true;
}

export interface Data {
  version: 1;
  events: Array<Source & Record<string, unknown>>;
  goals: Source[];
  tasks: Source[];
  blocks: Block[];
  /** defaultAlarms = „Standard-Erinnerung“; remindMin nur in Daten älterer App-Versionen (siehe standardAlarms). */
  settings: { defaultAlarms?: number[]; remindMin?: number; [k: string]: unknown };
  external?: ExternalEvent[];
  appleCalendars?: AppleCalendarInfo[];
  [k: string]: unknown;
}

/** Schlüssel des Planer-Dokuments, die nur der Server setzt (PUT vom Client wird dort ignoriert). */
export const SERVER_OWNED_KEYS = ['external', 'appleCalendars'] as const;
