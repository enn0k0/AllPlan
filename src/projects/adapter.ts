/**
 * Projektmanager → Planer: offene Projektaufgaben werden als ProjectTask im Planer-Dokument gespiegelt
 * (`data.projectTasks`). Sie stehen in der Fokus-Liste (siehe focus.ts) und werden in der gemeinsamen Fokuszeit
 * erledigt – feste Kalenderblöcke für Projektaufgaben gibt es seit v4 nicht mehr. Der Server liest nur das
 * Planer-Dokument (Titel „Projekt: Aufgabe“ für Notizen am Fokusblock und alte Blöcke).
 *
 * In der Fokuszeit: nicht erledigt (nicht in der done-Spalte), nicht „nicht in Fokuszeit“ (`noSchedule`), Projekt
 * nicht archiviert und – bei Hauptaufgaben mit offenen Unteraufgaben – nicht die Hauptaufgabe selbst (dann stehen die
 * Unteraufgaben in der Liste). Eine Schätzung ist nicht nötig (sie hilft beim Vorschlag der Dauer und bei Fristen).
 * Aufgaben, die nicht (mehr) in der Fokuszeit sind, bleiben mit `done: true` im Spiegel, solange alte Blöcke oder
 * Fokus-Einheiten auf sie verweisen (sonst verlören Kalender und Verlauf ihren Titel).
 *
 * Ziele: `goalId` (eigenes, sonst das der Hauptaufgabe bzw. das Standard-Ziel des Projekts; '' = ausdrücklich keins)
 * sagt nur noch, für welches Wochenziel die Zeit zählt. `weekly` = Wochenstunden des Projekts (Ausgleich in der
 * Fokus-Liste).
 */
import type { Block, Data, FocusSession, ProjectTask, Task } from '../types';
import { isDone, Item, Project } from './model';
import { addDays } from '../time';

/** Item-Priorität (0–3, 3 = hoch) → Aufgaben-Priorität (1 = hoch … 3 = niedrig). */
export const taskPriority = (p: number): Task['priority'] => (p >= 3 ? 1 : p === 2 ? 2 : 3);

const hex = (c: string | null | undefined) => (c && /^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : undefined);

/** Hat diese Hauptaufgabe Unteraufgaben mit Schätzung? Dann zeigt sie deren Summe als Schätzung. */
export function plannedViaSubtasks(it: Item, items: Item[]): boolean {
  return !it.parentId && items.some(s => s.parentId === it.id && (s.estimate ?? 0) > 0);
}

/** Steht die Aufgabe in der Fokus-Liste? (siehe Kopfkommentar) */
export function inFocus(it: Item, p: Project | undefined, items: Item[]): boolean {
  if (!p || p.archived || it.noSchedule || isDone(p, it)) return false;
  return it.parentId ? true : !items.some(s => s.parentId === it.id && !isDone(p, s) && !s.noSchedule);
}

/**
 * Ziel einer Aufgabe (ID oder null): eigenes `goalId` ('' = ausdrücklich keins), sonst das der Hauptaufgabe, sonst
 * das Standard-Ziel des Projekts.
 */
export function effectiveGoal(it: Item, items: Item[], p: Project | undefined): string | null {
  if (it.goalId != null) return it.goalId || null;
  const parent = it.parentId ? items.find(x => x.id === it.parentId) : undefined;
  if (parent && parent.goalId != null) return parent.goalId || null;
  return p?.goalId || null;
}

export function toProjectTask(it: Item, p: Project, done: boolean, goalId?: string | null): ProjectTask {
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
  if (goalId) t.goalId = goalId;
  if (it.sort) t.order = it.sort;
  if (p.weeklyMinutes && p.weeklyMinutes > 0) t.weekly = p.weeklyMinutes;
  return t;
}

/**
 * Neuer Spiegel aus Projekten/Aufgaben, den Blöcken und Fokus-Einheiten des Planers: Aufgaben in der Fokuszeit plus
 * andere, auf die noch Blöcke oder Einheiten verweisen (done: true). Gelöschte Aufgaben fallen weg.
 */
