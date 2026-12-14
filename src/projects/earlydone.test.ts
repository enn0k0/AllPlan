import { describe, expect, it } from 'vitest';
import { analyze, earlyDoneNotes, replan, titleOf } from '../scheduler';
import { emptyData } from '../store';
import { Block, Data, Goal } from '../types';
import { minToHm } from '../time';
import { syncMirror } from './adapter';
import { Item, newItem, newProject, Project } from './model';

// Aufgabe eines Ziels früher erledigt: Die frei gewordene Zielzeit bekommen die nächsten Aufgaben.
const WS = '2026-11-30'; // Montag
const MON = { date: WS, min: 0 };
const ALL = [0, 1, 2, 3, 4, 5, 6];

const proj = (p: Partial<Project> = {}) => newProject('p1', { name: 'Thesis', version: 1, ...p });
const item = (id: string, p: Partial<Item> = {}) => newItem(id, { projectId: 'p1', title: `Aufgabe ${id}`, version: 1, goalId: 'g', ...p });
const goal = (p: Partial<Goal> = {}): Goal => ({
  id: 'g', title: 'Schreiben', kind: 'hours', target: 4, sessionMinutes: 120, window: 'any', days: ALL, color: '#aa0000', ...p,
});
const len = (b: Block) => b.end - b.start;
const goalBlocks = (bs: Block[], id = 'g') =>
  bs.filter(b => b.source.type === 'goal' && b.source.id === id && b.status !== 'missed').sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
const labels = (bs: Block[]) => goalBlocks(bs).map(b => `${b.projectTask ?? '–'}:${len(b)}${b.status === 'done' ? '✓' : ''}`);
/** Zeitbereiche der Zielblöcke, aufeinanderfolgende Teile zusammengefasst. */
const ranges = (bs: Block[], id = 'g') => {
  const out: string[] = [];
  let last: Block | null = null;
  for (const b of goalBlocks(bs, id)) {
    if (last && last.date === b.date && last.end === b.start) out[out.length - 1] = out[out.length - 1].replace(/-\d+$/, `-${b.end}`);
    else out.push(`${b.date} ${b.start}-${b.end}`);
    last = b;
  }
  return out;
};

const ITEMS = [item('a', { estimate: 60, sort: 1 }), item('b', { estimate: 60, sort: 2 }), item('c', { estimate: 120, sort: 3 })];
function start(items: Item[] = ITEMS, goals: Goal[] = [goal()]): Data {
  return replan(syncMirror({ ...emptyData(), goals }, [proj()], items), [WS], MON);
}
/** Aufgabe erledigt (wie im Projektmanager: Spalte „Erledigt“) und neu geplant – wie App.tsx. */
function finish(d: Data, id: string, now: { date: string; min: number }, items: Item[] = ITEMS) {
  const next = items.map(i => (i.id === id ? { ...i, status: 'done' } : i));
  const m = syncMirror(d, [proj()], next);
  const n = replan(m, [WS], now);
  return { d: n, items: next, notes: earlyDoneNotes(d, n, now) };
}

