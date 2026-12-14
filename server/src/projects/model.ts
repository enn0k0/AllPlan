/**
 * Projekte und Aufgaben: Felder, Prüfung, Umwandlung Datenbankzeile ↔ API-Objekt.
 *
 * Jedes beschreibbare Feld hat eine Prüffunktion, die einen normalisierten Wert liefert oder einen Fehler wirft.
 * Normalisiert heißt: feste Schlüsselreihenfolge, getrimmte Texte usw. – damit „gleich“ per JSON-Vergleich geht.
 */

export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const COLUMN_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const LIMITS = {
  projects: 200,
  itemsPerProject: 2000,
  columns: 20,
  name: 200,
  columnName: 60,
  title: 500,
  notesBytes: 20_000,
  tags: 20,
  tag: 40,
  checklist: 100,
  checklistText: 300,
  places: 20,
  opsPerBatch: 200,
  batchBytes: 512_000,
  listName: 200,
} as const;

export class ValidationError extends Error {}

const err = (msg: string): never => { throw new ValidationError(msg); };

export interface Column { id: string; name: string; done: boolean }
export interface Places { preferred: string[]; excluded: string[] }
export interface ChecklistEntry { id: string; text: string; done: boolean }

export const DEFAULT_COLUMNS: Column[] = [
  { id: 'ideas', name: 'Ideen', done: false },
  { id: 'todo', name: 'To do', done: false },
  { id: 'doing', name: 'In Arbeit', done: false },
  { id: 'done', name: 'Erledigt', done: true },
];

// ------------------------------------------------------------------------------------------ Prüfer

const text = (max: number, opts: { min?: number; trim?: boolean } = {}) => (v: unknown, key: string): string => {
  if (typeof v !== 'string') return err(`${key} muss Text sein.`);
  const s = opts.trim === false ? v : v.trim();
  if (s.length < (opts.min ?? 0)) return err(`${key} darf nicht leer sein.`);
  if (s.length > max) return err(`${key} ist zu lang (höchstens ${max} Zeichen).`);
  // Steuerzeichen außer Tab/Zeilenumbruch ablehnen
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) return err(`${key} enthält Steuerzeichen.`);
  return s;
};

const nullable = <T>(f: (v: unknown, key: string) => T) => (v: unknown, key: string): T | null =>
  v === null ? null : f(v, key);

const int = (min: number, max: number) => (v: unknown, key: string): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) return err(`${key} muss eine ganze Zahl von ${min} bis ${max} sein.`);
  return v;
};

const bool = (v: unknown, key: string): boolean => (typeof v === 'boolean' ? v : err(`${key} muss true oder false sein.`));

const finite = (v: unknown, key: string): number =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e15 ? v : err(`${key} muss eine Zahl sein.`);

const id = (v: unknown, key: string): string => (typeof v === 'string' && ID_RE.test(v) ? v : err(`${key} ist keine gültige ID.`));

export function isValidDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && y >= 1970 && y <= 2200;
}

const date = (v: unknown, key: string): string =>
  typeof v === 'string' && isValidDate(v) ? v : err(`${key} muss ein Datum im Format JJJJ-MM-TT sein.`);

/**
 * Verweis auf ein Ziel im Planer-Dokument (`planner.goals[].id`): Text bis 64 Zeichen ohne Steuerzeichen; '' = „kein
 * Ziel“. Existenz wird nicht geprüft (die Ziele liegen im Planer-Dokument; die App ignoriert unbekannte IDs).
 */
const goalRef = text(64);

const color = (v: unknown, key: string): string =>
  typeof v === 'string' && COLOR_RE.test(v) ? v.toLowerCase() : err(`${key} muss eine Farbe wie #3366ff sein.`);

