/**
 * Teilmenge des Datenmodells der App (siehe ../src/types.ts im Hauptprojekt), soweit der Server sie braucht.
 * Unbekannte Felder werden immer unverändert durchgereicht.
 */

/** Optionale Zusatzangaben, die als Ort/Notiz/Link/Erinnerungen in Apple Kalender landen. */
export interface CalendarExtras {
  location?: string;
  /** Verknüpfter Ort (`data.places`): Vorrang vor `location` (an Blöcken nach einem ausdrücklichen Block-`location`). */
  placeId?: string;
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
  /** 'project' = Projektaufgabe aus `data.projectTasks` (Spiegel, den die App pflegt). */
  source: { type: 'goal' | 'task' | 'project'; id: string };
  /** Veraltet (bis App-Datenversion 3, „Block im Block“): Projektaufgabe eines Zielblocks (Titel = Aufgabe). */
  projectTask?: string;
  status: 'planned' | 'done' | 'skipped' | 'missed';
  locked?: boolean;
  [k: string]: unknown;
}

export interface Source extends CalendarExtras {
  id: string;
  title: string;
  /**
   * Nur feste Termine: 'window' = „Zeitfenster an einem Ort“ (blockiert nichts; nach Apple nur, wenn eingeschaltet),
   * 'focus' = feste Fokuszeit (wie ein Termin; in Apple mit den erledigten Punkten in der Notiz).
   */
  kind?: unknown;
  /** Nur Ziele: die gemeinsame Fokuszeit („X Stunden pro Woche“, siehe CLIENT_CONTRACT.md). */
  focusTime?: unknown;
  /** Nur feste Termine: ganztägig (start 0, end 1440); nach Apple als VALUE=DATE, siehe eventToIcs. */
  allDay?: unknown;
  [k: string]: unknown;
}

/** Ort (App: Place). LOCATION = Adresse, sonst Name. */
export interface Place {
  id: string;
  name: string;
  color?: string;
  address?: string;
  /** Veraltet (früher je Ort 'on'/'off'): wird ignoriert, es gilt nur settings.appleWindows. */
  appleWindows?: unknown;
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

/** Fokus-Einheit (Teilmenge, siehe App src/types.ts). */
export interface FocusSession {
  id: string;
  date: string;
  start: number;
  /** fehlt = läuft noch */
  end?: number;
  title: string;
  done?: boolean;
  ref?: { type: string; id: string };
  blockId?: string;
  eventId?: string;
  [k: string]: unknown;
}

export interface Data {
  version: 1;
  events: Array<Source & Record<string, unknown>>;
  goals: Source[];
  tasks: Source[];
  /**
   * Spiegel der offenen Projektaufgaben (Fokus-Liste; die App leitet ihn aus den Projekten ab): `title` = Aufgabe,
   * `project` = Name des Projekts, `goalId` = Ziel, für das die Zeit zählt. Alte Blöcke mit
   * `source.type === 'project'` verweisen darauf (seit Datenversion 4 entstehen keine neuen).
   */
  projectTasks?: Array<Source & { project?: unknown; goalId?: unknown; done?: unknown; minutes?: unknown; deadline?: unknown }>;
  /** Fokus-Einheiten (App: FocusSession): woran in der Fokuszeit gearbeitet wurde – Notiz am Fokusblock in Apple. */
  focusSessions?: FocusSession[];
  places?: Place[];
  blocks: Block[];
  /**
   * Pausierte Tage/Wochen („Nur leeren“ in der App, ohne Versionswechsel): `kind` 'day' = Tag `date`, 'week' = Woche ab
   * Montag `date`. Die App plant dort nichts; der Server sendet für pausierte Tage kein „verpasst“, das Briefing nennt
   * die Pause, die Wochenbilanz einer pausierten Woche entfällt. Ältere Stände ignorieren das Feld.
   */
  pauses?: Array<{ id: string; kind: string; date: string; [k: string]: unknown }>;
  /** defaultAlarms = „Standard-Erinnerung“; remindMin nur in Daten älterer App-Versionen (siehe standardAlarms). */
  /** appleWindows: Zeitfenster an Orten nach Apple übertragen (Standard false). */
  /** missedMode: „Verpasstes“ in der App ('catchup' Standard, 'gentle', 'drop'); bei 'drop' kein „neu planen?“ im Push. */
  settings: { defaultAlarms?: number[]; remindMin?: number; appleWindows?: boolean; missedMode?: unknown; [k: string]: unknown };
  external?: ExternalEvent[];
  appleCalendars?: AppleCalendarInfo[];
  [k: string]: unknown;
}

/** Schlüssel des Planer-Dokuments, die nur der Server setzt (PUT vom Client wird dort ignoriert). */
export const SERVER_OWNED_KEYS = ['external', 'appleCalendars'] as const;
