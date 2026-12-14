import { effectiveTarget, goalProgress } from './scheduler';
import { addDays, weekStartOf } from './time';
import { Data, WeekSummary } from './types';

/** So viele Wochen vor der aktuellen bleiben als einzelne Blöcke erhalten; ältere werden zusammengefasst. */
export const KEEP_WEEKS = 8;

/** Montag der ältesten Woche, deren Blöcke noch erhalten bleiben. */
export const archiveCutoff = (today: string) => addDays(weekStartOf(today), -7 * KEEP_WEEKS);

const round = (x: number) => Math.round(x * 1e6) / 1e6;

/**
 * Fasst die Blöcke der Woche ws zusammen (ohne sie zu entfernen). Ziele: nur Ziele, die es noch gibt und die in der
 * Woche Blöcke haben; Ziel = effectiveTarget (inkl. Abwesenheiten/Übertrag). Aufgaben: erledigte Minuten
 * (auch von gelöschten Aufgaben).
 */
export function summarizeWeek(data: Data, ws: string): WeekSummary {
  const wb = data.blocks.filter(b => b.weekStart === ws);
  const goals: WeekSummary['goals'] = {};
  for (const g of data.goals) {
    const mine = wb.filter(b => b.source.type === 'goal' && b.source.id === g.id);
    if (!mine.length) continue;
    const target = effectiveTarget(data, g, ws);
    const minutes = mine.filter(b => b.status === 'done').reduce((s, b) => s + b.end - b.start, 0);
    goals[g.id] = { done: round(goalProgress(g, mine, target).done), target, minutes };
  }
  const tasks: WeekSummary['tasks'] = {};
  for (const b of wb) {
    if (b.status !== 'done') continue;
    if (b.source.type === 'task' || b.source.type === 'project') tasks[b.source.id] = (tasks[b.source.id] ?? 0) + b.end - b.start;
    // Zielblock, der an einer Projektaufgabe gearbeitet hat: zählt für das Ziel (oben) und für die Aufgabe
    else if (b.projectTask) tasks[b.projectTask] = (tasks[b.projectTask] ?? 0) + b.end - b.start;
  }
  const counted = wb.filter(b => b.status === 'done').map(b => b.id).sort();
  return { weekStart: ws, goals, tasks, ...(counted.length ? { counted } : {}) };
}

/** Addiert eine Zusammenfassung neu hinzugekommener Blöcke zu einer bereits vorhandenen derselben Woche. */
function mergeSummary(a: WeekSummary, b: WeekSummary): WeekSummary {
  const goals = { ...a.goals };
  for (const [id, g] of Object.entries(b.goals)) {
    const o = goals[id];
    goals[id] = o ? { done: round(o.done + g.done), target: o.target, minutes: o.minutes + g.minutes } : g;
  }
  const tasks = { ...a.tasks };
  for (const [id, m] of Object.entries(b.tasks)) tasks[id] = (tasks[id] ?? 0) + m;
  const counted = [...new Set([...(a.counted ?? []), ...(b.counted ?? [])])].sort();
  return { weekStart: a.weekStart, goals, tasks, ...(counted.length ? { counted } : {}) };
}

/**
 * Verlauf klein halten: Blöcke aus Wochen vor archiveCutoff(today) werden je Woche zu data.history zusammengefasst
 * und entfernt. Ältere Wochen zuerst (der Übertrag einer Woche braucht das Ergebnis der Vorwoche).
 * Deterministisch und idempotent: Ohne alte Blöcke wird `data` unverändert (gleiches Objekt) zurückgegeben.
 */
export function archiveOld(data: Data, today: string): Data {
  const cutoff = archiveCutoff(today);
  const weeks = [...new Set(data.blocks.filter(b => b.weekStart < cutoff).map(b => b.weekStart))].sort();
  if (!weeks.length) return data;
  let d = data;
  for (const ws of weeks) {
    const sum = summarizeWeek(d, ws);
    const history = d.history ?? [];
    const old = history.find(w => w.weekStart === ws);
    // Schon archivierte Woche (z. B. Blöcke kamen per Sync zurück): nur erledigte Blöcke addieren, die noch nicht
    // gezählt wurden – sonst würden erledigte Stunden doppelt gezählt.
    let next = [...history, sum];
    if (old) {
      const seen = new Set(old.counted ?? []);
      const fresh = d.blocks.filter(b => b.weekStart === ws && b.status === 'done' && !seen.has(b.id));
      next = fresh.length ? history.map(w => (w === old ? mergeSummary(old, summarizeWeek({ ...d, blocks: fresh }, ws)) : w)) : history;
    }
    d = { ...d, history: next.sort((a, b) => a.weekStart.localeCompare(b.weekStart)), blocks: d.blocks.filter(b => b.weekStart !== ws) };
  }
  return d;
}
