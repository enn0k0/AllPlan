import { describe, expect, it } from 'vitest';
import { analyze, effectiveTarget, eventSpan, goalProgress, planWeek } from './scheduler';
import { emptyData, normalize, sampleData } from './store';
import { Block, Data, Goal } from './types';
import { addDays, weekdayOf } from './time';

const WS = '2026-11-30'; // Montag
const PREV = '2026-11-23';
const ALL = [0, 1, 2, 3, 4, 5, 6];
const NOW = { date: WS, min: 0 };

const goal = (p: Partial<Goal>): Goal => ({
  id: 'g', title: 'Ziel', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'any', days: ALL, color: '#000', ...p,
});
const data = (...goals: Goal[]): Data => ({ ...emptyData(), goals });
const goalBlocks = (bs: Block[], id = 'g') => bs.filter(b => b.source.id === id && b.status === 'planned');
let n = 0;
const blk = (p: Partial<Block>): Block => ({
  id: `b${n++}`, weekStart: PREV, date: PREV, start: 600, end: 660, source: { type: 'goal', id: 'g' }, status: 'done', ...p,
});
const dayIdx = (b: Block) => weekdayOf(b.date);

describe('noConsecutive', () => {
  it('plant nie an aufeinanderfolgenden Tagen', () => {
    const bs = goalBlocks(planWeek(data(goal({ target: 4, noConsecutive: true })), WS, NOW));
    expect(bs).toHaveLength(4);
    const idx = bs.map(dayIdx).sort();
    for (let i = 1; i < idx.length; i++) expect(idx[i] - idx[i - 1]).toBeGreaterThan(1);
  });

  it('lässt Einheiten ungeplant, wenn es nicht passt, und analyze warnt', () => {
    const d = data(goal({ target: 5, noConsecutive: true }));
    d.blocks = planWeek(d, WS, NOW);
    expect(goalBlocks(d.blocks)).toHaveLength(4);
    expect(analyze(d, WS, NOW).some(i => i.level === 'warn' && i.text.includes('1×'))).toBe(true);
  });

  it('berücksichtigt den Sonntag der Vorwoche', () => {
    const d = data(goal({ target: 1, noConsecutive: true }));
    d.blocks = [blk({ date: addDays(WS, -1), status: 'done' })];
    const bs = goalBlocks(planWeek(d, WS, NOW));
    expect(bs).toHaveLength(1);
    expect(bs[0].date).not.toBe(WS);
  });
});

describe('earliest / latest', () => {
  it('hält harte Zeitgrenzen ein, das Fenster bleibt weich', () => {
    const d = data(goal({ target: 3, window: 'evening', earliest: 8 * 60, latest: 18 * 60 }));
    const bs = goalBlocks(planWeek(d, WS, NOW));
    expect(bs).toHaveLength(3);
    bs.forEach(b => { expect(b.start).toBeGreaterThanOrEqual(17 * 60); expect(b.end).toBeLessThanOrEqual(18 * 60); });
  });

  it('plant nicht, wenn der Zeitrahmen zu klein ist', () => {
    const d = data(goal({ target: 1, earliest: 600, latest: 630 }));
    expect(goalBlocks(planWeek(d, WS, NOW))).toHaveLength(0);
  });
});

describe('preferredDays', () => {
  it('probiert bevorzugte Tage zuerst', () => {
    const bs = goalBlocks(planWeek(data(goal({ target: 2, preferredDays: [5, 6] })), WS, NOW));
    expect(bs.map(dayIdx).sort()).toEqual([5, 6]);
  });

  it('weicht aus, wenn bevorzugte Tage nicht reichen', () => {
    const bs = goalBlocks(planWeek(data(goal({ target: 3, preferredDays: [2] })), WS, NOW));
    expect(bs).toHaveLength(3);
    expect(bs.map(dayIdx)).toContain(2);
  });
});

describe('maxPerDay pro Ziel', () => {
  it('begrenzt Stunden-Blöcke pro Tag', () => {
    const d = data(goal({ kind: 'hours', target: 6, sessionMinutes: 60, maxBlock: 60, days: [0, 1], maxPerDay: 2 }));
    const bs = goalBlocks(planWeek(d, WS, NOW));
    expect(bs).toHaveLength(4);
    for (const day of [WS, addDays(WS, 1)]) expect(bs.filter(b => b.date === day)).toHaveLength(2);
  });
});

describe('tägliche Routine', () => {
  it('plant an jedem erlaubten Tag genau eine Einheit', () => {
    const d = data(goal({ kind: 'daily', target: 0, sessionMinutes: 10, days: [0, 1, 2, 3, 4] }));
    const bs = goalBlocks(planWeek(d, WS, NOW));
    expect(bs.map(dayIdx).sort()).toEqual([0, 1, 2, 3, 4]);
    bs.forEach(b => expect(b.end - b.start).toBe(10));
  });

  it('goalProgress zählt Einheiten und das Ziel sind die erlaubten Tage', () => {
    const g = goal({ kind: 'daily', target: 0, sessionMinutes: 10, days: [0, 2, 4] });
    const p = goalProgress(g, [blk({ weekStart: WS, date: WS, status: 'done' }), blk({ weekStart: WS, date: addDays(WS, 2), status: 'planned' })]);
    expect(p).toEqual({ done: 1, planned: 1, target: 3 });
    expect(goalProgress(g, [], 5).target).toBe(5);
  });

  it('analyze warnt bei fehlenden Tagen, freie Tage zählen nicht', () => {
    const d = data(goal({ kind: 'daily', target: 0, sessionMinutes: 10 }));
    d.settings.freeDays = [6];
    expect(effectiveTarget(d, d.goals[0], WS)).toBe(6);
    expect(analyze(d, WS, NOW).some(i => i.text.includes('6×'))).toBe(true);
    d.blocks = planWeek(d, WS, NOW);
    expect(goalBlocks(d.blocks)).toHaveLength(6);
    expect(analyze(d, WS, NOW).filter(i => i.level === 'warn')).toHaveLength(0);
  });
});