describe('Aufgabe im Ziel früher erledigt', () => {
  it('Ausgangslage: a, b im ersten Block, c im zweiten', () => {
    expect(labels(start().blocks)).toEqual(['a:60', 'b:60', 'c:120']);
  });

  it('läuft ihr Block: verstrichene Zeit zählt als erledigt, der Rest geht ab jetzt an die nächsten Aufgaben', () => {
    const d1 = start();
    const first = goalBlocks(d1.blocks)[0];
    const now = { date: first.date, min: first.start + 20 };
    const { d: d2, notes } = finish(d1, 'a', now);
    expect(labels(d2.blocks)).toEqual(['a:20✓', 'b:60', 'c:40', 'c:90', '–:30']); // Teile in Vielfachen von 15 min
    expect(ranges(d2.blocks)).toEqual(ranges(d1.blocks)); // keine Blockzeit bewegt
    const g = goalBlocks(d2.blocks);
    expect(g[0].id).toBe(first.id); // erledigter Teil behält die id
    expect(g[1].start).toBe(now.min); // b beginnt jetzt
    expect(new Set(d2.blocks.map(b => b.id)).size).toBe(d2.blocks.length);
    expect(notes).toEqual([`„Aufgabe a“ früher erledigt – „Aufgabe b“ rückt nach (heute ${minToHm(now.min)}).`]);
    // Ziel unverändert: 4 h (20 min erledigt + 3 h 40 geplant)
    expect(g.reduce((s, b) => s + len(b), 0)).toBe(240);
    // Assistent zeigt denselben Hinweis
    expect(analyze(d2, WS, now).map(i => i.text)).toContain(notes[0]);
  });

  it('stabil: erneutes Planen später (auch auf dem anderen Gerät) ändert nichts mehr', () => {
    const d1 = start();
    const first = goalBlocks(d1.blocks)[0];
    const now = { date: first.date, min: first.start + 20 };
    const { d: d2, items } = finish(d1, 'a', now);
    const later = { date: first.date, min: first.start + 35 };
    const d3 = replan(syncMirror(d2, [proj()], items), [WS], later);
    expect(d3.blocks).toEqual(d2.blocks);
  });

  it('Block noch nicht begonnen: Teile werden neu beschriftet, die nächste Aufgabe rückt in denselben Block', () => {
    const d1 = start();
    const { d: d2, notes } = finish(d1, 'a', MON);
    expect(labels(d2.blocks)).toEqual(['b:60', 'c:60', 'c:60', '–:60']);
    expect(ranges(d2.blocks)).toEqual(ranges(d1.blocks));
    expect(d2.blocks.some(b => b.projectTask === 'a')).toBe(false);
    expect(notes[0]).toMatch(/^„Aufgabe a“ früher erledigt – „Aufgabe b“ rückt nach \(/);
  });

  it('letzte Aufgabe erledigt: die frei gewordene Zeit zeigt den Namen des Ziels', () => {
    const items = [item('a', { estimate: 60 })];
    const d1 = start(items);
    const first = goalBlocks(d1.blocks)[0];
    expect(labels(d1.blocks)).toEqual(['a:60', '–:60', '–:120']);
    const now = { date: first.date, min: first.start + 15 };
    const { d: d2, notes } = finish(d1, 'a', now, items);
    expect(labels(d2.blocks)).toEqual(['a:15✓', '–:105', '–:120']);
    expect(ranges(d2.blocks)).toEqual(ranges(d1.blocks));
    expect(titleOf(d2, goalBlocks(d2.blocks)[1])).toBe('Schreiben');
    expect(notes[0]).toMatch(/^„Aufgabe a“ früher erledigt – die Zeit bleibt für „Schreiben“ \(heute /);
  });

  it('gerade erst begonnen (0 min verstrichen): kein erledigter Teil, ganzer Block geht an die nächste Aufgabe', () => {
    const d1 = start();
    const first = goalBlocks(d1.blocks)[0];
    const { d: d2 } = finish(d1, 'a', { date: first.date, min: first.start });
    expect(labels(d2.blocks)).toEqual(['b:60', 'c:60', 'c:60', '–:60']);
    expect(goalBlocks(d2.blocks)[0].id).toBe(first.id);
  });

  it('andere Ziele werden nicht umgeräumt', () => {
    const other = goal({ id: 'o', title: 'Sport', target: 3, sessionMinutes: 60 });
    const d1 = start(ITEMS, [goal(), other]);
    const first = goalBlocks(d1.blocks)[0];
    const { d: d2 } = finish(d1, 'a', { date: first.date, min: first.start + 30 });
    expect(goalBlocks(d2.blocks, 'o').map(b => `${b.id} ${b.date} ${b.start}-${b.end}`))
      .toEqual(goalBlocks(d1.blocks, 'o').map(b => `${b.id} ${b.date} ${b.start}-${b.end}`));
    expect(ranges(d2.blocks)).toEqual(ranges(d1.blocks));
  });

  it('fixierter künftiger Block einer erledigten Aufgabe wird neu beschriftet (bleibt fixiert)', () => {
    const d1 = start();
    const c = goalBlocks(d1.blocks).find(b => b.projectTask === 'c')!;
    const locked = { ...d1, blocks: d1.blocks.map(b => (b.id === c.id ? { ...b, locked: true } : b)) };
    const { d: d2 } = finish(locked, 'c', MON);
    const after = d2.blocks.find(b => b.id === c.id)!;
    expect(after).toMatchObject({ start: c.start, end: c.end, date: c.date, locked: true });
    expect(after.projectTask).toBeUndefined();
  });

  it('Restschätzung 0: erledigte Aufgabe bekommt keine Zielzeit mehr; Zielzeit der Woche bleibt', () => {
    const d1 = start();
    const first = goalBlocks(d1.blocks)[0];
    const { d: d2 } = finish(d1, 'a', { date: first.date, min: first.start + 20 });
    expect(goalBlocks(d2.blocks).filter(b => b.projectTask === 'a' && b.status === 'planned')).toEqual([]);
    expect(goalBlocks(d2.blocks).reduce((s, b) => s + len(b), 0)).toBe(240);
  });
});
