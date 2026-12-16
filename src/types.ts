export type ID = string;
export type TimeWindow = 'any' | 'morning' | 'afternoon' | 'evening';

/**
 * Zusatzfelder für Apple Kalender (siehe server/CLIENT_CONTRACT.md). An einem Block überschreiben sie die Werte
 * der Quelle (Ziel bzw. Aufgabe) – auch wenn sie leer sind: `location: ''` bzw. `alarms: []` heißt ausdrücklich
 * „nichts“. Fehlt das Feld (undefined), gilt die Quelle.
 */
export interface CalendarExtras {
  location?: string;
  /**
   * Verknüpfter Ort (`data.places`, siehe places.ts). Vorrang vor `location`: Apple bekommt die Adresse des Orts
   * (oder seinen Namen). An Blöcken setzt ihn nur der Planer (Block liegt in einem Zeitfenster dieses Orts);
   * dort hat ein ausdrücklich gesetztes Block-`location` Vorrang, siehe resolveExtras() in extras.ts.
   */
  placeId?: ID;
  /** Mehrzeilig erlaubt. */
  notes?: string;
  url?: string;
  /** Erinnerungen in Minuten vor Beginn, z. B. [10, 60]. */
  alarms?: number[];
}

/**
 * Zuweisung eines Apple-Kalenders (an Ziel, Aufgabe und festem Termin, nicht an einzelnen Blöcken): `id` aus
 * `data.appleCalendars`. Fehlt sie (oder ist der Kalender nicht mehr beschreibbar), schreibt der Server in „AllPlan“.
 */
export interface AppleTarget {
  appleCalendar?: string;
}

/** Beschreibbarer Apple-Kalender (vom Server in `data.appleCalendars` eingetragen, siehe server/CLIENT_CONTRACT.md). */
export interface AppleCalendarInfo {
  id: string;
  name: string;
  /** „#RRGGBB“ */
  color?: string;
  /** Der Kalender „AllPlan“ (Standard ohne Zuweisung). */
  allplan?: boolean;
}

/**
 * Fester Termin. Zeiten in Minuten ab Mitternacht. Entweder einmalig (date) oder wöchentlich (weekdays, 0 = Mo).
 * Einmalige Termine können mehrtägig sein (endDate, siehe multiday.ts): start gilt am Tag date, end am Tag endDate.
 */
