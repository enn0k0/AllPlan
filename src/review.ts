import { goalProgress } from './scheduler';
import { addDays, fmtDuration } from './time';
import { Block, Data, Goal } from './types';

/** Wochenrückblick für ein Ziel (bezogen auf die Vorwoche). */
export interface GoalReview {
  goal: Goal;
  /** Erreicht in der Vorwoche (Einheiten bzw. Stunden, nur erledigte Blöcke). */
  done: number;
  target: number;
  met: boolean;
  /** Ob das Ziel in der Vorwoche überhaupt Blöcke hatte. */
  hasData: boolean;
  /** Wochen in Folge voll erreicht, rückwärts ab der Vorwoche. */
  streak: number;
}

export type Suggestion =
  | { kind: 'reduce'; goalId: string; to: number; text: string }
  | { kind: 'praise'; goalId: string; text: string };

const EPS = 1e-6;
/** Wie weit maximal zurückgeschaut wird. */
const MAX_WEEKS = 104;

const goalBlocks = (blocks: Block[], g: Goal, ws: string) =>
  blocks.filter(b => b.weekStart === ws && b.source.type === 'goal' && b.source.id === g.id);

/** Ergebnis einer Woche für ein Ziel; null, wenn das Ziel in dieser Woche keine Blöcke hatte. */
export function weekResult(g: Goal, blocks: Block[], ws: string): { done: number; met: boolean } | null {
  const wb = goalBlocks(blocks, g, ws);
  if (!wb.length) return null;
  const { done, target } = goalProgress(g, wb);
  return { done, met: done + EPS >= target };
}

/** Folge der Wochenergebnisse rückwärts ab `fromWs`, bis zur ersten Woche ohne Blöcke. */
function history(g: Goal, blocks: Block[], fromWs: string) {
  const out: { done: number; met: boolean }[] = [];
  for (let i = 0, ws = fromWs; i < MAX_WEEKS; i++, ws = addDays(ws, -7)) {
    const r = weekResult(g, blocks, ws);
    if (!r) break;
    out.push(r);
  }
  return out;
}

/** Wie viele Wochen in Folge (rückwärts ab `fromWs`) das Ziel voll erreicht wurde. Wochen ohne Blöcke beenden die Serie. */
export function goalStreak(g: Goal, blocks: Block[], fromWs: string) {
  let n = 0;
  for (const r of history(g, blocks, fromWs)) {
    if (!r.met) break;
    n++;
  }
  return n;
}

/** Rückblick auf die Woche vor `currentWs` für alle Ziele. */
export function reviewGoals(data: Data, currentWs: string): GoalReview[] {
  const prev = addDays(currentWs, -7);
  return data.goals.map(goal => {
    const r = weekResult(goal, data.blocks, prev);
    return {
      goal,
      done: r?.done ?? 0,
      target: goal.target,
      met: !!r?.met,
      hasData: !!r,
      streak: goalStreak(goal, data.blocks, prev),
    };
  });
}

export const formatAmount = (g: Goal, v: number) => (g.kind === 'hours' ? fmtDuration(Math.round(v * 60)) : `${v}×`);

/**
 * Vorschläge aus den letzten drei Wochen (ab der Vorwoche):
 * drei Wochen in Folge nicht erreicht → Ziel auf den gerundeten Schnitt des Erreichten reduzieren (mind. 1);
 * drei Wochen in Folge erreicht → Lob.
 */
export function suggestions(data: Data, currentWs: string): Suggestion[] {
  const prev = addDays(currentWs, -7);
  const out: Suggestion[] = [];
  for (const g of data.goals) {
    const h = history(g, data.blocks, prev).slice(0, 3);
    if (h.length < 3) continue;
    if (h.every(r => !r.met)) {
      const to = Math.max(1, Math.round(h.reduce((s, r) => s + r.done, 0) / 3));
      if (g.kind !== 'daily' && to < g.target)
        out.push({ kind: 'reduce', goalId: g.id, to, text: `„${g.title}“ wurde 3 Wochen in Folge nicht erreicht. Ziel auf ${formatAmount(g, to)} reduzieren?` });
    } else if (h.every(r => r.met)) {
      const n = goalStreak(g, data.blocks, prev);
      out.push({ kind: 'praise', goalId: g.id, text: `Stark! „${g.title}“ ${n} Wochen in Folge erreicht.` });
    }
  }
  return out;
}

