import { Data, Settings } from './types';
import { addDays, nowInfo, uid } from './time';
import { archiveOld } from './archive';
import { LEGACY_APPEARANCE_KEYS, normalizeAppearance } from './theme';
import { normalizeNotify } from './notify';
import { linkLocations, normalizePlaces } from './places';

const KEY = 'allplan:v1';

/**
 * Aktuelle Version des Datenformats (Data.version).
 *
 * Neue Migration ergänzen:
 *  1. CURRENT_VERSION erhöhen und den Typ von Data.version in types.ts anpassen.
 *  2. In MIGRATIONS einen Schritt `[alteVersion]: d => ({ ...d, version: alteVersion + 1, … })` eintragen. Er bekommt
 *     das rohe Objekt der alten Version und muss alles Unbekannte unverändert durchreichen (verlustfrei).
 *  3. normalize() ergänzen (Standardwerte neuer Felder), Test in store.test.ts.
 *
 * Geplante Erweiterungen wie „Belohnungen“ oder „Finanzen“ sind EIGENE Dokumente (eigener Schlüssel bzw. eigenes
 * Server-Dokument mit eigener Version), nicht Teil von Data – dafür ist hier keine Migration nötig.
 */
export const CURRENT_VERSION = 3;

type Raw = Record<string, unknown>;

/** Schritt von Version n auf n + 1. */
const MIGRATIONS: Record<number, (d: Raw) => Raw> = {
  // v1 → v2: Verlauf (history), Apple-Termine (external), Zusatzfelder (optional, nichts zu tun)
  1: d => ({ ...d, version: 2, history: Array.isArray(d.history) ? d.history : [], external: Array.isArray(d.external) ? d.external : [] }),
  // v2 → v3: Orte. Gleiche freie Ortstexte werden zu Orten zusammengefasst und per placeId verknüpft (places.ts).
  2: d => ({
    ...linkLocations({ places: normalizePlaces(d.places), events: arr(d.events), goals: arr(d.goals), tasks: arr(d.tasks) }),
    ...omit(d, ['events', 'goals', 'tasks', 'places']),
    version: 3,
  }),
};

function omit(d: Raw, keys: string[]): Raw {
  const o = { ...d };
  for (const k of keys) delete o[k];
  return o;
}

export const defaultSettings: Settings = {
  dayStart: 7 * 60, dayEnd: 22 * 60, buffer: 15, maxPerDay: 300, defaultAlarms: [10], freeDays: [], highlightApple: false,
  // Darstellung (theme.ts): System folgen, Standard-Akzentfarbe (accent fehlt)
  theme: 'auto',
  // Zeitfenster an Orten nicht nach Apple übertragen (eine Einstellung für alle Orte)
  appleWindows: false,
};

export const emptyData = (): Data => ({
  version: CURRENT_VERSION, events: [], places: [], goals: [], tasks: [], blocks: [], absences: [], history: [], external: [],
  settings: { ...defaultSettings, freeDays: [], defaultAlarms: [...defaultSettings.defaultAlarms] },
});

/** Gültige Erinnerungszeiten: Minuten ≥ 0, ganzzahlig, eindeutig, aufsteigend. */
const alarmList = (a: unknown[]) =>
  [...new Set(a.filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0).map(Math.round))].sort((x, y) => x - y);

/**
 * Eine gemeinsame „Standard-Erinnerung“: bisher gab es `remindMin` (nur In-App) und `defaultAlarms` (App und Apple,
 * optional). Vorrang hat ein vorhandenes `defaultAlarms`, sonst wird `remindMin` übernommen, sonst der Standard.
 */
function standardAlarms(s: Record<string, unknown>): number[] {
  if (Array.isArray(s.defaultAlarms)) return alarmList(s.defaultAlarms);
  if (typeof s.remindMin === 'number' && Number.isFinite(s.remindMin) && s.remindMin >= 0) return [Math.round(s.remindMin)];
  return [...defaultSettings.defaultAlarms];
}

/**
 * Bringt rohe Daten beliebiger (älterer) Version auf CURRENT_VERSION und normalisiert sie. Fehlt `version`, gilt 1.
 * Daten einer neueren Version werden nur normalisiert (unbekannte Felder bleiben erhalten).
 */