export function buildMirror(projects: Project[], items: Item[], blocks: Block[], goalIds?: Set<string>, sessions: FocusSession[] = []): ProjectTask[] {
  const P = new Map(projects.map(p => [p.id, p]));
  const referenced = new Set([
    ...blocks.flatMap(b => (b.source.type === 'project' ? [b.source.id] : b.projectTask ? [b.projectTask] : [])),
    ...sessions.flatMap(s => (s.ref.type === 'project' ? [s.ref.id] : [])),
  ]);
  const out: ProjectTask[] = [];
  for (const it of items) {
    const p = P.get(it.projectId);
    if (!p) continue;
    const ok = inFocus(it, p, items);
    const g = effectiveGoal(it, items, p);
    if (ok || referenced.has(it.id)) out.push(toProjectTask(it, p, !ok, g && (!goalIds || goalIds.has(g)) ? g : null));
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Planer-Daten mit aktuellem Spiegel (gleiches Objekt, wenn sich nichts ändert). Nur aufrufen, wenn der
 * Projektstand vollständig ist (`ready`), sonst würden Blöcke noch unbekannter Aufgaben verworfen.
 */
export function syncMirror(d: Data, projects: Project[], items: Item[]): Data {
  const next = buildMirror(projects, items, d.blocks, new Set(d.goals.map(g => g.id)), d.focusSessions);
  const cur = [...(d.projectTasks ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  if (same(cur, next)) return d;
  return { ...d, projectTasks: next };
}

// ------------------------------------------------------------------ Fortschritt

export interface ItemProgress {
  /** Schätzung (bei Hauptaufgaben mit geschätzten Unteraufgaben: deren Summe) */
  estimate: number;
  /** geleistete Minuten: Fokus-Einheiten, alte erledigte Blöcke, archivierte Wochen */
  done: number;
  /** geplante Minuten (nur noch alte, fest geplante Blöcke; normalerweise 0) */
  planned: number;
  /** Restzeit (Schätzung − geleistet) */
  unplanned: number;
  /** Schätzung erledigt (done ≥ estimate > 0) */
  complete: boolean;
}

/**
 * Fortschritt einer Aufgabe. Erledigte Minuten aus archivierten Wochen zählen über `history[].tasks[id]` mit.
 * Hauptaufgaben summieren ihre Unteraufgaben zusätzlich zu eigener Zeit.
 */
export function itemProgress(it: Item, items: Item[], d: Pick<Data, 'blocks' | 'history'> & Partial<Pick<Data, 'focusSessions'>>): ItemProgress {
  const own = (x: Item) => {
    let done = 0, planned = 0;
    for (const b of d.blocks) {
      if (!(b.source.type === 'project' ? b.source.id === x.id : b.source.type === 'goal' && b.projectTask === x.id)) continue;
      if (b.status === 'done') done += b.end - b.start;
      else if (b.status === 'planned') planned += b.end - b.start;
    }
    for (const w of d.history ?? []) done += w.tasks?.[x.id] ?? 0;
    for (const f of d.focusSessions ?? []) if (f.ref.type === 'project' && f.ref.id === x.id && f.end != null) done += Math.max(0, f.end - f.start);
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

/** Erledigte Projekt-Minuten in einer Woche (für die Wochenstunden eines Projekts): Fokus-Einheiten und alte Blöcke. */
export function projectWeekMinutes(d: Pick<Data, 'blocks'> & Partial<Pick<Data, 'focusSessions'>>, ws: string, itemIds: Set<string>): { done: number; planned: number } {
  let done = 0, planned = 0;
  const end = addDays(ws, 6);
  for (const f of d.focusSessions ?? [])
    if (f.ref.type === 'project' && itemIds.has(f.ref.id) && f.date >= ws && f.date <= end && f.end != null) done += Math.max(0, f.end - f.start);
  for (const b of d.blocks) {
    const id = b.source.type === 'project' ? b.source.id : b.source.type === 'goal' ? b.projectTask : undefined;
    if (b.weekStart !== ws || !id || !itemIds.has(id)) continue;
    if (b.status === 'done') done += b.end - b.start;
    else if (b.status === 'planned') planned += b.end - b.start;
  }
  return { done, planned };
}
