/**
 * Zielblöcke zusammenlegen: Die Zeit eines Blocks (bzw. äußeren Zielblocks mit Aufgaben, „Block im Block“) kommt zu
 * einem anderen Block desselben Ziels hinzu – per Ziehen auf den Block oder per Knopf im Popup.
 *
 *  - Der Zielblock (keep) bleibt, wo er ist, und wird um die Dauer der übernommenen Teile verlängert: hinter seinem
 *    Ende ('after') oder vor seinem Beginn ('before'). Passt die gewünschte Seite nicht (fester Termin, Apple-Termin,
 *    fixierter oder erledigter Block im Weg, Tagesgrenze, Vergangenheit), wird die andere Seite genommen; passt keine,
 *    wird abgelehnt (Meldung).
 *  - Übernommen werden nur geplante/verpasste Teile; erledigte Teile bleiben, wo sie sind. Die übernommenen Teile
 *    behalten Reihenfolge und Länge (Aufgaben-Teile wie freie Zielzeit); direkt aneinanderstoßende gleiche Teile
 *    (z. B. freie Zielzeit an der Nahtstelle) werden zu einem.
 *  - Alles Verschiebbare des neuen Blocks ist fixiert (Nutzeränderung). Die Gesamtzeit des Ziels bleibt gleich, der
 *    Planer verteilt also nichts neu; nicht fixierte Blöcke anderer Einträge, die der verlängerte Block überdeckt,
 *    weichen (relocate.ts meldet es).
 *  - Nur Stunden-Ziele: Bei Einheiten-/Täglich-Zielen zählt die Zahl der Blöcke, ein Zusammenlegen würde der Planer
 *    durch eine neue Einheit ausgleichen.
 */
import { activeEvents, eventSpan, titleOf } from './scheduler';
import { goalGroups, mergeSame } from './goalgroup';
import { Block, Data } from './types';
import { Now } from './time';

export type MergeWhere = 'before' | 'after';

export interface MergePlan {
  /** Seite, an der die Zeit tatsächlich angefügt wird (kann von der gewünschten abweichen) */
  where: MergeWhere;
  date: string;
  /** Bereich des ganzen neuen Blocks */
  start: number;
  end: number;
  /** Neue Teile (ersetzen alle Teile von keep und die übernommenen Teile von move) */
  parts: Block[];
  /** ids, die entfallen */
  remove: string[];
}

const byTime = (a: Block, b: Block) => a.date.localeCompare(b.date) || a.start - b.start || a.end - b.end;
const movable = (b: Block) => b.status === 'planned' || b.status === 'missed';

/**
 * Blöcke eines Ziels, wie sie der Kalender zeigt: äußere Zielblöcke mit Aufgaben (goalGroups) und einzelne
 * Zielblöcke. Chronologisch sortiert; verschobene (skipped) Blöcke zählen nicht.
 */
export function goalUnits(blocks: Block[], goalId: string, weekStart: string): Block[][] {
  const mine = blocks.filter(b => b.source.type === 'goal' && b.source.id === goalId && b.weekStart === weekStart && b.status !== 'skipped');
  const groups = goalGroups(mine);
  const inGroup = new Set(groups.flat().map(b => b.id));
  return [...groups, ...mine.filter(b => !inGroup.has(b.id)).map(b => [b])].sort((a, b) => byTime(a[0], b[0]));
}

/** Block (bzw. äußerer Zielblock), zu dem Block id gehört. */
export function unitOf(blocks: Block[], id: string): Block[] | undefined {
  const b = blocks.find(x => x.id === id);
  if (!b || b.source.type !== 'goal') return undefined;
  return goalUnits(blocks, b.source.id, b.weekStart).find(u => u.some(x => x.id === id));
}

/** Lässt sich das Ziel dieses Blocks zusammenlegen (Stunden-Ziel)? */
export function mergeable(d: Pick<Data, 'goals'>, b: Block): boolean {
  return b.source.type === 'goal' && d.goals.find(g => g.id === b.source.id)?.kind === 'hours';
}

/**
 * Nächster (dir = 1) bzw. vorheriger (dir = -1) Block desselben Ziels in derselben Woche mit etwas Verschiebbarem
 * (gleicher Tag zuerst, dann die folgenden bzw. vorherigen Tage).
 */
export function neighbourUnit(d: Data, id: string, dir: 1 | -1): Block[] | undefined {
  const b = d.blocks.find(x => x.id === id);
  if (!b || !mergeable(d, b)) return undefined;
  const units = goalUnits(d.blocks, b.source.id, b.weekStart);
  const i = units.findIndex(u => u.some(x => x.id === id));
  if (i < 0) return undefined;
  for (let k = i + dir; k >= 0 && k < units.length; k += dir) if (units[k].some(movable)) return units[k];
  return undefined;
}

/**
 * Plant das Zusammenlegen: Teile `moveIds` (nur geplante/verpasste werden übernommen) an den Block `keepIds`
 * anfügen. Liefert den Plan oder eine kurze Meldung, warum es nicht geht.
 */