export interface FixedEvent extends CalendarExtras, AppleTarget {
  id: ID;
  /**
   * 'window' = „Zeitfenster an einem Ort“ (placeId Pflicht): blockiert nichts, der Planer füllt es bevorzugt mit
   * Zielen/Aufgaben, die diesen Ort bevorzugen (siehe planWeek). Fehlt = normaler fester Termin.
   */
  kind?: 'window';
  /** Bei Zeitfenstern ohne Bedeutung (angezeigt wird der Name des Orts). */
  title: string;
  start: number;
  end: number;
  date?: string;
  /** Nur einmalig: letzter Tag eines mehrtägigen Termins ('YYYY-MM-DD', nach date). Fehlt = endet am Tag date. */
  endDate?: string;
  weekdays?: number[];
  /**
   * Ganztägig (wie in Apple Kalender): start 0, end 1440; einmalig (auch mehrtägig über endDate) oder wöchentlich.
   * Steht in der Ganztagszeile und blockiert die Planung nicht (wie ganztägige Apple-Termine), siehe allday.ts.
   * Nach Apple als DTSTART;VALUE=DATE / DTEND;VALUE=DATE (exklusives Ende). Nicht bei Zeitfenstern.
   */
  allDay?: boolean;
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
/**
 * Ortsvorlieben für alles, was der Planer einplant (Ziele, Aufgaben; wiederverwendbar z. B. für Projektaufgaben).
 * Keine Angabe = überall. Bevorzugt ist weich (erst in Zeitfenstern dieser Orte, sonst anderswo), ausgeschlossen
 * ist hart, gilt aber nur innerhalb der Zeitfenster dieser Orte.
 */
export interface PlacePrefs {
  preferredPlaces?: ID[];
  excludedPlaces?: ID[];
}

/** Ort, z. B. „Uni“ oder „Coworking“. Wird über `placeId` an Einträgen und Zeitfenstern verknüpft. */
export interface Place {
  id: ID;
  name: string;
  /** „#RRGGBB“ */
  color: string;
  /** Adresse; wird als LOCATION nach Apple übertragen (sonst der Name). */
  address?: string;
  /** Zeitfenster dieses Orts nach Apple übertragen: 'on'/'off' überschreibt settings.appleWindows. */
  appleWindows?: 'on' | 'off';
}

export interface Goal extends CalendarExtras, AppleTarget, PlacePrefs {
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
  /**
   * Nur 'hours': längster Block in Minuten (optional). sessionMinutes ist bei 'hours' der Mindestblock (Untergrenze);
   * der Planer verteilt die Restzeit gleichmäßig in möglichst langen Blöcken, siehe planWeek().
   */
  maxBlock?: number;
  /** Höchstens so viele Blöcke pro Tag (nur für 'hours'; sonst immer 1). */
  maxPerDay?: number;
  /** Fehlbetrag der Vorwoche auf diese Woche übertragen. */
  carryOver?: boolean;
}

export interface Task extends CalendarExtras, AppleTarget, PlacePrefs {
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

/**
 * Spiegel einer einplanbaren Projektaufgabe im Planer-Dokument (`data.projectTasks`). Projekte selbst liegen auf
 * dem Server als eigene Zeilen (siehe src/projects/); der Spiegel wird daraus abgeleitet (src/projects/adapter.ts),
 * damit Planer, Sync und der Server (Titel in Apple Kalender) ohne Zugriff auf die Projekte auskommen.
 * `id` = ID der Projektaufgabe, `minutes` = Schätzung, `deadline` = Fälligkeit; `done` = nicht (mehr) einplanen.
 */
export interface ProjectTask extends Task {
  projectId: ID;
  /** Name des Projekts (Momentaufnahme; Titel „Projekt: Aufgabe“). */
  project: string;
  /** Farbe des Projekts „#RRGGBB“ (fehlt = Aufgabenfarbe). */
  color?: string;
  /**
   * Wochenziel, dem die Aufgabe zugeordnet ist (bereits aufgelöst: Aufgabe → Hauptaufgabe → Standard-Ziel des
   * Projekts). Verknüpfte Aufgaben verbrauchen die Zeit des Ziels (siehe fillGoalBlocks in scheduler.ts) statt
   * eigene Blöcke zu bekommen. Unbekannte Ziel-IDs werden ignoriert (Aufgabe wird wie bisher eingeplant).
   * `minutes: 0` heißt bei verknüpften Aufgaben „ohne Schätzung“: sie nehmen Zielzeit, bis sie erledigt sind.
   */
  goalId?: ID;
  /** Reihenfolge im Projekt (`sort` der Aufgabe), letzter Vergleich bei der Reihenfolge im Ziel. */
  order?: number;
}

export type BlockStatus = 'planned' | 'done' | 'skipped' | 'missed';

/** Vom Assistenten eingeplanter Zeitblock für ein Ziel oder eine Aufgabe. */
export interface Block extends CalendarExtras {
  id: ID;
  weekStart: string;
  date: string;
  start: number;
  end: number;
  /** 'project' = Projektaufgabe aus `data.projectTasks`. */
  source: { type: 'goal' | 'task' | 'project'; id: ID };
  /**
   * Nur Zielblöcke: Projektaufgabe (`data.projectTasks[].id`), an der in diesem Block gearbeitet wird. Der Block
   * zählt weiter für das Ziel (source) und zusätzlich für die Aufgabe; Titel im Kalender und in Apple = Aufgabe.
   */
  projectTask?: ID;
  status: BlockStatus;
  locked?: boolean;
  /**
   * Nur Zielblöcke (Stunden-Ziele mit Aufgaben): so viele Minuten dieses Blocks kamen per Verlängern („+30“, Ende
   * ziehen, siehe extend.ts) hinzu und zählen zusätzlich zum Wochenziel – der Planer kürzt dafür keine anderen
   * Blöcke des Ziels; die Aufgaben dahinter rutschen nach hinten.
   */
  extra?: number;
  /**
   * Nur Zielblöcke: Fingerabdruck der Ziel-Einstellungen, unter denen der Planer den Block gelegt hat (goalSig in
   * scheduler.ts). Weicht er ab, verteilt der Planer das Ziel sofort neu. Fehlt = passt.
   */
  sig?: string;
}

export interface Settings {
  dayStart: number;
  dayEnd: number;
  buffer: number;
  maxPerDay: number;
  /** Wochentage (0 = Mo), an denen keine Ziele und Aufgaben geplant werden. */
  freeDays?: number[];
  /**
   * „Standard-Erinnerung“ (min vorher) für alles ohne eigene Erinnerung: In-App-Mitteilungen und VALARM in Apple
   * Kalender. [] = keine. Ersetzt das frühere `remindMin` (nur In-App), siehe normalize() in store.ts.
   */
  defaultAlarms: number[];
  /** Apple-Termine hervorheben (gestrichelter Rahmen + 🍎). Standard false: sie sehen aus wie alle Einträge. */
  highlightApple?: boolean;
  /** Erscheinungsbild: 'auto' folgt dem System (Standard). Siehe theme.ts. */
  theme?: ThemeMode;
  /** ID des aktiven Farbprofils (eingebaut, z. B. 'ozean', oder aus customProfiles). */
  colorProfile?: string;
  /** Eigene Akzentfarbe „#RRGGBB“ (überschreibt die des Profils; fehlt = Farbe des Profils). */
  accent?: string;
  /** Eigene Farbprofile. */
  customProfiles?: ColorProfile[];
  /** Gespeicherte Ziel-Farben aus einer Profil-Palette in der Palette des aktiven Profils anzeigen. */
  remapColors?: boolean;
  /** Push-Mitteilungen (Web Push über den Server, siehe notify.ts und server/CLIENT_CONTRACT.md). Fehlt = Standard. */
  notify?: NotifySettings;
  /** Zeitfenster an Orten auch nach Apple übertragen (als „frei“, TRANSP:TRANSPARENT). Standard false. */
  appleWindows?: boolean;
}

/** „Erinnerungen über“: nur Push, nur Apple Kalender (VALARM) oder beides. */
export type ReminderChannel = 'push' | 'apple' | 'both';

/** Einstellungen für Push-Mitteilungen (gelten für alle Geräte; welche Geräte Push bekommen, verwaltet der Server). */
export interface NotifySettings {
  /** Standard 'apple' (bei „nur Push“ schreibt der Server keine VALARMs nach Apple). Vorlaufzeit: Standard-Erinnerung bzw. Erinnerungen des Eintrags. */
  channel?: ReminderChannel;
  /** „Block verpasst – neu planen?“ (Standard an). */
  missed?: boolean;
  /** Morgen-Briefing (Standard aus) um briefingAt (Minuten ab Mitternacht, Europe/Berlin bzw. Zeitzone des Servers). */
  briefing?: boolean;
  briefingAt?: number;
  /** Wochenbilanz der Ziele, sonntags 18:00 (Standard aus). */
  weekly?: boolean;
  /** Ruhezeit (Minuten ab Mitternacht, darf über Mitternacht gehen); beide fehlen = keine. */
  quietFrom?: number;
  quietTo?: number;
}

export type ThemeMode = 'auto' | 'light' | 'dark';

/** Farbprofil: Akzentfarbe, Palette für Eintragsfarben, optional Tönung des Hintergrunds. Alle Farben „#RRGGBB“. */
export interface ColorProfile {
  id: string;
  name: string;
  accent: string;
  palette: string[];
  tint?: string;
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

/** Termin aus Apple Kalender (vom Server gelesen, nur lesbar). Format wie in server/CLIENT_CONTRACT.md. */
export interface ExternalEvent {
  /** eindeutig je Vorkommen und Tag: "<uid>|<Vorkommen-Schlüssel>|<date>" */
  id: string;
  /** UID des Termins (bei Serien für alle Vorkommen gleich) */
  uid: string;
  /** Anzeigename des Kalenders, z. B. "Privat" */
  calendar: string;
  calendarId: string;
  /** Kalenderfarbe "#RRGGBB" */
  color?: string;
  title: string;
  date: string;
  start: number;
  /** 1440 = bis Mitternacht */
  end: number;
  /** ganztägig: start 0, end 1440; blockiert die Planung nicht */
  allDay: boolean;
  location?: string;
  notes?: string;
  url?: string;
  alarms?: number[];
}

/** Zusammenfassung einer archivierten Woche (Blöcke älter als 8 Wochen werden durch sie ersetzt). */
export interface WeekSummary {
  /** Montag der Woche, 'YYYY-MM-DD' */
  weekStart: string;
  /**
   * Je Ziel (nur Ziele mit Blöcken in dieser Woche): erreicht (Einheiten bzw. Stunden wie goalProgress().done),
   * das effektive Ziel der Woche (effectiveTarget, z. B. bei Urlaub gekürzt) und die erledigten Minuten.
   */
  goals: Record<ID, { done: number; target: number; minutes: number }>;
  /** IDs der bereits gezählten erledigten Blöcke (verhindert doppeltes Zählen, wenn Blöcke per Sync zurückkommen). */
  counted?: ID[];
  /** Je Aufgabe: erledigte Minuten (nur Aufgaben mit erledigten Blöcken). */
  tasks: Record<ID, number>;
}

export interface Data {
  /** Formatversion, siehe CURRENT_VERSION und migrate() in store.ts. */
  version: 3;
  events: FixedEvent[];
  /** Orte (v3), siehe places.ts. */
  places: Place[];
  goals: Goal[];
  tasks: Task[];
  blocks: Block[];
  /** Einplanbare Projektaufgaben (abgeleitet, siehe ProjectTask). Fehlt = keine. */
  projectTasks?: ProjectTask[];
  absences: Absence[];
  settings: Settings;
  /** Archivierte Wochen (älter als 8 Wochen), aufsteigend nach weekStart. */
  history: WeekSummary[];
  /** Termine aus Apple Kalender; gehört dem Server (wird beim Speichern dort ignoriert). */
  external?: ExternalEvent[];
  /** Beschreibbare Apple-Kalender mit Name und Farbe; gehört dem Server (wird beim Speichern dort ignoriert). */
  appleCalendars?: AppleCalendarInfo[];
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

/** Farben des Profils „Ozean“ (ältere Standardpalette); neue Einträge nehmen paletteOf(settings) aus theme.ts. */
export const COLORS = ['#2f7de1', '#e0663a', '#2a9d6f', '#9b5de5', '#d4a017', '#d6457a', '#1a9bb0'];
export const TASK_COLOR = '#6b7280';