describe('Fahrtzeiten', () => {
  it('eventSpan enthält Anfahrt und Rückweg', () => {
    expect(eventSpan({ id: 'e', title: 'x', start: 600, end: 660, travelBefore: 20, travelAfter: 30 })).toEqual({ start: 580, end: 690 });
    expect(eventSpan({ id: 'e', title: 'x', start: 600, end: 660 })).toEqual({ start: 600, end: 660 });
  });

  it('plant nicht in die Fahrtzeit (plus Puffer)', () => {
    const d = data(goal({ target: 1, sessionMinutes: 60, days: [0] }));
    d.settings.dayStart = 8 * 60;
    d.events = [{ id: 'e', title: 'Arzt', start: 10 * 60, end: 11 * 60, date: WS, travelBefore: 60, travelAfter: 60 }];
    const [b] = goalBlocks(planWeek(d, WS, NOW));
    // 8:00–9:00 kollidiert mit Anfahrt ab 9:00 minus Puffer → frühester Start nach Rückweg + Puffer: 12:15
    expect(b.start).toBe(12 * 60 + 15);
  });

  it('analyze erkennt Überschneidungen inklusive Fahrtzeit', () => {
    const d = emptyData();
    d.events = [
      { id: 'a', title: 'Arbeit', start: 540, end: 1020, date: WS },
      { id: 'z', title: 'Zahnarzt', start: 1035, end: 1080, date: WS, travelBefore: 20 },
    ];
    const issues = analyze(d, WS, NOW);
    expect(issues.some(i => i.level === 'error' && i.text.includes('Zahnarzt') && i.text.includes('Fahrtzeit'))).toBe(true);
    d.events[1].travelBefore = 10;
    expect(analyze(d, WS, NOW).some(i => i.level === 'error')).toBe(false);
  });
});

describe('Verpasstes übertragen', () => {
  it('addiert den Fehlbetrag der Vorwoche (höchstens 1× das Ziel)', () => {
    const g = goal({ target: 3, carryOver: true });
    const d = data(g);
    expect(effectiveTarget(d, g, WS)).toBe(3); // keine Blöcke in der Vorwoche
    d.blocks = [blk({ status: 'done' }), blk({ status: 'missed' })];
    expect(effectiveTarget(d, g, WS)).toBe(5);
    expect(effectiveTarget(d, { ...g, carryOver: false }, WS)).toBe(3);
    d.blocks = [blk({ status: 'missed' })];
    expect(effectiveTarget(d, g, WS)).toBe(6);
    d.blocks = [blk({ status: 'missed', weekStart: '2026-11-16', date: '2026-11-16' })]; // nicht die direkte Vorwoche
    expect(effectiveTarget(d, g, WS)).toBe(3);
  });

  it('planWeek und analyze nutzen das effektive Ziel', () => {
    const g = goal({ kind: 'hours', target: 2, sessionMinutes: 60, carryOver: true });
    const d = data(g);
    d.blocks = [blk({ status: 'done', start: 600, end: 630 })];
    expect(effectiveTarget(d, g, WS)).toBe(3.5);
    d.blocks = [...d.blocks, ...planWeek(d, WS, NOW)];
    expect(goalBlocks(d.blocks).reduce((s, b) => s + b.end - b.start, 0)).toBe(210);
    expect(analyze(d, WS, NOW).filter(i => i.level === 'warn')).toHaveLength(0);
  });
});

describe('freie Tage', () => {
  it('plant an freien Tagen weder Ziele noch Aufgaben', () => {
    const d = data(goal({ target: 7 }), goal({ id: 'h', kind: 'hours', target: 10 }));
    d.tasks = [{ id: 't', title: 'T', minutes: 600, priority: 2, done: false }];
    d.settings.freeDays = [5, 6];
    d.events = [{ id: 'e', title: 'Fest', start: 600, end: 660, weekdays: [6] }];
    const bs = planWeek(d, WS, NOW);
    expect(bs.length).toBeGreaterThan(0);
    bs.forEach(b => expect([5, 6]).not.toContain(dayIdx(b)));
  });

  it('normalize ergänzt freeDays für alte Daten', () => {
    const old = { ...emptyData(), settings: { dayStart: 420, dayEnd: 1320, buffer: 15, maxPerDay: 300, remindMin: 10 } };
    expect(normalize(old as unknown as Partial<Data>).settings.freeDays).toEqual([]);
  });
});

describe('sampleData', () => {
  it('enthält die neuen Beispiele', () => {
    const d = sampleData();
    expect(d.goals.find(g => g.title === 'Sport')?.noConsecutive).toBe(true);
    expect(d.goals.find(g => g.kind === 'daily')?.sessionMinutes).toBe(10);
    expect(d.events.find(e => e.title === 'Zahnarzt')?.travelBefore).toBe(20);
  });
});
