import { describe, expect, it } from 'vitest';
import { replan } from './scheduler';
import { emptyData } from './store';
import { goalGroups, moveGroup } from './goalgroup';
import { mergeGoalBlocks, mergeTargetAt, mergeWithNeighbour, neighbourUnit, planMerge } from './goalmerge';
import { relocations } from './relocate';
import { Block, Data, Goal } from './types';
import { syncMirror } from './projects/adapter';
import { Item, newItem, newProject } from './projects/model';

// Zielblöcke zusammenlegen (Ziehen auf einen Block desselben Ziels bzw. Knopf im Popup) – feste Uhr: Mo 0:00.
const WS = '2026-11-30';
const TUE = '2026-12-01';
const WED = '2026-12-02';
const SUN = '2026-12-06';
const MON = { date: WS, min: 0 };
const ALL = [0, 1, 2, 3, 4, 5, 6];
const len = (b: Block) => b.end - b.start;
const of = (d: Data, id: string) => d.blocks.filter(b => b.source.id === id && b.status !== 'missed' && b.status !== 'skipped')
  .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
const total = (d: Data, id: string) => of(d, id).reduce((s, b) => s + len(b), 0);
const fmt = (bs: Block[]) => bs.map(b => `${b.date.slice(8)} ${b.start}-${b.end}${b.projectTask ? ` ${b.projectTask}` : ''}${b.status === 'done' ? ' ✓' : ''}`);
const ok = (r: { data: Data } | { error: string }) => { if ('error' in r) throw new Error(r.error); return r.data; };

// Einfache Zielblöcke (ohne Aufgaben): Ziel „Lesen“ 2 h, zwei fixierte Blöcke; Ziel „Sport“ wird automatisch geplant.
const lesen: Goal = { id: 'l', title: 'Lesen', kind: 'hours', target: 2, sessionMinutes: 60, window: 'any', days: ALL, color: '#00aa00' };
const sport: Goal = { id: 's', title: 'Sport', kind: 'hours', target: 3, sessionMinutes: 60, window: 'any', days: ALL, color: '#0000aa' };
const blk = (id: string, date: string, start: number, end: number, p: Partial<Block> = {}): Block =>
  ({ id, weekStart: WS, date, start, end, source: { type: 'goal', id: 'l' }, status: 'planned', locked: true, ...p });
function simple(blocks: Block[] = [blk('l1', WS, 600, 660), blk('l2', WS, 840, 900)], extra: Partial<Data> = {}): Data {
  return replan({ ...emptyData(), goals: [lesen, sport], blocks, ...extra }, [WS], MON);
}

