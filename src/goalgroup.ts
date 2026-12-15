/**
 * „Block im Block“: Ein Zielblock, dessen Zeit Projektaufgaben verbrauchen, liegt in den Daten als direkt
 * aufeinanderfolgende Teile (Blöcke desselben Ziels, jeweils mit `projectTask` bzw. ohne = freie Zielzeit, siehe
 * fillGoals in scheduler.ts). Angezeigt wird er als ein äußerer Zielblock mit den Aufgaben-Teilen als innere Blöcke.
 *
 * Bearbeiten eines inneren Blocks (Ziehen, Länge, Zeit im Popup) ordnet die anderen Teile neu (reflowGroup):
 *  - länger: folgende Aufgaben rücken nach hinten (gleiche Länge); passt es nicht mehr, wächst der Zielblock
 *    (Nutzeränderung der Zielzeit – der Planer kürzt dafür andere, nicht fixierte Blöcke des Ziels),
 *  - kürzer: folgende Aufgaben rücken nach vorn, die frei gewordene Zeit am Ende bleibt Zielzeit (der Planer gibt
 *    sie der nächsten Aufgabe),
 *  - verschieben innerhalb des Blocks: die anderen Teile ordnen sich um den verschobenen herum (Reihenfolge nach
 *    Mitte), Lücken bleiben Zielzeit,
 *  - aus dem Block heraus (andere Zeit/anderer Tag): eigener Block des Ziels, weiter mit der Aufgabe; die übrigen
 *    Teile rücken zusammen (Zielzeit wandert mit dem Block).
 * Alle so gelegten Teile sind fixiert (wie jede manuelle Änderung); Beschriftungen freier Zielzeit vergibt der
 * Planer weiter (fixierte Zielblöcke ohne offene Aufgabe werden neu beschriftet, siehe planCore).
 * Erledigte Teile bleiben, wo sie sind; umgeordnet wird nur, was danach kommt.
 */
import { Block, Data } from './types';
import { uid } from './time';

const byTime = (a: Block, b: Block) => a.date.localeCompare(b.date) || a.start - b.start || a.end - b.end;
const sameGoal = (a: Block, b: Block) => a.source.type === 'goal' && b.source.type === 'goal' && a.source.id === b.source.id
  && a.date === b.date && a.weekStart === b.weekStart;

/**
 * Äußere Zielblöcke eines Tages: Folgen direkt aufeinanderfolgender Teile desselben Ziels (nicht verschoben), von
 * denen mindestens einer an einer Aufgabe arbeitet. Andere Blöcke gehören zu keiner Gruppe.
 */
export function goalGroups(blocks: Block[]): Block[][] {
  const goal = blocks.filter(b => b.source.type === 'goal' && b.status !== 'skipped').sort(byTime);
  const out: Block[][] = [];
  const open = new Map<string, Block[]>();
  for (const b of goal) {
    const k = `${b.weekStart}|${b.date}|${b.source.id}`;
    const cur = open.get(k);
    if (cur && cur[cur.length - 1].end === b.start) cur.push(b);
    else { const g = [b]; open.set(k, g); out.push(g); }
  }
  return out.filter(g => g.some(b => b.projectTask));
}

/** Gruppe (äußerer Zielblock), zu der Block id gehört; undefined, wenn keine. */
export function groupOf(blocks: Block[], id: string): Block[] | undefined {
  const b = blocks.find(x => x.id === id);
  if (!b || b.source.type !== 'goal') return undefined;
  return goalGroups(blocks.filter(x => sameGoal(x, b))).find(g => g.some(x => x.id === id));
}

export interface At { date: string; start: number; end: number }

/**
 * Teil `id` eines äußeren Zielblocks an eine neue Zeit legen und die übrigen Teile neu ordnen (siehe oben).
 * Liefert die neuen Blöcke (ohne die alten Teile der Gruppe); null, wenn der Block zu keiner Gruppe gehört.
 */
