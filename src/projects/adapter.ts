/**
 * Projektmanager → Planer: einplanbare Projektaufgaben werden als „virtuelle Aufgaben“ (ProjectTask) im
 * Planer-Dokument gespiegelt (`data.projectTasks`). Der Planer behandelt sie wie Aufgaben (Restzeit = Schätzung −
 * erledigte bzw. behaltene Blöcke, Deadline = Fälligkeit, Orte, Blocklänge), Blöcke verweisen mit
 * `source: { type: 'project', id: <Aufgaben-ID> }` darauf. Der Server liest nur das Planer-Dokument und bildet
 * daraus den Titel „Projekt: Aufgabe“ für Apple Kalender.
 *
 * Einplanbar: Schätzung > 0, nicht erledigt (nicht in der done-Spalte), nicht „nicht einplanen“, Projekt nicht
 * archiviert und – bei Hauptaufgaben mit geschätzten Unteraufgaben – nicht die Hauptaufgabe selbst (dann werden die
 * Unteraufgaben eingeplant, die Hauptaufgabe zeigt die Summe).
 * Aufgaben, die nicht (mehr) einplanbar sind, bleiben mit `done: true` im Spiegel, solange Blöcke auf sie verweisen
 * (sonst verlöre der Kalender erledigte Blöcke und ihren Titel).
 */
import type { Block, Data, ProjectTask, Task } from '../types';
import { isDone, Item, Project } from './model';

/** Item-Priorität (0–3, 3 = hoch) → Aufgaben-Priorität (1 = hoch … 3 = niedrig). */
export const taskPriority = (p: number): Task['priority'] => (p >= 3 ? 1 : p === 2 ? 2 : 3);

/** Standard-Blocklänge für Projektaufgaben (wie Aufgaben). */
export const PROJECT_CHUNK = 120;

const hex = (c: string | null | undefined) => (c && /^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : undefined);

/** Hat diese Hauptaufgabe Unteraufgaben mit Schätzung? Dann wird sie selbst nicht eingeplant. */
export function plannedViaSubtasks(it: Item, items: Item[]): boolean {
  return !it.parentId && items.some(s => s.parentId === it.id && (s.estimate ?? 0) > 0);
}

export function schedulable(it: Item, p: Project | undefined, items: Item[]): boolean {
  return !!p && !p.archived && !it.noSchedule && (it.estimate ?? 0) > 0 && !isDone(p, it) && !plannedViaSubtasks(it, items);
}

export function toProjectTask(it: Item, p: Project, done: boolean): ProjectTask {
  const t: ProjectTask = {
    id: it.id,
    projectId: p.id,
    project: p.name,
    title: it.title,
    minutes: Math.max(0, it.estimate ?? 0),
    priority: taskPriority(it.priority),
    done,
  };
  const c = hex(p.color);
  if (c) t.color = c;
  if (it.due) t.deadline = it.due;
  if (it.places?.preferred?.length) t.preferredPlaces = [...it.places.preferred];
  if (it.places?.excluded?.length) t.excludedPlaces = [...it.places.excluded];
  return t;
}

/**
 * Neuer Spiegel aus Projekten/Aufgaben und den Blöcken des Planers: einplanbare Aufgaben plus nicht einplanbare,
 * auf die noch Blöcke verweisen (done: true). Gelöschte Aufgaben fallen weg (ihre Blöcke verwirft der Planer).
 */
export function buildMirror(projects: Project[], items: Item[], blocks: Block[]): ProjectTask[] {
  const P = new Map(projects.map(p => [p.id, p]));
  const referenced = new Set(blocks.filter(b => b.source.type === 'project').map(b => b.source.id));
  const out: ProjectTask[] = [];
  for (const it of items) {
    const p = P.get(it.projectId);
    if (!p) continue;
    const ok = schedulable(it, p, items);
    if (ok || referenced.has(it.id)) out.push(toProjectTask(it, p, !ok));
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Planer-Daten mit aktuellem Spiegel (gleiches Objekt, wenn sich nichts ändert). Nur aufrufen, wenn der
 * Projektstand vollständig ist (`ready`), sonst würden Blöcke noch unbekannter Aufgaben verworfen.
 */
export function syncMirror(d: Data, projects: Project[], items: Item[]): Data {
  const next = buildMirror(projects, items, d.blocks);
  const cur = [...(d.projectTasks ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  if (same(cur, next)) return d;
  return { ...d, projectTasks: next };
}

// ------------------------------------------------------------------ Fortschritt

export interface ItemProgress {
  /** Schätzung (bei Hauptaufgaben mit geschätzten Unteraufgaben: deren Summe) */
  estimate: number;
  /** erledigte Blockminuten (inkl. archivierter Wochen) */
  done: number;
  /** geplante (zukünftige/laufende) Blockminuten */
  planned: number;
  /** noch nicht eingeplante Restzeit */
  unplanned: number;
  /** Schätzung erledigt (done ≥ estimate > 0) */
  complete: boolean;
}

/**
 * Fortschritt einer Aufgabe. Erledigte Minuten aus archivierten Wochen zählen über `history[].tasks[id]` mit.
 * Hauptaufgaben summieren ihre Unteraufgaben (Schätzung und Blöcke) zusätzlich zu eigenen Blöcken.
 */
export function itemProgress(it: Item, items: Item[], d: Pick<Data, 'blocks' | 'history'>): ItemProgress {
  const own = (x: Item) => {
    let done = 0, planned = 0;
    for (const b of d.blocks) {
      if (b.source.type !== 'project' || b.source.id !== x.id) continue;
      if (b.status === 'done') done += b.end - b.start;
      else if (b.status === 'planned') planned += b.end - b.start;
    }
    for (const w of d.history ?? []) done += w.tasks?.[x.id] ?? 0;
    return { done, planned };
  };
  const subs = it.parentId ? [] : items.filter(s => s.parentId === it.id);
  const viaSubs = plannedViaSubtasks(it, items);
  let estimate = viaSubs ? subs.reduce((s, x) => s + (x.estimate ?? 0), 0) : it.estimate ?? 0;
  const o = own(it);
  let done = o.done, planned = o.planned;
  for (const s of subs) { const x = own(s); done += x.done; planned += x.planned; }
  if (!viaSubs && !it.estimate) estimate = 0;
  const unplanned = Math.max(0, estimate - done - planned);
  return { estimate, done, planned, unplanned, complete: estimate > 0 && done >= estimate };
}

/** Summe der Schätzungen der Unteraufgaben (für die Anzeige an der Hauptaufgabe). */
export const subtaskEstimate = (it: Item, items: Item[]) => items.filter(s => s.parentId === it.id).reduce((s, x) => s + (x.estimate ?? 0), 0);

/** Erledigte Projekt-Minuten in einer Woche (für das Wochenziel eines Projekts). */
export function projectWeekMinutes(d: Pick<Data, 'blocks'>, ws: string, itemIds: Set<string>): { done: number; planned: number } {
  let done = 0, planned = 0;
  for (const b of d.blocks) {
    if (b.weekStart !== ws || b.source.type !== 'project' || !itemIds.has(b.source.id)) continue;
    if (b.status === 'done') done += b.end - b.start;
    else if (b.status === 'planned') planned += b.end - b.start;
  }
  return { done, planned };
}