describe('Zusammenlegen: einfache Zielblöcke', () => {
  it('Ziehen auf die untere Hälfte: Block wird hinter dem Ziel-Block angehängt, Gesamtzeit gleich, andere Ziele unverändert', () => {
    const d = simple();
    const before = fmt(of(d, 's'));
    const t = mergeTargetAt(d, ['l2'], WS, 650)!;
    expect(t).toEqual({ keepIds: ['l1'], where: 'after' });
    const m = replan(ok(mergeGoalBlocks(d, t.keepIds, ['l2'], t.where, MON)), [WS], MON);
    expect(fmt(of(m, 'l'))).toEqual(['30 600-720']);
    expect(of(m, 'l')[0].locked).toBe(true);
    expect(total(m, 'l')).toBe(120);
    expect(fmt(of(m, 's'))).toEqual(before);
  });

  it('Ziehen auf die obere Hälfte: vor dem Beginn des Ziel-Blocks', () => {
    const d = simple();
    const t = mergeTargetAt(d, ['l1'], WS, 845)!;
    expect(t.where).toBe('before');
    const m = replan(ok(mergeGoalBlocks(d, t.keepIds, ['l1'], t.where, MON)), [WS], MON);
    expect(fmt(of(m, 'l'))).toEqual(['30 780-900']);
  });

  it('über dem Block eines anderen Ziels bzw. bei Einheiten-Zielen: kein Zusammenlegen (normal verschieben)', () => {
    const d = simple();
    const s = of(d, 's')[0];
    expect(mergeTargetAt(d, ['l2'], s.date, s.start + 10)).toBeUndefined();
    expect('error' in planMerge(d, [s.id], ['l2'], 'after', MON)).toBe(true);
    const sess = simple(undefined, { goals: [{ ...lesen, kind: 'sessions', target: 2 }, sport] });
    expect(mergeTargetAt(sess, ['l2'], WS, 650)).toBeUndefined();
    expect(planMerge(sess, ['l1'], ['l2'], 'after', MON)).toEqual({ error: expect.stringContaining('Stunden-Ziel') });
    expect(neighbourUnit(sess, 'l1', 1)).toBeUndefined();
    // normales Verschieben des ganzen Blocks bleibt, wie es war
    const moved = moveGroup(d, ['l2'], { date: s.date, start: s.start });
    expect(moved.blocks.find(b => b.id === 'l2')).toMatchObject({ date: s.date, start: s.start, end: s.start + 60, locked: true });
  });

  it('nicht fixierte Blöcke im Weg weichen (Relocation), Gesamtzeiten bleiben', () => {
    // Sport liegt automatisch geplant am Mittwoch 7:00–8:00, Lesen davor bis 6:30
    const d = simple([blk('l1', TUE, 600, 660), blk('l2', WED, 330, 390)], { goals: [lesen, { ...sport, target: 1, days: [2] }] });
    expect(fmt(of(d, 's'))).toEqual(['02 420-480']);
    const m = replan(ok(mergeGoalBlocks(d, ['l2'], ['l1'], 'after', MON)), [WS], MON);
    expect(fmt(of(m, 'l'))).toEqual(['02 330-450']);
    expect(of(m, 's').some(b => b.date === WED && b.start < 450 + 15 && 330 < b.end)).toBe(false);
    expect(total(m, 's')).toBe(60);
    expect(relocations(d, m, MON).some(i => i.text.includes('Sport'))).toBe(true);
  });

  it('fester Termin im Weg: andere Seite; beide Seiten blockiert: Meldung', () => {
    const ev = { id: 'e1', title: 'Zahnarzt', date: WS, start: 660, end: 720 };
    const d = simple(undefined, { events: [ev] });
    const p = planMerge(d, ['l1'], ['l2'], 'after', MON);
    expect(p).toMatchObject({ where: 'before', start: 540, end: 660 });
    const both = simple(undefined, { events: [ev, { id: 'e2', title: 'Meeting', date: WS, start: 540, end: 600 }] });
    expect(planMerge(both, ['l1'], ['l2'], 'after', MON)).toEqual({ error: 'Zusammenlegen nicht möglich: „Zahnarzt“ liegt im Weg.' });
    // Apple-Termin ebenso
    const ext = simple(undefined, { external: [{ id: 'x', uid: 'x', title: 'Apple', calendar: 'Privat', date: WS, start: 660, end: 700 }] as Data['external'] });
    expect(planMerge(ext, ['l1'], ['l2'], 'after', MON)).toMatchObject({ where: 'before' });
  });

  it('nicht in die Vergangenheit', () => {
    const d = simple();
    const now = { date: WS, min: 560 };
    expect(planMerge(d, ['l1'], ['l2'], 'before', now)).toMatchObject({ where: 'after' });
    expect(planMerge(d, ['l1'], ['l2'], 'after', { date: WS, min: 900 })).toEqual({ error: expect.stringContaining('Vergangenheit') });
  });
});

// Zielblöcke mit Projektaufgaben („Block im Block“)
const ALLG = [0, 1, 2, 3, 4, 5, 6];
const proj = () => newProject('p1', { name: 'Thesis', version: 1 });
const item = (id: string, p: Partial<Item> = {}) => newItem(id, { projectId: 'p1', title: `Aufgabe ${id}`, version: 1, goalId: 'g', ...p });
const goal: Goal = { id: 'g', title: 'Schreiben', kind: 'hours', target: 4, sessionMinutes: 120, window: 'any', days: ALLG, color: '#aa0000' };
const ITEMS = [item('a', { estimate: 60, sort: 1 }), item('b', { estimate: 60, sort: 2 }), item('c', { estimate: 120, sort: 3 })];
const tasks = () => replan(syncMirror({ ...emptyData(), goals: [goal, lesen] }, [proj()], ITEMS), [WS], MON);

