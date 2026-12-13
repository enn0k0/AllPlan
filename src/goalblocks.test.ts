import { describe, expect, it } from 'vitest';
import { planWeek } from './scheduler';
import { emptyData } from './store';
import { Block, Data, Goal, Task } from './types';
import { addDays } from './time';

const WS = '2026-11-30'; // Montag
const ALL = [0, 1, 2, 3, 4, 5, 6];
const goal = (p: Partial<Goal>): Goal => ({
  id: 'g', title: 'Projekt', kind: 'hours', target: 6, sessionMinutes: 30, window: 'any', days: ALL, color: '#000', ...p,
});
const data = (...goals: Goal[]): Data => ({ ...emptyData(), goals });
const mine = (bs: Block[], id = 'g') => bs.filter(b => b.source.id === id && b.status === 'planned');
const len = (b: Block) => b.end - b.start;
const total = (bs: Block[]) => bs.reduce((s, b) => s + len(b), 0);

describe('Stunden-Ziele: Mindestblock ist nur Untergrenze', () => {
  it('Mindestblock 30 min erzeugt keine Flut von 30-min-Blöcken', () => {
    const bs = mine(planWeek(data(goal({})), WS, { date: WS, min: 0 }));
    expect(total(bs)).toBe(360);
    // 6 h auf 7 Tage: höchstens ein Block pro Tag, keiner kürzer als 45 min
    expect(bs.length).toBeLessThanOrEqual(7);
    bs.forEach(b => expect(len(b)).toBeGreaterThanOrEqual(45));
  });

  it('verteilt gleichmäßig: ein Block pro Tag, Längen unterscheiden sich höchstens um 15 min', () => {
    const bs = mine(planWeek(data(goal({ target: 7 })), WS, { date: WS, min: 0 }));
    expect(total(bs)).toBe(420);
    expect(new Set(bs.map(b => b.date)).size).toBe(bs.length);
    const ls = bs.map(len);
    expect(Math.max(...ls) - Math.min(...ls)).toBeLessThanOrEqual(15);
  });

  it('wenig Zeit: wenige lange Blöcke statt vieler Mindestblöcke', () => {
    const bs = mine(planWeek(data(goal({ target: 3 })), WS, { date: WS, min: 0 }));
    expect(total(bs)).toBe(180);
    expect(bs.length).toBeLessThanOrEqual(3);
    bs.forEach(b => expect(len(b)).toBeGreaterThanOrEqual(60));
  });

  it('verteilt die Restzeit auf die restlichen Tage ab heute', () => {
    const thu = addDays(WS, 3);
    const bs = mine(planWeek(data(goal({ target: 6 })), WS, { date: thu, min: 8 * 60 }));
    expect(total(bs)).toBe(360);
    bs.forEach(b => expect(b.date >= thu).toBe(true));
    expect(bs).toHaveLength(4); // Do–So
    bs.forEach(b => expect(len(b)).toBe(90));
  });

  it('bereits erledigte Zeit zählt: nur der Rest wird verteilt', () => {
    const d = data(goal({ target: 6 }));
    d.blocks = [{ id: 'x', weekStart: WS, date: WS, start: 600, end: 780, source: { type: 'goal', id: 'g' }, status: 'done' }];
    const bs = mine(planWeek(d, WS, { date: addDays(WS, 1), min: 0 }));
    expect(total(bs)).toBe(180);
    expect(bs.length).toBeLessThanOrEqual(3);
  });

  it('Maximalblock begrenzt die Länge', () => {
    const bs = mine(planWeek(data(goal({ target: 10, maxBlock: 60, maxPerDay: 3 })), WS, { date: WS, min: 0 }));
    expect(total(bs)).toBe(600);
    bs.forEach(b => expect(len(b)).toBeLessThanOrEqual(60));
  });

  it('nimmt kleinere Blöcke (≥ Mindestblock) nur, wenn keine größere Lücke frei ist', () => {
    const d = data(goal({ target: 2, days: [0] }));
    // Montag nur Lücken von 45 min frei (Puffer 15): 7:00–7:45, 8:00–… usw.
    d.settings.buffer = 0;
    d.events = [
      { id: 'a', title: 'A', start: 7 * 60 + 45, end: 9 * 60, date: WS },
      { id: 'b', title: 'B', start: 10 * 60, end: 22 * 60, date: WS },
    ];
    const bs = mine(planWeek(d, WS, { date: WS, min: 0 }));
    expect(bs.map(len).sort((a, b) => b - a)).toEqual([60, 45]);
  });

  it('der Mindestblock bleibt Untergrenze', () => {
    const d = data(goal({ target: 2, days: [0], sessionMinutes: 60 }));
    d.settings.buffer = 0;
    d.events = [
      { id: 'a', title: 'A', start: 7 * 60 + 45, end: 9 * 60, date: WS },
      { id: 'b', title: 'B', start: 10 * 60, end: 22 * 60, date: WS },
    ];
    const bs = mine(planWeek(d, WS, { date: WS, min: 0 }));
    expect(bs.map(len)).toEqual([60]);
  });

  it('kein kurzer Rest-Block: 90 min werden ein Block statt 60 + 30 (Probelauf)', () => {
    const bs = mine(planWeek(data(goal({ target: 1.5 })), WS, { date: WS, min: 0 }));
    expect(bs.map(len)).toEqual([90]);
    const bs2 = mine(planWeek(data(goal({ target: 2.5 })), WS, { date: WS, min: 0 }));
    expect(bs2.map(len)).toEqual([75, 75]);
  });

  it('Rest unter dem Mindestblock wird auf den Mindestblock aufgerundet (kein 15-min-Block)', () => {
    const d = data(goal({ target: 4, sessionMinutes: 30 }));
    d.blocks = [{ id: 'x', weekStart: WS, date: WS, start: 600, end: 825, source: { type: 'goal', id: 'g' }, status: 'done' }];
    const bs = mine(planWeek(d, WS, { date: addDays(WS, 1), min: 0 }));
    expect(bs.map(len)).toEqual([30]);
  });

  it('Sitzungen und tägliche Routinen bleiben unverändert', () => {
    const d = data(
      goal({ id: 's', kind: 'sessions', target: 3, sessionMinutes: 30 }),
      goal({ id: 'd', kind: 'daily', target: 0, sessionMinutes: 10 }),
    );
    const bs = planWeek(d, WS, { date: WS, min: 0 });
    expect(mine(bs, 's').map(len)).toEqual([30, 30, 30]);
    expect(mine(bs, 'd')).toHaveLength(7);
    mine(bs, 'd').forEach(b => expect(len(b)).toBe(10));
  });
});