function columns(v: unknown, key: string): Column[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > LIMITS.columns) return err(`${key} muss 1 bis ${LIMITS.columns} Spalten enthalten.`);
  const seen = new Set<string>();
  const out = v.map((c, i): Column => {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return err(`${key}[${i}] muss ein Objekt sein.`);
    const o = c as Record<string, unknown>;
    if (typeof o.id !== 'string' || !COLUMN_ID_RE.test(o.id)) return err(`${key}[${i}].id ist ungültig.`);
    if (seen.has(o.id)) return err(`${key}: Spalten-ID ${o.id} doppelt.`);
    seen.add(o.id);
    const done = o.done === undefined ? false : bool(o.done, `${key}[${i}].done`);
    return { id: o.id, name: text(LIMITS.columnName, { min: 1 })(o.name, `${key}[${i}].name`), done };
  });
  if (out.filter(c => c.done).length !== 1) return err(`${key}: genau eine Spalte muss done = true haben.`);
  return out;
}

function stringList(max: number, itemMax: number, check: (s: string) => boolean = () => true) {
  return (v: unknown, key: string): string[] => {
    if (!Array.isArray(v) || v.length > max) return err(`${key} muss eine Liste mit höchstens ${max} Einträgen sein.`);
    const out: string[] = [];
    for (const x of v) {
      const s = text(itemMax, { min: 1 })(x, key);
      if (!check(s)) return err(`${key} enthält einen ungültigen Eintrag.`);
      if (!out.includes(s)) out.push(s);
    }
    return out;
  };
}

function checklist(v: unknown, key: string): ChecklistEntry[] {
  if (!Array.isArray(v) || v.length > LIMITS.checklist) return err(`${key} muss eine Liste mit höchstens ${LIMITS.checklist} Einträgen sein.`);
  const seen = new Set<string>();
  return v.map((c, i): ChecklistEntry => {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return err(`${key}[${i}] muss ein Objekt sein.`);
    const o = c as Record<string, unknown>;
    const cid = id(o.id, `${key}[${i}].id`);
    if (seen.has(cid)) return err(`${key}: ID ${cid} doppelt.`);
    seen.add(cid);
    return { id: cid, text: text(LIMITS.checklistText, { min: 1 })(o.text, `${key}[${i}].text`), done: o.done === undefined ? false : bool(o.done, `${key}[${i}].done`) };
  });
}

function places(v: unknown, key: string): Places {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return err(`${key} muss ein Objekt {preferred, excluded} sein.`);
  const o = v as Record<string, unknown>;
  const list = stringList(LIMITS.places, 64, s => ID_RE.test(s));
  return { preferred: list(o.preferred ?? [], `${key}.preferred`), excluded: list(o.excluded ?? [], `${key}.excluded`) };
}

function notes(v: unknown, key: string): string {
  const s = text(LIMITS.notesBytes, { trim: false })(v, key);
  if (new TextEncoder().encode(s).byteLength > LIMITS.notesBytes) return err(`${key} ist zu groß (höchstens ${LIMITS.notesBytes} Bytes).`);
  return s;
}

// ------------------------------------------------------------------------------------------ Felder

export type Kind = 'text' | 'int' | 'real' | 'bool' | 'json';

export interface Field {
  /** Name im API-Objekt (camelCase) */
  key: string;
  /** Spalte in der Datenbank */
  col: string;
  kind: Kind;
  check: (v: unknown, key: string) => unknown;
  def: () => unknown;
}

const f = (key: string, col: string, kind: Kind, check: Field['check'], def: unknown): Field =>
  ({ key, col, kind, check, def: () => structuredClone(def) });

export const PROJECT_FIELDS: Field[] = [
  f('name', 'name', 'text', text(LIMITS.name, { min: 1 }), ''),
  f('color', 'color', 'text', nullable(color), null),
  f('columns', 'columns', 'json', columns, DEFAULT_COLUMNS),
  // Standard-Ziel für die Aufgaben des Projekts (Aufgaben ohne eigenes goalId erben es)
  f('goalId', 'goal_id', 'text', nullable(goalRef), null),
  f('weeklyMinutes', 'weekly_minutes', 'int', nullable(int(0, 10_080)), null),
  f('remindersList', 'reminders_list', 'text', nullable(text(LIMITS.listName, { min: 1 })), null),
  f('archived', 'archived', 'bool', bool, false),
  f('sort', 'sort', 'real', finite, 0),
];