describe('Zusammenlegen: Block im Block', () => {
  it('Knopf „mit nächstem Block“ über Tage: Zeit des Sonntagsblocks kommt hinten an den Montagsblock, Aufgaben bleiben in Reihenfolge', () => {
    const d = tasks();
    expect(fmt(of(d, 'g'))).toEqual(['30 420-480 a', '30 480-540 b', '06 420-540 c']);
    const lesenBefore = fmt(of(d, 'l'));
    const mon = of(d, 'g')[0];
    expect(neighbourUnit(d, mon.id, 1)!.map(b => b.projectTask)).toEqual(['c']);
    const m = replan(ok(mergeWithNeighbour(d, mon.id, 1, MON)), [WS], MON);
    expect(fmt(of(m, 'g'))).toEqual(['30 420-480 a', '30 480-540 b', '30 540-660 c']);
    expect(of(m, 'g').every(b => b.locked)).toBe(true);
    expect(goalGroups(m.blocks).length).toBe(1);
    expect(total(m, 'g')).toBe(240);
    expect(fmt(of(m, 'l'))).toEqual(lesenBefore);
  });

  it('Ziehen des Sonntagsblocks auf die obere Hälfte des Montagsblocks: Aufgabe davor', () => {
    const d = tasks();
    const sun = of(d, 'g').find(b => b.date === SUN)!;
    const t = mergeTargetAt(d, [sun.id], WS, 430)!;
    expect(t.where).toBe('before');
    expect(t.keepIds.length).toBe(2);
    const m = replan(ok(mergeGoalBlocks(d, t.keepIds, [sun.id], t.where, MON)), [WS], MON);
    expect(fmt(of(m, 'g'))).toEqual(['30 300-420 c', '30 420-480 a', '30 480-540 b']);
  });

  it('erledigte Teile bleiben, wo sie sind; nur geplante werden übernommen', () => {
    const d0 = tasks();
    const a = of(d0, 'g')[0];
    const d = { ...d0, blocks: d0.blocks.map(b => (b.id === a.id ? { ...b, status: 'done' as const } : b)) };
    const sun = of(d, 'g').find(b => b.date === SUN)!;
    // vom Sonntagsblock aus „mit vorherigem“: b kommt vorn an den Sonntagsblock, a (erledigt) bleibt am Montag
    const m = ok(mergeWithNeighbour(d, sun.id, -1, MON));
    expect(fmt(of(m, 'g'))).toEqual(['30 420-480 a ✓', '06 360-420 b', '06 420-540 c']);
    expect(total(m, 'g')).toBe(240);
    // vom Montagsblock aus „mit nächstem“: c kommt hinter b; a bleibt erledigt
    const m2 = ok(mergeWithNeighbour(d, a.id, 1, MON));
    expect(fmt(of(m2, 'g'))).toEqual(['30 420-480 a ✓', '30 480-540 b', '30 540-660 c']);
    expect(of(m2, 'g')[0].locked).toBeFalsy();
    // nur noch Erledigtes übrig: nichts zum Zusammenlegen
    const allDone = { ...d, blocks: d.blocks.map(b => (b.date === WS && b.source.id === 'g' ? { ...b, status: 'done' as const } : b)) };
    expect(neighbourUnit(allDone, sun.id, -1)).toBeUndefined();
    expect(mergeWithNeighbour(allDone, sun.id, -1, MON)).toEqual({ error: expect.stringContaining('vorheriger') });
  });

  it('freie Zielzeit an der Nahtstelle wird ein Teil', () => {
    const d = simple([blk('l1', WS, 600, 660), blk('l2', WS, 840, 900)]);
    const p = planMerge(d, ['l1'], ['l2'], 'after', MON);
    expect('parts' in p && p.parts.length).toBe(1);
  });
});