describe('Aufgaben: sinnvolle Stücke', () => {
  const task = (p: Partial<Task>): Task => ({ id: 't', title: 'T', minutes: 240, priority: 1, done: false, ...p });

  it('chunkMinutes bleibt die Blocklänge', () => {
    const d = data();
    d.tasks = [task({ chunkMinutes: 60, deadline: addDays(WS, 6) })];
    const bs = mine(planWeek(d, WS, { date: WS, min: 0 }), 't');
    expect(bs.map(len)).toEqual([60, 60, 60, 60]);
  });

  it('passt ein Stück nirgends mehr ganz, wird die größte freie Lücke genutzt statt nichts', () => {
    const d = data();
    d.settings.buffer = 0;
    d.tasks = [task({ minutes: 120, deadline: WS })];
    d.events = [{ id: 'a', title: 'A', start: 8 * 60, end: 22 * 60, date: WS }, { id: 'b', title: 'B', start: 7 * 60 + 30, end: 7 * 60 + 45, date: WS }];
    // frei: 7:00–7:30 (30), 7:45–8:00 (15); Stücke unter 30 min werden nicht erzeugt
    const bs = mine(planWeek(d, WS, { date: WS, min: 0 }), 't');
    expect(bs.map(len)).toEqual([30]);
  });
});
