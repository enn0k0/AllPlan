import { Data, Goal, MissedMode, Pause, Rhythm, RhythmSlot, Settings } from './types';
import { addDays, nowInfo, uid } from './time';
import { archiveOld } from './archive';
import { LEGACY_APPEARANCE_KEYS, normalizeAppearance } from './theme';
import { normalizeNotify } from './notify';
import { linkLocations, normalizePlaces } from './places';
import { FOCUS_DEFAULTS, FOCUS_GOAL_ID } from './focus';

const KEY = 'allplan:v1';
const MISSED_MODES: MissedMode[] = ['catchup', 'gentle', 'drop'];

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
export const CURRENT_VERSION = 4;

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
  // v3 → v4: Fokuszeit statt fest eingeplanter Aufgaben (siehe migrateFocus)
  3: d => ({ ...migrateFocus(d), version: 4 }),
};

/**
 * v3 → v4 (Fokuszeit, siehe focus.ts):
 *  - Aufgaben und Projektaufgaben werden nicht mehr fest eingeplant: ihre noch nicht erledigten Blöcke entfallen
 *    (erledigte bleiben für den Verlauf). Zielblöcke verlieren die Aufgaben-Beschriftung (projectTask, „Block im
 *    Block“) und die Verlängerung (extra), außer sie sind erledigt.
 *  - Ziele, deren Zeit bisher Projektaufgaben verbraucht haben (goalId im Spiegel), werden „in der Fokuszeit“
 *    (inFocus): Ihre Aufgaben stehen in der Fokus-Liste, die Zeit entsteht in der Fokuszeit.
 *  - Gibt es solche Ziele oder offene Aufgaben mit Schätzung, wird die Fokuszeit angelegt: Summe der Wochenzeit dieser
 *    Ziele, sonst die Summe der offenen Schätzungen (2–10 h pro Woche, auf halbe Stunden gerundet).
 * Verlustfrei für alles andere (unbekannte Felder bleiben).
 */
export function migrateFocus(d: Raw): Raw {
  type O = Record<string, unknown>;
  const objs = (x: unknown) => arr<O>(x).filter(o => !!o && typeof o === 'object');
  const blocks = objs(d.blocks).flatMap(b => {
    const src = b.source as O | undefined;
    const done = b.status === 'done';
    if (src && (src.type === 'task' || src.type === 'project') && !done) return [];
    if (done || (b.projectTask === undefined && b.extra === undefined)) return [b];
    const c = { ...b };
    delete c.projectTask;
    delete c.extra;
    return [c];
  });
  const pts = objs(d.projectTasks);
  const linked = new Set(pts.filter(t => !t.done && typeof t.goalId === 'string').map(t => t.goalId as string));
  const goals = objs(d.goals).map(g => (linked.has(g.id as string) && g.kind !== 'daily' && !g.focusTime ? { ...g, inFocus: true } : g));
  const hasFocus = goals.some(g => g.focusTime);
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
  const fromGoals = goals.filter(g => g.inFocus).reduce((s, g) => s + (g.kind === 'hours' ? num(g.target) : num(g.target) * num(g.sessionMinutes) / 60), 0);
  const open = [...objs(d.tasks), ...pts].filter(t => !t.done).reduce((s, t) => s + Math.max(0, num(t.minutes)), 0) / 60;
  const hours = fromGoals > 0 ? fromGoals : open > 0 ? Math.min(10, Math.max(2, open)) : 0;
  if (!hasFocus && hours > 0) {
    goals.push({
      // feste id: migrieren zwei Geräte unabhängig, entsteht dieselbe Fokuszeit (Zusammenführung je id)
      id: FOCUS_GOAL_ID, title: FOCUS_DEFAULTS.title, kind: 'hours', target: Math.round(hours * 2) / 2, sessionMinutes: FOCUS_DEFAULTS.sessionMinutes,
      maxBlock: FOCUS_DEFAULTS.maxBlock, window: 'any', days: [...FOCUS_DEFAULTS.days], color: FOCUS_DEFAULTS.color, focusTime: true,
    });
  }
  return { ...d, blocks, goals };
}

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
  // „Verpasstes“: nur gültige Werte; fehlt bzw. unbekannt = Nachholen (wie vor der Einstellung)
  if (!MISSED_MODES.includes(settings.missedMode as MissedMode)) delete settings.missedMode;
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
    events: arr(d.events), places: normalizePlaces(d.places), goals: arr<Goal>(d.goals).map(normalizeGoal), tasks: arr(d.tasks), blocks: arr(d.blocks),
    absences: arr(d.absences), history: arr(d.history), external: arr(d.external),
    ...(d.projectTasks !== undefined ? { projectTasks: arr<NonNullable<Data['projectTasks']>[number]>(d.projectTasks) } : {}),
    ...(d.focusSessions !== undefined ? { focusSessions: arr<NonNullable<Data['focusSessions']>[number]>(d.focusSessions) } : {}),
    ...(d.focus !== undefined ? { focus: normalizeFocus(d.focus) } : {}),
    ...(d.pauses !== undefined ? { pauses: normalizePauses(d.pauses) } : {}),
  };
}

