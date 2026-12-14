import { describe, expect, it } from 'vitest';
import { replan } from './scheduler';
import { emptyData } from './store';
import { rescheduleBlock } from './blockMove';
import { goalGroups, moveGroup } from './goalgroup';
import { Block, Data, Goal } from './types';
import { syncMirror } from './projects/adapter';
import { Item, newItem, newProject } from './projects/model';

// „Block im Block“: innere Aufgaben-Blöcke verschieben / Länge ändern, die anderen Teile ordnen sich neu.
const WS = '2026-11-30';
const MON = { date: WS, min: 0 };
const ALL = [0, 1, 2, 3, 4, 5, 6];
const proj = () => newProject('p1', { name: 'Thesis', version: 1 });
const item = (id: string, p: Partial<Item> = {}) => newItem(id, { projectId: 'p1', title: `Aufgabe ${id}`, version: 1, goalId: 'g', ...p });
const goal: Goal = { id: 'g', title: 'Schreiben', kind: 'hours', target: 4, sessionMinutes: 120, window: 'any', days: ALL, color: '#aa0000' };
const ITEMS = [item('a', { estimate: 60, sort: 1 }), item('b', { estimate: 60, sort: 2 }), item('c', { estimate: 120, sort: 3 })];
const len = (b: Block) => b.end - b.start;
const goalBlocks = (bs: Block[]) => bs.filter(b => b.source.type === 'goal' && b.status !== 'missed')
  .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
/** Teile des ersten äußeren Zielblocks: „Aufgabe@Beginn-Ende“. */
const parts = (d: Data, date = WS) => goalGroups(d.blocks).filter(g => g[0].date === date)[0]
  .map(b => `${b.projectTask ?? '–'}@${b.start}-${b.end}`);
const total = (d: Data) => goalBlocks(d.blocks).reduce((s, b) => s + len(b), 0);

function start(g: Goal = goal): Data {
  return replan(syncMirror({ ...emptyData(), goals: [g] }, [proj()], ITEMS), [WS], MON);
}
const edit = (d: Data, task: string, at: Partial<{ date: string; start: number; end: number }>) => {
  const b = d.blocks.find(x => x.projectTask === task)!;
  return replan(rescheduleBlock(d, b.id, { date: b.date, start: b.start, end: b.end, ...at }, MON), [WS], MON);
};

describe('Block im Block: Gruppen', () => {
  it('aufeinanderfolgende Teile eines Ziels mit Aufgabe bilden einen äußeren Block', () => {
    const d = start();
    const gs = goalGroups(d.blocks);
    expect(gs.length).toBe(2);
    expect(gs[0].map(b => b.projectTask)).toEqual(['a', 'b']);
    expect(parts(d)).toEqual(['a@420-480', 'b@480-540']);
  });
});

describe('Block im Block: innere Blöcke bearbeiten', () => {
  it('länger: folgende Aufgabe rückt nach hinten (gleiche Länge), der Zielblock wächst', () => {
    const d = edit(start(), 'a', { end: 510 });
    expect(parts(d)).toEqual(['a@420-510', 'b@510-570']);
    expect(d.blocks.filter(b => b.date === WS && b.source.type === 'goal').every(b => b.locked)).toBe(true);
    // Rest von 90 min unter dem Mindestblock (2 h): der andere Block bleibt 2 h lang
    expect(total(d)).toBe(270);
  });

  it('länger: Zielzeit wird an anderen (nicht fixierten) Blöcken des Ziels gekürzt', () => {
    const d0 = start({ ...goal, sessionMinutes: 30 });
    expect(total(d0)).toBe(240);
    const a = d0.blocks.find(b => b.projectTask === 'a')!;
    const d = edit(d0, 'a', { end: a.end + 60 });
    expect(total(d)).toBe(240);
  });

  it('kürzer: folgende Aufgabe rückt nach vorn, frei gewordene Zeit bleibt Zielzeit (Planer vergibt sie)', () => {
    const d = edit(start(), 'a', { end: 450 });
    // a hat noch 30 min Schätzung übrig: Die frei gewordene Zeit am Ende bekommt wieder die erste offene Aufgabe
    expect(parts(d)).toEqual(['a@420-450', 'b@450-510', 'a@510-540']);
    expect(total(d)).toBe(240);
  });

  it('verschieben innerhalb des Blocks: die anderen Teile ordnen sich um', () => {
    const d = edit(start(), 'a', { start: 480, end: 540 });
    expect(parts(d)).toEqual(['b@420-480', 'a@480-540']);
  });

  it('aus dem Block heraus: eigener Block des Ziels mit der Aufgabe, die übrigen rücken zusammen', () => {
    const d = edit(start(), 'a', { date: '2026-12-03', start: 900, end: 960 });
    expect(parts(d)).toEqual(['b@420-480']);
    const moved = d.blocks.find(b => b.projectTask === 'a')!;
    expect(moved).toMatchObject({ date: '2026-12-03', start: 900, end: 960, locked: true, source: { type: 'goal', id: 'g' } });
    expect(total(d)).toBe(240);
  });

  it('ganzen Zielblock verschieben: alle Teile gleich weit, fixiert', () => {
    const d0 = start();
    const ids = goalGroups(d0.blocks)[0].map(b => b.id);
    const d = replan(moveGroup(d0, ids, { date: WS, start: 600 }), [WS], MON);
    expect(parts(d)).toEqual(['a@600-660', 'b@660-720']);
  });

  it('erneutes Planen nach einer Änderung ist stabil', () => {
    const d = edit(start(), 'a', { end: 510 });
    expect(replan(d, [WS], MON).blocks).toEqual(d.blocks);
  });
});
