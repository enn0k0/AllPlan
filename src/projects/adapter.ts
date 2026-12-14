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
 *
 * Ziele: Eine Aufgabe kann einem Wochenziel des Planers zugeordnet sein (`goalId` der Aufgabe; null = wie die
 * Hauptaufgabe bzw. das Standard-Ziel des Projekts `project.goalId`; '' = ausdrücklich kein Ziel). Der Spiegel trägt
 * das aufgelöste Ziel (`goalId`); solche Aufgaben verbrauchen die Zeit des Ziels (siehe fillGoals in scheduler.ts)
 * und sind auch ohne Schätzung einplanbar (`minutes: 0`: sie nehmen Zielzeit, bis sie erledigt sind).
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

/**
 * Verbraucht die Aufgabe Zeit ihres Ziels? Wie schedulable, aber auch ohne Schätzung – außer sie wird schon anders
 * vertreten: Hauptaufgabe ohne Schätzung mit offenen Unteraufgaben (dann diese) bzw. Unteraufgabe ohne Schätzung,
 * deren Hauptaufgabe eine Schätzung hat (dann die Hauptaufgabe). `goalIds`: bekannte Ziele (fehlt = alle).
 */
export function goalSchedulable(it: Item, p: Project | undefined, items: Item[], goalIds?: Set<string>): boolean {
  const g = effectiveGoal(it, items, p);
  if (!g || (goalIds && !goalIds.has(g)) || !p || p.archived || it.noSchedule || isDone(p, it) || plannedViaSubtasks(it, items)) return false;
  if ((it.estimate ?? 0) > 0) return true;
  if (!it.parentId) return !items.some(s => s.parentId === it.id && !isDone(p, s));
  return !((items.find(x => x.id === it.parentId)?.estimate ?? 0) > 0);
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
  return t;
}

/**
 * Neuer Spiegel aus Projekten/Aufgaben und den Blöcken des Planers: einplanbare Aufgaben plus nicht einplanbare,
 * auf die noch Blöcke verweisen (done: true). Gelöschte Aufgaben fallen weg (ihre Blöcke verwirft der Planer).
 */
export function buildMirror(projects: Project[], items: Item[], blocks: Block[], goalIds?: Set<string>): ProjectTask[] {
  const P = new Map(projects.map(p => [p.id, p]));
  const referenced = new Set(blocks.flatMap(b => (b.source.type === 'project' ? [b.source.id] : b.projectTask ? [b.projectTask] : [])));
  const out: ProjectTask[] = [];
  for (const it of items) {
    const p = P.get(it.projectId);
    if (!p) continue;
    const viaGoal = goalSchedulable(it, p, items, goalIds);
    const ok = viaGoal || schedulable(it, p, items);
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
  const next = buildMirror(projects, items, d.blocks, new Set(d.goals.map(g => g.id)));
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
      if (!(b.source.type === 'project' ? b.source.id === x.id : b.source.type === 'goal' && b.projectTask === x.id)) continue;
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
    const id = b.source.type === 'project' ? b.source.id : b.source.type === 'goal' ? b.projectTask : undefined;
    if (b.weekStart !== ws || !id || !itemIds.has(id)) continue;
    if (b.status === 'done') done += b.end - b.start;
    else if (b.status === 'planned') planned += b.end - b.start;
  }
  return { done, planned };
}