export const ITEM_FIELDS: Field[] = [
  f('projectId', 'project_id', 'text', id, ''),
  f('parentId', 'parent_id', 'text', nullable(id), null),
  f('title', 'title', 'text', text(LIMITS.title, { min: 1 }), ''),
  f('status', 'status', 'text', (v, k) => (typeof v === 'string' && COLUMN_ID_RE.test(v) ? v : err(`${k} ist keine gültige Spalten-ID.`)), ''),
  f('priority', 'priority', 'int', int(0, 3), 0),
  f('due', 'due', 'text', nullable(date), null),
  f('dueTime', 'due_time', 'int', nullable(int(0, 1439)), null),
  f('estimate', 'estimate', 'int', nullable(int(0, 100_000)), null),
  f('noSchedule', 'no_schedule', 'bool', bool, false),
  f('tags', 'tags', 'json', stringList(LIMITS.tags, LIMITS.tag), []),
  f('notes', 'notes', 'text', notes, ''),
  f('checklist', 'checklist', 'json', checklist, []),
  f('places', 'places', 'json', places, { preferred: [], excluded: [] }),
  // Wochenziel, dessen Zeit die Aufgabe verbraucht: null = wie Hauptaufgabe/Projekt, '' = ausdrücklich keins
  f('goalId', 'goal_id', 'text', nullable(goalRef), null),
  f('sort', 'sort', 'real', finite, 0),
];

export type Entity = 'project' | 'item';
export const FIELDS: Record<Entity, Field[]> = { project: PROJECT_FIELDS, item: ITEM_FIELDS };
export const TABLE: Record<Entity, string> = { project: 'projects', item: 'items' };

/** Serverseitige Spalten, die nicht über `set` geändert werden können. */
export const ITEM_SERVER_COLS = ['reminder_id', 'reminder_list', 'reminder_sync'] as const;

/** Änderungsnummer + Zeitpunkt (ms) der letzten Änderung eines Feldes. PENDING = in dieser Anfrage geändert. */
export type FieldMeta = Record<string, [number, number]>;
export const PENDING = -1;

/** Datensatz im Speicher: API-Felder + Verwaltungsfelder. */
export interface Rec {
  id: string;
  version: number;
  deleted: boolean;
  createdAt: number;
  updatedAt: number;
  meta: FieldMeta;
  /** nur Aufgaben: Apple-Erinnerung */
  reminderId?: string | null;
  reminderList?: string | null;
  reminderSync?: ReminderSnapshot | null;
  [key: string]: unknown;
}

/** Zuletzt abgeglichener Stand einer Erinnerung (für den Drei-Wege-Vergleich). */
export interface ReminderSnapshot {
  title: string;
  due: string | null;
  dueTime: number | null;
  notes: string;
  priority: number;
  completed: boolean;
  list: string;
  /** Änderungsnummer der Aufgabe nach dem letzten Abgleich */
  seq: number;
  /** Erinnerung angelegt durch AllPlan, aber noch nicht bestätigt (ms) */
  offeredAt?: number;
}

/** Prüft ein `set`-Objekt (nur bekannte, beschreibbare Felder). */
export function validateSet(entity: Entity, set: unknown): Record<string, unknown> {
  if (!set || typeof set !== 'object' || Array.isArray(set)) return err('set muss ein Objekt sein.');
  const out: Record<string, unknown> = {};
  const fields = FIELDS[entity];
  for (const [k, v] of Object.entries(set as Record<string, unknown>)) {
    const fd = fields.find(x => x.key === k);
    if (!fd) return err(`Unbekanntes oder nicht änderbares Feld: ${k.slice(0, 40)}`);
    out[k] = fd.check(v, k);
  }
  return out;
}

// ------------------------------------------------------------------------------------------ Zeilen