export function planMerge(d: Data, keepIds: string[], moveIds: string[], where: MergeWhere, now: Now): MergePlan | { error: string } {
  const keep = d.blocks.filter(b => keepIds.includes(b.id)).sort(byTime);
  const move = d.blocks.filter(b => moveIds.includes(b.id) && !keepIds.includes(b.id)).sort(byTime);
  if (!keep.length || !move.length) return { error: 'Zusammenlegen nicht möglich: Block nicht gefunden.' };
  const k0 = keep[0];
  const all = [...keep, ...move];
  if (all.some(b => b.source.type !== 'goal' || b.source.id !== k0.source.id || b.weekStart !== k0.weekStart))
    return { error: 'Nur Blöcke desselben Ziels in derselben Woche lassen sich zusammenlegen.' };
  if (!mergeable(d, k0)) return { error: 'Zusammenlegen geht nur bei Stunden-Zielen (bei Einheiten zählt jeder Block).' };
  const moving = move.filter(movable);
  if (!moving.length) return { error: 'Nichts zum Zusammenlegen: Der Block ist schon erledigt.' };
  const dur = moving.reduce((s, b) => s + b.end - b.start, 0);
  const date = k0.date;
  const S = k0.start, E = keep[keep.length - 1].end;
  const ignore = new Set([...keep, ...moving].map(b => b.id));

  /** Warum passt die Zeit [a, z) an diesem Tag nicht? null = passt. */
  const blocked = (a: number, z: number): string | null => {
    if (a < 0 || z > 24 * 60) return 'passt nicht mehr in den Tag';
    if (date < now.date || (date === now.date && a < now.min)) return 'läge in der Vergangenheit';
    const ev = activeEvents(d, date).find(e => { const s = eventSpan(e); return s.start < z && a < s.end; });
    if (ev) return `„${ev.title}“ liegt im Weg`;
    // fixierte bzw. erledigte Blöcke sind Hindernisse; nicht fixierte geplante Blöcke weichen (Planer)
    const x = d.blocks.find(b => b.date === date && !ignore.has(b.id) && b.start < z && a < b.end
      && (b.status === 'done' || (b.status === 'planned' && b.locked)));
    if (x) return `„${titleOf(d, x)}“ liegt im Weg`;
    return null;
  };
  const range = (w: MergeWhere): [number, number] => (w === 'after' ? [E, E + dur] : [S - dur, S]);
  const order: MergeWhere[] = where === 'after' ? ['after', 'before'] : ['before', 'after'];
  let side: MergeWhere | null = null;
  let why = '';
  for (const w of order) {
    const r = blocked(...range(w));
    if (!r) { side = w; break; }
    if (!why) why = r;
  }
  if (!side) return { error: `Zusammenlegen nicht möglich: ${why}.` };

  const [a] = range(side);
  let cur = a;
  const placed = moving.map(b => {
    const len = b.end - b.start;
    const p: Block = { ...b, date, start: cur, end: cur + len, status: 'planned', locked: true };
    cur += len;
    return p;
  });
  const kept = keep.map(b => (movable(b) ? { ...b, locked: true, status: b.status === 'missed' && (date > now.date || (date === now.date && b.end > now.min)) ? 'planned' as const : b.status } : b));
  const parts = mergeSame([...kept, ...placed]);
  return {
    where: side, date,
    start: Math.min(S, a), end: Math.max(E, a + dur),
    parts,
    remove: [...keep, ...moving].map(b => b.id),
  };
}

/** Zusammenlegen ausführen; liefert die neuen Daten oder eine Meldung. */
export function mergeGoalBlocks(d: Data, keepIds: string[], moveIds: string[], where: MergeWhere, now: Now): { data: Data } | { error: string } {
  const p = planMerge(d, keepIds, moveIds, where, now);
  if ('error' in p) return p;
  const gone = new Set(p.remove);
  return { data: { ...d, blocks: [...d.blocks.filter(b => !gone.has(b.id)), ...p.parts] } };
}

/**
 * Knopf im Popup: Block `id` mit dem nächsten (dir = 1) bzw. vorherigen (dir = -1) Block desselben Ziels
 * zusammenlegen. Der Block mit dem Popup bleibt, die Zeit des anderen kommt hinten (nächster) bzw. vorn (vorheriger)
 * dazu (passt die Seite nicht, die andere).
 */
export function mergeWithNeighbour(d: Data, id: string, dir: 1 | -1, now: Now): { data: Data } | { error: string } {
  const keep = unitOf(d.blocks, id);
  const other = neighbourUnit(d, id, dir);
  if (!keep || !other) return { error: dir > 0 ? 'Kein nächster Block dieses Ziels in dieser Woche.' : 'Kein vorheriger Block dieses Ziels in dieser Woche.' };
  return mergeGoalBlocks(d, keep.map(b => b.id), other.map(b => b.id), dir > 0 ? 'after' : 'before', now);
}

/**
 * Ziehen: Liegt der Zeiger (Tag date, Minute min) über einem anderen Block desselben (Stunden-)Ziels? Dann wird
 * zusammengelegt – obere Hälfte: vor dessen Beginn, untere Hälfte: hinter dessen Ende. undefined = normal verschieben
 * (z. B. über dem Block eines anderen Ziels).
 */
export function mergeTargetAt(d: Data, dragIds: string[], date: string, min: number): { keepIds: string[]; where: MergeWhere } | undefined {
  const b = d.blocks.find(x => x.id === dragIds[0]);
  if (!b || !mergeable(d, b)) return undefined;
  const u = goalUnits(d.blocks, b.source.id, b.weekStart)
    .find(u => u[0].date === date && u[0].start <= min && min < u[u.length - 1].end && !u.some(x => dragIds.includes(x.id)));
  if (!u) return undefined;
  const S = u[0].start, E = u[u.length - 1].end;
  return { keepIds: u.map(x => x.id), where: min < (S + E) / 2 ? 'before' : 'after' };
}
