/**
 * Projekte und Projektaufgaben im Client (Form wie in der API, siehe server/CLIENT_CONTRACT.md, „Projekte“).
 * Reine Funktionen: Standardwerte, Spalten, Sortierung (Board), Fortschritt.
 */

export interface Column { id: string; name: string; done: boolean }
export interface ItemPlaces { preferred: string[]; excluded: string[] }
export interface ChecklistEntry { id: string; text: string; done: boolean }

/** Gemeinsame Verwaltungsfelder einer Zeile vom Server. */
interface RowMeta {
  id: string;
  /** Version der letzten Änderung auf dem Server (0 = noch nie hochgeladen). */
  version: number;
  deleted?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface Project extends RowMeta {
  name: string;
  color: string | null;
  columns: Column[];
  /** Standard-Ziel (ID eines Wochenziels im Planer) für Aufgaben ohne eigenes Ziel; null = keins. */
  goalId: string | null;
  weeklyMinutes: number | null;
  remindersList: string | null;
  archived: boolean;
  sort: number;
}

export interface Item extends RowMeta {
  projectId: string;
  parentId: string | null;
  title: string;
  status: string;
  /** 0 keine, 1 niedrig, 2 mittel, 3 hoch */
  priority: number;
  due: string | null;
  dueTime: number | null;
  /** Minuten */
  estimate: number | null;
  noSchedule: boolean;
  tags: string[];
  notes: string;
  checklist: ChecklistEntry[];
  places: ItemPlaces;
  /**
   * Wochenziel (ID aus `planner.goals`), dessen Zeit die Aufgabe verbraucht. null/fehlt = wie Hauptaufgabe bzw.
   * Projekt (`Project.goalId`), '' = ausdrücklich kein Ziel. Siehe effectiveGoal() in adapter.ts.
   */
  goalId?: string | null;
  sort: number;
  /** nur lesen: verknüpfte Apple-Erinnerung */
  reminder?: { id: string; list: string | null } | null;
}

export type Entity = 'project' | 'item';
export type Row = Project | Item;

/** Beschreibbare Felder (alles andere setzt nur der Server). */
export const PROJECT_KEYS = ['name', 'color', 'columns', 'goalId', 'weeklyMinutes', 'remindersList', 'archived', 'sort'] as const;
export const ITEM_KEYS = ['projectId', 'parentId', 'title', 'status', 'priority', 'due', 'dueTime', 'estimate', 'noSchedule', 'tags', 'notes', 'checklist', 'places', 'goalId', 'sort'] as const;
export const WRITABLE: Record<Entity, readonly string[]> = { project: PROJECT_KEYS, item: ITEM_KEYS };

export const DEFAULT_COLUMNS: Column[] = [
  { id: 'ideas', name: 'Ideen', done: false },
  { id: 'todo', name: 'To do', done: false },
  { id: 'doing', name: 'In Arbeit', done: false },
  { id: 'done', name: 'Erledigt', done: true },
];

export const PRIORITY_LABEL = ['keine', 'niedrig', 'mittel', 'hoch'];

export const newProject = (id: string, p: Partial<Project> = {}): Project => ({
  id, version: 0, name: '', color: null, columns: DEFAULT_COLUMNS.map(c => ({ ...c })), goalId: null, weeklyMinutes: null,
  remindersList: null, archived: false, sort: 0, ...p,
});

export const newItem = (id: string, p: Partial<Item> & { projectId: string; title: string }): Item => ({
  id, version: 0, parentId: null, status: 'todo', priority: 0, due: null, dueTime: null, estimate: null, noSchedule: false,
  // goalId bleibt ungesetzt (= null, wie Projekt): so schicken neue Aufgaben das Feld nicht an ältere Server
  tags: [], notes: '', checklist: [], places: { preferred: [], excluded: [] }, sort: 0, ...p,
});

/** Standardspalte für neue Aufgaben: „todo“, sonst die erste nicht erledigte, sonst die erste (wie der Server). */
export function defaultColumn(cols: Column[]): string {
  return (cols.find(c => c.id === 'todo') ?? cols.find(c => !c.done) ?? cols[0]).id;
}
export const doneColumn = (cols: Column[]) => cols.find(c => c.done)?.id ?? null;

export const isDone = (p: Project | undefined, it: Item) => !!p && p.columns.some(c => c.done && c.id === it.status);

/** Neue, unbenutzte Spalten-ID (`^[A-Za-z0-9_-]{1,32}$`). */
export function newColumnId(cols: Column[], name: string): string {
  const base = (name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'spalte').slice(0, 24);
  let id = base, n = 2;
  while (cols.some(c => c.id === id)) id = `${base}-${n++}`;
  return id;
}

// ------------------------------------------------------------------ Sortierung

/** Sortierwert zwischen zwei Nachbarn (undefined = Rand). */
export function between(a: number | undefined, b: number | undefined): number {
  if (a === undefined && b === undefined) return 0;
  if (a === undefined) return b! - 1;
  if (b === undefined) return a + 1;
  return a === b ? a : (a + b) / 2;
}

export const bySort = <T extends { sort: number; id: string }>(a: T, b: T) => a.sort - b.sort || a.id.localeCompare(b.id);

/**
 * Board: Aufgabe `id` in Spalte `status` an Position `index` (unter den übrigen Karten dieser Spalte, ohne die
 * verschobene selbst) einsortieren. Liefert die zu ändernden Felder je Aufgabe (meist nur die verschobene:
 * `sort` als Mittelwert der Nachbarn, `status` bei Spaltenwechsel); bei gleichen Nachbarwerten wird die Spalte neu
 * durchnummeriert. Leer = nichts zu tun.
 */
export function moveTo(items: Item[], id: string, status: string, index: number): Record<string, Partial<Item>> {
  const it = items.find(x => x.id === id);
  if (!it) return {};
  const same = (x: Item) => x.status === status && x.parentId === it.parentId && x.projectId === it.projectId;
  const col = items.filter(x => same(x) && x.id !== id).sort(bySort);
  const i = Math.max(0, Math.min(index, col.length));
  if (it.status === status && items.filter(same).sort(bySort).findIndex(x => x.id === id) === i) return {};
  const prev = col[i - 1]?.sort, next = col[i]?.sort;
  const st = it.status !== status ? { status } : {};
  if (prev === undefined || next === undefined || prev < next) return { [id]: { ...st, sort: between(prev, next) } };
  // Gleichstand: neu durchnummerieren
  const order = [...col.slice(0, i), it, ...col.slice(i)];
  const out: Record<string, Partial<Item>> = {};
  order.forEach((x, k) => { if (x.id === id) out[id] = { ...st, sort: k + 1 }; else if (x.sort !== k + 1) out[x.id] = { sort: k + 1 }; });
  return out;
}

/** Spalte in der Liste verschieben (Index-basiert, liefert neue Liste). */
export function moveColumn(cols: Column[], from: number, to: number): Column[] {
  if (from === to || from < 0 || from >= cols.length) return cols;
  const out = [...cols];
  const [c] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(to, out.length)), 0, c);
  return out;
}