/** Ziel: „Fester Rhythmus“ absichern (siehe normalizeRhythm); sonst unverändert. */
function normalizeGoal(g: Goal): Goal {
  if (!g || typeof g !== 'object' || !('rhythm' in g)) return g;
  const r = normalizeRhythm((g as { rhythm?: unknown }).rhythm);
  if (r) return { ...g, rhythm: r };
  const c = { ...g };
  delete c.rhythm;
  return c;
}

/**
 * „Fester Rhythmus“ (Goal.rhythm): nur `on: true` gilt (sonst entfällt das Feld). Plätze nur mit Wochentag 0–6 und
 * Uhrzeit 0–1440 (Ende nach Beginn), ganzzahlig; fehlende bzw. doppelte ids werden ergänzt. `slots` fehlt = Wahl steht
 * aus. Neues optionales Feld ohne Versionswechsel: ältere App-Stände reichen es unverändert durch.
 */
export function normalizeRhythm(x: unknown): Rhythm | undefined {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return undefined;
  const o = x as Record<string, unknown>;
  if (o.on !== true) return undefined;
  const out = { ...o, on: true } as Rhythm & Record<string, unknown>;
  const int = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) && Math.round(v) >= lo && Math.round(v) <= hi ? Math.round(v) : null);
  if (Array.isArray(o.slots)) {
    const ids = new Set<string>();
    const slots: RhythmSlot[] = [];
    for (const raw of o.slots as unknown[]) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      const weekday = int(r.weekday, 0, 6), start = int(r.start, 0, 1440), end = int(r.end, 0, 1440);
      if (weekday === null || start === null || end === null || end <= start) continue;
      let id = typeof r.id === 'string' && r.id && r.id.length <= 64 ? r.id : `${weekday}-${start}`;
      while (ids.has(id)) id += '+';
      ids.add(id);
      slots.push({ id, weekday, start, end });
    }
    out.slots = slots;
  } else delete out.slots;
  if (typeof o.sig !== 'string') delete out.sig;
  return out;
}

/**
 * Pausen („Nur leeren“, siehe reset.ts): nur gültige Einträge (Art 'day'/'week', Datum 'YYYY-MM-DD'); die id ergibt
 * sich aus Art und Datum (zwei Geräte legen dieselbe Pause an), doppelte fallen weg. Neues optionales Feld ohne
 * Versionswechsel: ältere App-Stände reichen es unverändert durch (normalize übernimmt unbekannte Felder).
 */
export function normalizePauses(x: unknown): Pause[] {
  const out: Pause[] = [];
  for (const p of arr<Record<string, unknown>>(x)) {
    if (!p || typeof p !== 'object' || (p.kind !== 'day' && p.kind !== 'week') || typeof p.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)) continue;
    const id = `${p.kind}:${p.date}`;
    if (!out.some(o => o.id === id)) out.push({ id, kind: p.kind, date: p.date });
  }
  return out;
}

/** Fokus-Einstellungen: nur Listen aus Zeichenketten. */
function normalizeFocus(x: unknown): NonNullable<Data['focus']> {
  const o = x && typeof x === 'object' ? (x as Record<string, unknown>) : {};
  const strs = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === 'string'))] : undefined);
  const out: NonNullable<Data['focus']> = { ...(o as object) };
  const order = strs(o.order), ex = strs(o.excludedProjects);
  if (order) out.order = order; else delete out.order;
  if (ex) out.excludedProjects = ex; else delete out.excludedProjects;
  return out;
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
      { id: uid(), title: 'Projekt', kind: 'hours', target: 3, sessionMinutes: 90, window: 'any', days: [0, 1, 2, 3, 4, 5, 6], color: '#2f7de1', inFocus: true },
      { id: uid(), title: FOCUS_DEFAULTS.title, kind: 'hours', target: 5, sessionMinutes: 60, maxBlock: 180, window: 'any', days: [...FOCUS_DEFAULTS.days], color: FOCUS_DEFAULTS.color, focusTime: true },
      { id: uid(), title: 'Lesen', kind: 'sessions', target: 4, sessionMinutes: 30, window: 'evening', days: [0, 1, 2, 3, 4, 5, 6], color: '#2a9d6f' },
      { id: uid(), title: 'Meditieren', kind: 'daily', target: 7, sessionMinutes: 10, window: 'morning', days: [0, 1, 2, 3, 4, 5, 6], color: '#9b5de5' },
    ],
    tasks: [
      { id: uid(), title: 'Steuererklärung', minutes: 120, deadline: addDays(today, 4), priority: 1, done: false },
      { id: uid(), title: 'Einkaufen', minutes: 45, priority: 2, done: false },
    ],
  };
}
