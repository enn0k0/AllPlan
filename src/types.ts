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
   * Zielen, die diesen Ort bevorzugen (siehe planWeek).
   * 'focus' = feste Fokuszeit (siehe focus.ts): belegt die Zeit wie ein Termin, optional an einem Ort (placeId);
   * darin wird die Fokus-Liste abgearbeitet. Zählt für die Fokuszeit der Woche. Fehlt = normaler fester Termin.
   */
  kind?: 'window' | 'focus';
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
  /** Veraltet (früher je Ort „immer/nie nach Apple“): wird ignoriert, es gilt nur settings.appleWindows. */
  appleWindows?: unknown;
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
  /** Veraltet („Verpasstes übertragen“): wird ignoriert, nur noch aus Kompatibilität geduldet. */
  carryOver?: boolean;
  /**
   * Die gemeinsame Fokuszeit (höchstens ein Ziel, siehe focus.ts): ein Stunden-Ziel („X h Fokuszeit pro Woche“),
   * dessen Blöcke der Planer wie bei jedem Stunden-Ziel in freie Zeit legt. Feste Fokuszeiten (FixedEvent mit
   * kind 'focus') zählen mit. In Fokusblöcken wird die Fokus-Liste abgearbeitet (keine feste Aufgabe am Block).
   */
  focusTime?: boolean;
  /**
   * „Aufgaben in der Fokuszeit erledigen“: Das Ziel bekommt keine eigenen Blöcke; seine Aufgaben (Projektaufgaben
   * mit goalId) bzw. das Ziel selbst stehen in der Fokus-Liste, die Zeit in der Fokuszeit zählt für das Wochenziel.
   */
  inFocus?: boolean;
  /**
   * „Fester Rhythmus“ (siehe rhythm.ts und planCore in scheduler.ts): Die Blöcke liegen jede Woche auf denselben
   * Plätzen (Wochentag + Uhrzeit). Nur für Ziele mit eigenen Blöcken (nicht Fokuszeit, nicht „in der Fokuszeit“).
   * Fehlt = aus.
   */
  rhythm?: Rhythm;
}

/** Ein fester Platz eines Ziels mit „Fester Rhythmus“: Wochentag (0 = Mo) und Uhrzeit (Minuten ab Mitternacht). */
export interface RhythmSlot {
  /** Stabil (Blöcke verweisen über Block.slot darauf); bei der automatischen Wahl `<Wochentag>-<Beginn>`. */
  id: ID;
  weekday: number;
  start: number;
  end: number;
}

/**
 * „Fester Rhythmus“ eines Ziels.
 *  - `slots` fehlt: Der Planer wählt die Plätze beim nächsten Planen (aus einer typischen Woche: nur wöchentliche
 *    Termine, Zeitfenster und Vorlieben, keine einmaligen Termine) und speichert sie hier.
 *  - `sig`: Fingerabdruck der Ziel-Einstellungen (goalSig), unter denen die Plätze gewählt bzw. von Hand bearbeitet
 *    wurden. Weicht er ab (Umfang, Dauer, Tage, Tageszeit, früheste/späteste Uhrzeit, Orte …), wählt der Planer neu.
 *  - Die Plätze sind maßgeblich, auch wenn ihre Zahl nicht zum Ziel passt (dann zeigt das Formular einen Hinweis).
 */
export interface Rhythm {
  on: true;
  slots?: RhythmSlot[];
  sig?: string;
}

/**
 * Eigene Aufgabe (Verwalten → Aufgaben). Wird nicht mehr fest eingeplant, sondern steht in der Fokus-Liste
 * (siehe focus.ts). `minutes` = Schätzung.
 */
export interface Task extends CalendarExtras, AppleTarget, PlacePrefs {
  id: ID;
  title: string;
  minutes: number;
  deadline?: string;
  priority: 1 | 2 | 3;
  done: boolean;
}

/**
 * Spiegel einer offenen Projektaufgabe im Planer-Dokument (`data.projectTasks`). Projekte selbst liegen auf dem
 * Server als eigene Zeilen (siehe src/projects/); der Spiegel wird daraus abgeleitet (src/projects/adapter.ts), damit
 * Fokus-Liste, Assistent und der Server (MCP, Apple-Notizen) ohne Zugriff auf die Projekte auskommen.
 * `id` = ID der Projektaufgabe, `minutes` = Schätzung (0 = ohne), `deadline` = Fälligkeit; `done` = erledigt bzw. nicht
 * (mehr) in der Fokuszeit (bleibt im Spiegel, solange Blöcke oder Fokus-Einheiten darauf verweisen).
 */