export function migrate(raw: unknown): Data {
  let d: Raw = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Raw) } : {};
  let v = typeof d.version === 'number' && d.version >= 1 ? Math.floor(d.version) : 1;
  while (v < CURRENT_VERSION) {
    const step = MIGRATIONS[v];
    if (!step) throw new Error(`Keine Migration von Version ${v}`);
    d = step(d);
    v++;
  }
  return normalize(d as Partial<Data>);
}

export function loadData(): Data {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return archiveOld(migrate(JSON.parse(raw)), nowInfo().date);
  } catch { /* ignorieren */ }
  return emptyData();
}

const arr = <T,>(x: unknown): T[] => (Array.isArray(x) ? (x as T[]) : []);

/** Standardwerte und Typen absichern; unbekannte Felder (auch Zusatzfelder) werden durchgereicht. */
export function normalize(d: Partial<Data>): Data {
  const e = emptyData();
  const raw = (d.settings && typeof d.settings === 'object' ? d.settings : {}) as Record<string, unknown>;
  const { remindMin: _old, ...rest } = raw;
  const settings = { ...defaultSettings, ...(rest as Partial<Settings>), defaultAlarms: standardAlarms(raw) };
  if (!Array.isArray(settings.freeDays)) settings.freeDays = [];
  settings.highlightApple = settings.highlightApple === true;
  settings.appleWindows = settings.appleWindows === true;
  // Erscheinungsbild: nur gültige Werte, Farben nur „#RRGGBB“ (sie landen in CSS). Frühere Farbprofile → accent
  const look = normalizeAppearance(raw);
  Object.assign(settings, look);
  if (!look.accent) delete settings.accent;
  for (const k of LEGACY_APPEARANCE_KEYS) delete (settings as Record<string, unknown>)[k];
  // Push-Mitteilungen: nur gültige Werte; fehlt = Standard (siehe notify.ts)
  const notify = normalizeNotify(raw.notify);
  if (notify) settings.notify = notify;
  else delete settings.notify;
  return {
    ...e, ...d, version: CURRENT_VERSION, settings,
    events: arr(d.events), places: normalizePlaces(d.places), goals: arr(d.goals), tasks: arr(d.tasks), blocks: arr(d.blocks),
    absences: arr(d.absences), history: arr(d.history), external: arr(d.external),
    ...(d.projectTasks !== undefined ? { projectTasks: arr<NonNullable<Data['projectTasks']>[number]>(d.projectTasks) } : {}),
  };
}

export function saveData(d: Data) {
  try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* ignorieren */ }
}

export function sampleData(): Data {
  const today = nowInfo().date;
  return {
    ...emptyData(),
    events: [
      { id: uid(), title: 'Arbeit', start: 9 * 60, end: 17 * 60, weekdays: [0, 1, 2, 3, 4] },
      { id: uid(), title: 'Zahnarzt', start: 16 * 60 + 30, end: 17 * 60 + 30, date: addDays(today, 2), travelBefore: 20, travelAfter: 20 },
    ],
    goals: [
      { id: uid(), title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'evening', days: [0, 1, 2, 3, 4, 5, 6], color: '#e0663a', noConsecutive: true },
      { id: uid(), title: 'Projekt', kind: 'hours', target: 3, sessionMinutes: 90, window: 'any', days: [0, 1, 2, 3, 4, 5, 6], color: '#2f7de1' },
      { id: uid(), title: 'Lesen', kind: 'sessions', target: 4, sessionMinutes: 30, window: 'evening', days: [0, 1, 2, 3, 4, 5, 6], color: '#2a9d6f' },
      { id: uid(), title: 'Meditieren', kind: 'daily', target: 7, sessionMinutes: 10, window: 'morning', days: [0, 1, 2, 3, 4, 5, 6], color: '#9b5de5' },
    ],
    tasks: [
      { id: uid(), title: 'Steuererklärung', minutes: 120, deadline: addDays(today, 4), priority: 1, done: false },
      { id: uid(), title: 'Einkaufen', minutes: 45, priority: 2, done: false },
    ],
  };
}