// ------------------------------------------------------------------ Filter / Sortierung (Tabelle)

export type SortKey = 'manual' | 'title' | 'due' | 'priority' | 'status' | 'estimate' | 'updated';
export type GroupKey = 'none' | 'status' | 'priority';

export interface ItemFilter {
  text?: string;
  status?: string;
  tag?: string;
  /** 'overdue' | 'week' | 'none' | 'any' */
  due?: 'overdue' | 'week' | 'none' | 'set' | '';
}

export function filterItems(items: Item[], f: ItemFilter, today: string, weekEnd: string): Item[] {
  const q = f.text?.trim().toLowerCase();
  return items.filter(it => {
    if (f.status && it.status !== f.status) return false;
    if (f.tag && !it.tags.includes(f.tag)) return false;
    if (f.due === 'overdue' && !(it.due && it.due < today)) return false;
    if (f.due === 'week' && !(it.due && it.due <= weekEnd)) return false;
    if (f.due === 'none' && it.due) return false;
    if (f.due === 'set' && !it.due) return false;
    if (q && !(it.title.toLowerCase().includes(q) || it.notes.toLowerCase().includes(q) || it.tags.some(t => t.toLowerCase().includes(q)))) return false;
    return true;
  });
}

export function sortItems(items: Item[], key: SortKey, cols: Column[], desc = false): Item[] {
  const colIdx = (s: string) => { const i = cols.findIndex(c => c.id === s); return i < 0 ? 99 : i; };
  const cmp: Record<SortKey, (a: Item, b: Item) => number> = {
    manual: bySort,
    title: (a, b) => a.title.localeCompare(b.title, 'de'),
    due: (a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || (a.dueTime ?? 1440) - (b.dueTime ?? 1440),
    priority: (a, b) => b.priority - a.priority,
    status: (a, b) => colIdx(a.status) - colIdx(b.status),
    estimate: (a, b) => (a.estimate ?? -1) - (b.estimate ?? -1),
    updated: (a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
  };
  const out = [...items].sort((a, b) => cmp[key](a, b) || bySort(a, b));
  return desc ? out.reverse() : out;
}

export function groupItems(items: Item[], key: GroupKey, cols: Column[]): { key: string; label: string; items: Item[] }[] {
  if (key === 'none') return [{ key: 'all', label: '', items }];
  if (key === 'status') {
    const known = cols.map(c => ({ key: c.id, label: c.name, items: items.filter(i => i.status === c.id) }));
    const other = items.filter(i => !cols.some(c => c.id === i.status));
    return [...known, ...(other.length ? [{ key: '?', label: 'Ohne Spalte', items: other }] : [])].filter(g => g.items.length);
  }
  return [3, 2, 1, 0].map(p => ({ key: String(p), label: `Priorität: ${PRIORITY_LABEL[p]}`, items: items.filter(i => i.priority === p) })).filter(g => g.items.length);
}

export const allTags = (items: Item[]) => [...new Set(items.flatMap(i => i.tags))].sort((a, b) => a.localeCompare(b, 'de'));