export interface ProjectTask extends Task {
  projectId: ID;
  /** Name des Projekts (Momentaufnahme; Titel „Projekt: Aufgabe“). */
  project: string;
  /** Farbe des Projekts „#RRGGBB“ (fehlt = Aufgabenfarbe). */
  color?: string;
  /**
   * Wochenziel, für das die Zeit an der Aufgabe zählt (aufgelöst: Aufgabe → Hauptaufgabe → Ziel des Projekts).
   * Ist das Ziel „in der Fokuszeit“ (Goal.inFocus), gehört die Aufgabe zu diesem Ziel in der Fokus-Liste.
   */
  goalId?: ID;
  /** Reihenfolge im Projekt (`sort` der Aufgabe). */
  order?: number;
  /** Wochenzeit des Projekts in Minuten (Anteil für die Ausgewogenheit der Fokus-Liste); fehlt = keine. */
  weekly?: number;
}

/** Worauf sich eine Fokus-Einheit bezieht: Projektaufgabe, eigene Aufgabe oder ein Ziel „in der Fokuszeit“. */
export interface FocusRef { type: 'project' | 'task' | 'goal'; id: ID }

/**
 * Eine Arbeitseinheit in der Fokuszeit („Jetzt: X, 45 min“). Nicht vorab geplant: entsteht beim Start und wird beim
 * Stoppen/Erledigen bzw. nach Ablauf der gewählten Dauer abgeschlossen. Die Zeit zählt für die Aufgabe, ihr Projekt
 * und ihr Ziel (siehe focus.ts).
 */
export interface FocusSession {
  id: ID;
  /** Tag ('YYYY-MM-DD') und Beginn (Minuten ab Mitternacht) */
  date: string;
  start: number;
  /** Ende; fehlt = läuft gerade */
  end?: number;
  /** Gewählte Dauer in Minuten („Wie lange?“); die Einheit endet spätestens dann. */
  plan?: number;
  ref: FocusRef;
  /** Titel zum Zeitpunkt des Starts (Anzeige, Apple-Notizen; auch wenn die Aufgabe später gelöscht wird) */
  title: string;
  /** Am Ende als erledigt markiert */
  done?: boolean;
  /** Fokusblock bzw. feste Fokuszeit, in der die Einheit begann */
  blockId?: ID;
  eventId?: ID;
  /** Projekt und Ziel, für die die Zeit zählt (Momentaufnahme beim Start) */
  projectId?: ID;
  goalId?: ID;
}

/** Einstellungen der Fokus-Liste (synchronisiert). */
export interface FocusSettings {
  /** Eigene Reihenfolge (Schlüssel „project:<id>“, „task:<id>“, „goal:<id>“); leer/fehlt = Vorschlag. */
  order?: string[];
  /** Projekte, deren Aufgaben nicht in die Fokuszeit kommen. */
  excludedProjects?: ID[];
}

export type BlockStatus = 'planned' | 'done' | 'skipped' | 'missed';

/** Vom Assistenten eingeplanter Zeitblock für ein Ziel oder eine Aufgabe. */
export interface Block extends CalendarExtras {
  id: ID;
  weekStart: string;
  date: string;
  start: number;
  end: number;
  /**
   * Seit v4 plant der Planer nur noch Ziele (inkl. Fokuszeit). 'task'/'project' gibt es nur noch an alten (erledigten
   * bzw. fixierten) Blöcken: eigene Aufgabe bzw. Projektaufgabe aus `data.projectTasks`.
   */
  source: { type: 'goal' | 'task' | 'project'; id: ID };
  /**
   * Veraltet (bis v3, „Block im Block“): Projektaufgabe, an der in einem Zielblock gearbeitet wurde. Bleibt an
   * erledigten Blöcken für den Fortschritt der Aufgabe; neue Blöcke tragen es nicht mehr.
   */
  projectTask?: ID;
  status: BlockStatus;
  locked?: boolean;
  /**
   * Nur Fokusblöcke: so viele Minuten dieses Blocks sind zusätzliche Fokuszeit (Verlängern per „+30“/Ende ziehen,
   * siehe extend.ts, bzw. „Fokuszeit hinzufügen“ im Assistenten) und zählen zusätzlich zum Wochenziel – der Planer
   * kürzt dafür keine anderen Fokusblöcke.
   */
  extra?: number;
  /**
   * Nur Zielblöcke: Fingerabdruck der Ziel-Einstellungen, unter denen der Planer den Block gelegt hat (goalSig in
   * scheduler.ts). Weicht er ab, verteilt der Planer das Ziel sofort neu. Fehlt = passt.
   */
  sig?: string;
  /**
   * Nur Blöcke von Zielen mit „Fester Rhythmus“: id des Platzes (RhythmSlot.id), aus dem der Block stammt. Bleibt beim
   * Verschieben erhalten („Als festen Platz übernehmen“ übernimmt die neue Zeit in diesen Platz).
   */
  slot?: ID;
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
  /** Eigene Akzentfarbe „#RRGGBB“ (fehlt = Standard). Frühere Farbprofile wurden hierher migriert, siehe theme.ts. */
  accent?: string;
  /** Push-Mitteilungen (Web Push über den Server, siehe notify.ts und server/CLIENT_CONTRACT.md). Fehlt = Standard. */
  notify?: NotifySettings;
  /** Zeitfenster an Orten auch nach Apple übertragen (als „frei“, TRANSP:TRANSPARENT), gilt für alle Orte. Standard false. */
  appleWindows?: boolean;
  /** „Verpasstes“: wie verpasste Zielblöcke behandelt werden (siehe MissedMode). Fehlt = 'catchup' (Nachholen). */
  missedMode?: MissedMode;
}