const decode = (kind: Kind, v: unknown): unknown => {
  if (v === null || v === undefined) return null;
  switch (kind) {
    case 'json': return JSON.parse(String(v));
    case 'bool': return Number(v) === 1;
    case 'int': case 'real': return Number(v);
    default: return String(v);
  }
};

export const encode = (kind: Kind, v: unknown): string | number | null => {
  if (v === null || v === undefined) return null;
  switch (kind) {
    case 'json': return JSON.stringify(v);
    case 'bool': return v ? 1 : 0;
    case 'int': case 'real': return Number(v);
    default: return String(v);
  }
};

export function fromRow(entity: Entity, row: Record<string, unknown>): Rec {
  const rec: Rec = {
    id: String(row.id),
    version: Number(row.version),
    deleted: Number(row.deleted) === 1,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    meta: row.meta ? (JSON.parse(String(row.meta)) as FieldMeta) : {},
  };
  for (const fd of FIELDS[entity]) rec[fd.key] = decode(fd.kind, row[fd.col]);
  if (entity === 'item') {
    rec.reminderId = (row.reminder_id as string | null) ?? null;
    rec.reminderList = (row.reminder_list as string | null) ?? null;
    rec.reminderSync = row.reminder_sync ? (JSON.parse(String(row.reminder_sync)) as ReminderSnapshot) : null;
  }
  return rec;
}

/** Spalten und Werte für das Schreiben einer Zeile. */
export function toRow(entity: Entity, rec: Rec): Record<string, string | number | null> {
  const row: Record<string, string | number | null> = {
    id: rec.id,
    version: rec.version,
    deleted: rec.deleted ? 1 : 0,
    created_at: rec.createdAt,
    updated_at: rec.updatedAt,
    meta: JSON.stringify(rec.meta),
  };
  for (const fd of FIELDS[entity]) row[fd.col] = encode(fd.kind, rec[fd.key]);
  if (entity === 'item') {
    row.reminder_id = rec.reminderId ?? null;
    row.reminder_list = rec.reminderList ?? null;
    row.reminder_sync = rec.reminderSync ? JSON.stringify(rec.reminderSync) : null;
  }
  return row;
}

/** Öffentliche Form (API): ohne interne Metadaten, Zeitpunkte als ISO-Text. */
export function toApi(entity: Entity, rec: Rec): Record<string, unknown> {
  const out: Record<string, unknown> = { id: rec.id };
  if (rec.deleted) {
    // Grabstein: nur das Nötigste (bei Aufgaben auch projectId, damit der Client zuordnen kann)
    if (entity === 'item') out.projectId = rec.projectId;
    return { ...out, deleted: true, version: rec.version, updatedAt: new Date(rec.updatedAt).toISOString() };
  }
  for (const fd of FIELDS[entity]) out[fd.key] = rec[fd.key];
  if (entity === 'item') out.reminder = rec.reminderId ? { id: rec.reminderId, list: rec.reminderList ?? null } : null;
  out.version = rec.version;
  out.deleted = false;
  out.createdAt = new Date(rec.createdAt).toISOString();
  out.updatedAt = new Date(rec.updatedAt).toISOString();
  return out;
}

export const newRec = (entity: Entity, recId: string, now: number): Rec => {
  const rec: Rec = { id: recId, version: 0, deleted: false, createdAt: now, updatedAt: now, meta: {} };
  for (const fd of FIELDS[entity]) rec[fd.key] = fd.def();
  if (entity === 'item') { rec.reminderId = null; rec.reminderList = null; rec.reminderSync = null; }
  return rec;
};

export const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Standardspalte für neue/umgezogene Aufgaben: „todo“, sonst die erste nicht erledigte, sonst die erste. */
export function defaultColumn(cols: Column[]): string {
  return (cols.find(c => c.id === 'todo') ?? cols.find(c => !c.done) ?? cols[0]).id;
}

export const doneColumn = (cols: Column[]) => cols.find(c => c.done)?.id ?? null;

export const newId = () => crypto.randomUUID();
