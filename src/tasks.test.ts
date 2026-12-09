import { describe, expect, it } from 'vitest';
import { planWeek } from './scheduler';
import { emptyData } from './store';
import { Block, Data, Task } from './types';

const WS = '2026-11-30'; // Montag
const MON = { date: WS, min: 0 };

function data(...tasks: Task[]): Data {
  const d = emptyData();
  d.tasks = tasks;
  return d;
}
const task = (p: Partial<Task> = {}): Task => ({ id: 't', title: 'Bericht', minutes: 360, priority: 2, done: false, ...p });
const taskBlocks = (bs: Block[]) => bs.filter(b => b.source.type === 'task' && b.status === 'planned');
const total = (bs: Block[]) => bs.reduce((s, b) => s + b.end - b.start, 0);

describe('Aufgaben planen', () => {
  it('verteilt Blöcke auf verschiedene Tage, beginnend ab heute', () => {
    const d = data(task({ deadline: '2026-12-04' })); // Fr
    const bs = taskBlocks(planWeek(d, WS, MON));
    expect(total(bs)).toBe(360);
    expect(bs).toHaveLength(3);
    expect(new Set(bs.map(b => b.date)).size).toBe(3);
    expect(bs[0].date).toBe(WS);
    bs.forEach(b => expect(b.date < '2026-12-04').toBe(true));
  });

  it('legt keinen Block auf den Deadline-Tag, wenn es vermeidbar ist', () => {
    const d = data(task({ minutes: 240, deadline: '2026-12-02' })); // Mi
    const bs = taskBlocks(planWeek(d, WS, MON));
    expect(total(bs)).toBe(240);
    expect(new Set(bs.map(b => b.date))).toEqual(new Set(['2026-11-30', '2026-12-01']));
  });

  it('nutzt den Deadline-Tag, wenn vorher nicht genug Platz ist', () => {
    const d = data(task({ minutes: 240, deadline: '2026-12-01' })); // Di
    d.events = [{ id: 'e', title: 'Termin', start: 7 * 60, end: 21 * 60, date: WS }];
    const bs = taskBlocks(planWeek(d, WS, MON));
    expect(total(bs)).toBe(240);
    bs.forEach(b => expect(b.date).toBe('2026-12-01'));
  });

  it('legt mehrere Blöcke an einen Tag, wenn nicht genug Tage frei sind', () => {
    const d = data(task({ minutes: 240, chunkMinutes: 60, deadline: '2026-12-02' }));
    const bs = taskBlocks(planWeek(d, WS, MON));
    expect(total(bs)).toBe(240);
    expect(bs).toHaveLength(4);
    bs.forEach(b => expect(b.date < '2026-12-02').toBe(true));
  });

  it('ohne Deadline wird bis zum Wochenende verteilt', () => {
    const d = data(task({ minutes: 420, chunkMinutes: 60 }));
    const bs = taskBlocks(planWeek(d, WS, MON));
    expect(bs).toHaveLength(7);
    expect(new Set(bs.map(b => b.date)).size).toBe(7);
  });

  it('respektiert chunkMinutes; kleine Aufgaben bleiben ein Block', () => {
    const bs = taskBlocks(planWeek(data(task({ minutes: 150, chunkMinutes: 45 })), WS, MON));
    expect(bs.map(b => b.end - b.start).sort((a, b) => a - b)).toEqual([15, 45, 45, 45]);
    const one = taskBlocks(planWeek(data(task({ minutes: 90 })), WS, MON));
    expect(one).toHaveLength(1);
  });

  it('spread=false packt so früh wie möglich am selben Tag', () => {
    const d = data(task({ minutes: 240, spread: false, deadline: '2026-12-04' }));
    const bs = taskBlocks(planWeek(d, WS, MON));
    expect(total(bs)).toBe(240);
    expect(bs).toHaveLength(2);
    bs.forEach(b => expect(b.date).toBe(WS));
    expect(bs[0].start).toBe(d.settings.dayStart);
  });

  it('bevorzugt die Tageszeit (window) und weicht notfalls aus', () => {
    const d = data(task({ minutes: 240, window: 'evening' }));
    const bs = taskBlocks(planWeek(d, WS, MON));
    expect(total(bs)).toBe(240);
    bs.forEach(b => expect(b.start).toBeGreaterThanOrEqual(17 * 60));
    // Abends belegt: dann außerhalb des Fensters.
    const d2 = data(task({ minutes: 60, window: 'evening', deadline: WS }));
    d2.events = [{ id: 'e', title: 'Abend', start: 16 * 60, end: 23 * 60, date: WS }];
    const bs2 = taskBlocks(planWeek(d2, WS, MON));
    expect(bs2).toHaveLength(1);
    expect(bs2[0].date).toBe(WS);
    expect(bs2[0].end).toBeLessThanOrEqual(16 * 60);
  });

  it('plant überfällige Aufgaben sofort und am Stück', () => {
    const now = { date: '2026-12-02', min: 8 * 60 };
    const d = data(task({ minutes: 240, deadline: '2026-11-28', window: 'evening' }));
    const bs = taskBlocks(planWeek(d, WS, now));
    expect(total(bs)).toBe(240);
    bs.forEach(b => expect(b.date).toBe('2026-12-02'));
    expect(Math.min(...bs.map(b => b.start))).toBe(8 * 60);
  });

  it('hält freie Tage und maxPerDay ein', () => {
    const d = data(task({ minutes: 600, chunkMinutes: 120 }));
    d.settings.freeDays = [5, 6];
    d.settings.maxPerDay = 120;
    const bs = taskBlocks(planWeek(d, WS, MON));
    expect(total(bs)).toBe(600);
    expect(new Set(bs.map(b => b.date)).size).toBe(5);
    bs.forEach(b => expect(b.date <= '2026-12-04').toBe(true));
  });

  it('dringende Aufgaben kommen vor Zielen', () => {
    const d = data(task({ minutes: 120, deadline: WS }));
    d.settings.maxPerDay = 120;
    d.goals = [{ id: 'g', title: 'Ziel', kind: 'daily', target: 0, sessionMinutes: 60, window: 'any', days: [0], color: '#000' }];
    const bs = planWeek(d, WS, MON).filter(b => b.date === WS);
    expect(bs.map(b => b.source.type)).toEqual(['task']);
  });
});