/**
 * Umgang mit verpassten Zielblöcken (Einstellungen → Planung → „Verpasstes“, siehe planCore in scheduler.ts):
 *  - 'catchup' „Nachholen“ (Standard): wird in der restlichen Woche neu eingeplant (heute höchstens ein Ersatz).
 *  - 'gentle' „Sanft nachholen“: nur wo Platz ist, höchstens ein Block des Ziels pro Tag; der Rest wird für diese
 *    Woche losgelassen (keine Warnung „passt nicht mehr“).
 *  - 'drop' „Verfällt“: wird nicht nachgeholt; die Woche plant ohne (der Bedarf sinkt um die verpasste Zeit).
 * In allen Fällen zählt Verpasstes in Fortschritt und Statistik als nicht erledigt.
 */
export type MissedMode = 'catchup' | 'gentle' | 'drop';

/**
 * Kanal der Erinnerungen – automatisch, nicht einstellbar (siehe reminderChannel in notify.ts): Apple-Abgleich
 * eingerichtet und eingeschaltet → Apple Kalender (VALARM), sonst Push bzw. Mitteilung der App.
 */
export type ReminderChannel = 'push' | 'apple';

/** Einstellungen für Push-Mitteilungen (gelten für alle Geräte; welche Geräte Push bekommen, verwaltet der Server). */
export interface NotifySettings {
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

/**
 * Pause („Nur leeren“ im Menü „Neu planen…“, siehe reset.ts): Der Tag bzw. die Woche bleibt leer, der Planer legt
 * dort nichts hin, bis die Pause aufgehoben wird. Anders als Urlaub kürzt eine Pause keine Wochenziele – an einem
 * pausierten Tag wandert die Zeit auf die anderen freien Tage; in einer pausierten Woche wird gar nichts geplant
 * (und nicht gewarnt). `id` ist fest (`day:<date>` bzw. `week:<Montag>`), damit zwei Geräte dieselbe Pause anlegen.
 */
export interface Pause {
  id: ID;
  kind: 'day' | 'week';
  /** Tag ('YYYY-MM-DD') bzw. Montag der Woche */
  date: string;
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
  version: 4;
  events: FixedEvent[];
  /** Orte (v3), siehe places.ts. */
  places: Place[];
  goals: Goal[];
  tasks: Task[];
  blocks: Block[];
  /** Offene Projektaufgaben (abgeleitet, siehe ProjectTask). Fehlt = keine. */
  projectTasks?: ProjectTask[];
  /** Arbeitseinheiten in der Fokuszeit (v4), siehe focus.ts. */
  focusSessions?: FocusSession[];
  /** Reihenfolge und Ausschlüsse der Fokus-Liste (v4). */
  focus?: FocusSettings;
  absences: Absence[];
  /** Pausierte Tage und Wochen („Nur leeren“, siehe Pause). Fehlt = keine. */
  pauses?: Pause[];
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

/** Ältere Standardpalette (Anfang von PALETTE in theme.ts); neue Einträge nehmen PALETTE. */
export const COLORS = ['#2f7de1', '#e0663a', '#2a9d6f', '#9b5de5', '#d4a017', '#d6457a', '#1a9bb0'];
export const TASK_COLOR = '#6b7280';
