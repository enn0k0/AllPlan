import { effectiveTarget, goalProgress } from './scheduler';
import { emptyData } from './store';
import { addDays, fmtDuration } from './time';
import { Block, Data, Goal } from './types';

/** Wochenrückblick für ein Ziel (bezogen auf die Vorwoche). */
export interface GoalReview {
  goal: Goal;
  /** Erreicht in der Vorwoche (Einheiten bzw. Stunden, nur erledigte Blöcke). */
  done: number;
  /** Effektives Ziel der Vorwoche (z. B. bei Urlaub gekürzt). */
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

/** Daten oder (Kurzform, z. B. in Tests) nur Blöcke. */
type Source = Data | Block[];
const asData = (src: Source): Data => (Array.isArray(src) ? { ...emptyData(), blocks: src } : src);

const goalBlocks = (blocks: Block[], g: Goal, ws: string) =>
  blocks.filter(b => b.weekStart === ws && b.source.type === 'goal' && b.source.id === g.id);

/**
 * Ergebnis einer Woche für ein Ziel; null, wenn das Ziel in dieser Woche keine Blöcke hatte.
 * Nutzt die Blöcke der Woche bzw. – für archivierte Wochen – data.history. Verglichen wird mit dem effektiven Ziel
 * (effectiveTarget: Abwesenheiten, Übertrag) bzw. dem in der Zusammenfassung gespeicherten Ziel.
 */
export function weekResult(g: Goal, src: Source, ws: string): { done: number; met: boolean } | null {
  const r = outcome(g, asData(src), ws);
  return r && { done: r.done, met: r.met };
}

/** Wie weekResult, zusätzlich mit dem effektiven Ziel. */
function outcome(g: Goal, data: Data, ws: string): { done: number; target: number; met: boolean } | null {
  const wb = goalBlocks(data.blocks, g, ws);
  if (!wb.length) {
    const s = (data.history ?? []).find(w => w.weekStart === ws)?.goals[g.id];
    return s ? { done: s.done, target: s.target, met: s.done + EPS >= s.target } : null;
  }
  const target = effectiveTarget(data, g, ws);
  const { done } = goalProgress(g, wb, target);
  return { done, target, met: done + EPS >= target };
}

/** Folge der Wochenergebnisse rückwärts ab `fromWs`, bis zur ersten Woche ohne Blöcke. */
function results(g: Goal, data: Data, fromWs: string) {
  const out: { done: number; met: boolean }[] = [];
  for (let i = 0, ws = fromWs; i < MAX_WEEKS; i++, ws = addDays(ws, -7)) {
    const r = outcome(g, data, ws);
    if (!r) break;
    out.push(r);
  }
  return out;
}

/** Wie viele Wochen in Folge (rückwärts ab `fromWs`) das Ziel voll erreicht wurde. Wochen ohne Blöcke beenden die Serie. */
export function goalStreak(g: Goal, src: Source, fromWs: string) {
  let n = 0;
  for (const r of results(g, asData(src), fromWs)) {
    if (!r.met) break;
    n++;
  }
  return n;
}

/** Rückblick auf die Woche vor `currentWs` für alle Ziele. */
export function reviewGoals(data: Data, currentWs: string): GoalReview[] {
  const prev = addDays(currentWs, -7);
  return data.goals.map(goal => {
    const r = outcome(goal, data, prev);
    return {
      goal,
      done: r?.done ?? 0,
      target: r?.target ?? effectiveTarget(data, goal, prev),
      met: !!r?.met,
      hasData: !!r,
      streak: goalStreak(goal, data, prev),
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
    const h = results(g, data, prev).slice(0, 3);
    if (h.length < 3) continue;
    if (h.every(r => !r.met)) {
      const to = Math.max(1, Math.round(h.reduce((s, r) => s + r.done, 0) / 3));
      if (g.kind !== 'daily' && to < g.target)
        out.push({ kind: 'reduce', goalId: g.id, to, text: `„${g.title}“ wurde 3 Wochen in Folge nicht erreicht. Ziel auf ${formatAmount(g, to)} reduzieren?` });
    } else if (h.every(r => r.met)) {
      const n = goalStreak(g, data, prev);
      out.push({ kind: 'praise', goalId: g.id, text: `Stark! „${g.title}“ ${n} Wochen in Folge erreicht.` });
    }
  }
  return out;
}