export function reflowGroup(blocks: Block[], id: string, at: At): Block[] | null {
  const grp = groupOf(blocks, id);
  if (!grp) return null;
  const p = grp.find(b => b.id === id)!;
  const movable = (b: Block) => b.status === 'planned' || b.status === 'missed';
  // Erledigte Teile bleiben; umgeordnet wird nur ab dem Ende des letzten nicht verschiebbaren Teils
  const lastFixed = grp.reduce((i, b, k) => (movable(b) ? i : k), -1);
  const head = grp.slice(0, lastFixed + 1);
  const tail = grp.slice(lastFixed + 1);
  if (!tail.includes(p)) return null;
  const S = tail[0].start, E = tail[tail.length - 1].end;
  const others = tail.filter(b => b !== p);
  const moved: Block = { ...p, ...at, locked: true };
  const inside = at.date === p.date && at.start <= E && at.end >= S && at.start >= (head.length ? head[head.length - 1].end : -1);
  const out: Block[] = [...head];
  const piece = (b: Block, start: number, len: number, first: boolean): Block => {
    const n: Block = { ...b, id: first ? b.id : uid(), start, end: start + len, locked: true };
    if (!first) delete n.extra; // Verlängerung (extra) zählt nur einmal
    return n;
  };

  if (!inside) {
    // Aus dem Block heraus: eigener Block; die übrigen Teile rücken ab S zusammen
    let cur = S;
    for (const b of others) { out.push(piece(b, cur, b.end - b.start, true)); cur += b.end - b.start; }
    out.push(moved);
    return out;
  }

  // Innerhalb (bzw. angrenzend): Reihenfolge nach Mitte; Teile vor dem verschobenen füllen ab S bis zu seinem Beginn
  // (was nicht mehr davor passt, kommt dahinter), Teile danach folgen direkt mit gleicher Länge. Lücken = Zielzeit.
  const mid = (b: { start: number; end: number }) => b.start + b.end;
  const before = others.filter(b => mid(b) <= mid(moved));
  const after = others.filter(b => mid(b) > mid(moved));
  const lo = Math.min(S, moved.start);
  let cur = lo;
  const spill: Block[] = [];
  const filler = (start: number, end: number): Block => {
    const f: Block = { ...p, id: uid(), start, end, status: 'planned', locked: true };
    delete f.projectTask;
    delete f.extra;
    return f;
  };
  for (const b of before) {
    const len = b.end - b.start;
    const room = moved.start - cur;
    if (room >= len) { out.push(piece(b, cur, len, true)); cur += len; continue; }
    if (room >= 15) { out.push(piece(b, cur, room, true)); spill.push({ ...b, start: 0, end: len - room, id: '' }); cur += room; }
    else spill.push(b);
  }
  if (cur < moved.start) out.push(filler(cur, moved.start));
  out.push(moved);
  cur = moved.end;
  for (const b of [...spill, ...after]) {
    const len = b.end - b.start;
    out.push(piece(b, cur, len, !!b.id && !out.some(x => x.id === b.id)));
    cur += len;
  }
  // Der Zielblock behält mindestens seine Länge (kürzer/verschoben: Rest bleibt Zielzeit am Ende)
  if (cur < E) out.push(filler(cur, E));
  return mergeSame(out);
}

/** Direkt aufeinanderfolgende gleiche Teile (gleiche Aufgabe, Status, fixiert) wieder zu einem Block. */
export function mergeSame(bs: Block[]): Block[] {
  const out: Block[] = [];
  for (const b of [...bs].sort(byTime)) {
    const l = out[out.length - 1];
    if (l && l.date === b.date && l.end === b.start && sameGoal(l, b) && l.projectTask === b.projectTask && l.status === b.status
      && !!l.locked === !!b.locked && l.status === 'planned') {
      const m: Block = { ...l, end: b.end };
      const extra = (l.extra ?? 0) + (b.extra ?? 0);
      if (extra) m.extra = extra; else delete m.extra;
      out[out.length - 1] = m;
      continue;
    }
    out.push(b);
  }
  return out;
}

/** Ganzen äußeren Zielblock verschieben (alle Teile gleich weit, fixiert). Nur wenn alle Teile verschiebbar sind. */
export function moveGroup(d: Data, ids: string[], at: { date: string; start: number }): Data {
  const grp = d.blocks.filter(b => ids.includes(b.id)).sort(byTime);
  if (!grp.length || grp.some(b => b.status !== 'planned' && b.status !== 'missed')) return d;
  const delta = at.start - grp[0].start;
  return {
    ...d,
    blocks: d.blocks.map(b => (ids.includes(b.id) ? { ...b, date: at.date, start: b.start + delta, end: b.end + delta, locked: true } : b)),
  };
}
