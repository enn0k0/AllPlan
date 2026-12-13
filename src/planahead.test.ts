import { describe, expect, it } from 'vitest';
import { analyze, planWeeks, replan } from './scheduler';
import { emptyData } from './store';
import { Data } from './types';

const ALL = [0, 1, 2, 3, 4, 5, 6];
function base(): Data {
  const d = emptyData();
  d.events = [{ id: 'work', title: 'Arbeit', start: 540, end: 1020, weekdays: [0, 1, 2, 3, 4] }];
  d.goals = [{ id: 'sport', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'evening', days: ALL, color: '#000' }];
  return d;
}

describe('planWeeks (Planungshorizont)', () => {
  it('unter der Woche: laufende und angezeigte Woche', () => {
    expect(planWeeks({ date: '2026-12-09', min: 600 })).toEqual(['2026-12-07']);
    expect(planWeeks({ date: '2026-12-09', min: 600 }, '2026-12-21')).toEqual(['2026-12-07', '2026-12-21']);
    expect(planWeeks({ date: '2026-12-11', min: 1400 }, '2026-12-07')).toEqual(['2026-12-07']);
  });
  it('am Wochenende auch die nächste Woche (ohne Doppel)', () => {
    expect(planWeeks({ date: '2026-12-12', min: 600 })).toEqual(['2026-12-07', '2026-12-14']);
    expect(planWeeks({ date: '2026-12-13', min: 1300 }, '2026-12-14')).toEqual(['2026-12-07', '2026-12-14']);
    expect(planWeeks({ date: '2026-12-13', min: 1300 }, '2026-12-07')).toEqual(['2026-12-07', '2026-12-14']);
  });
  it('Sonntagabend: ohne Blättern stehen Blöcke für die kommende Woche', () => {
    const now = { date: '2026-12-13', min: 22 * 60 };
    const d = replan(base(), planWeeks(now, '2026-12-07'), now);
    const next = d.blocks.filter(b => b.weekStart === '2026-12-14' && b.status === 'planned');
    expect(next).toHaveLength(3);
    expect(next.every(b => b.date > now.date)).toBe(true);
  });
});

describe('Assistent: verpasste Blöcke und tägliche Routinen (Probelauf)', () => {
  const WS = '2026-12-14';
  const blk = (id: string, src: string, date: string, start: number, status: 'planned' | 'missed' | 'done' = 'missed') =>
    ({ id, weekStart: WS, date, start, end: start + 10, source: { type: 'goal' as const, id: src }, status });
  it('tägliche Routine: keine Warnung für vergangene Tage, eine Zeile für alle verpassten Blöcke', () => {
    const d = emptyData();
    d.goals = [{ id: 'm', title: 'Meditieren', kind: 'daily', target: 7, sessionMinutes: 10, window: 'morning', days: ALL, color: '#000' }];
    d.blocks = [blk('a', 'm', '2026-12-14', 420), blk('b', 'm', '2026-12-15', 420)];
    const now = { date: '2026-12-16', min: 600 };
    const out = analyze(replan(d, [WS], now), WS, now).map(i => i.text);
    expect(out.filter(t => t.includes('passen diese Woche nicht'))).toEqual([]);
    expect(out.filter(t => t.startsWith('Verpasst'))).toEqual(['Verpasst: „Meditieren“ Mo 14.12. 07:00, Di 15.12. 07:00 – tägliche Routine, vergangene Tage werden nicht nachgeholt.']);
  });
  it('heute verpasst und heute neu eingeplant: „neu eingeplant“', () => {
    const d = emptyData();
    d.goals = [{ id: 'm', title: 'Meditieren', kind: 'daily', target: 7, sessionMinutes: 10, window: 'morning', days: ALL, color: '#000' }];
    d.blocks = [blk('a', 'm', '2026-12-16', 420)];
    const now = { date: '2026-12-16', min: 600 };
    const out = analyze(replan(d, [WS], now), WS, now).map(i => i.text);
    expect(out.find(t => t.startsWith('Verpasst'))).toBe('Verpasst: „Meditieren“ Mi 16.12. 07:00 – neu eingeplant.');
  });
  it('Sitzungs-Ziel: meldet, wenn der Ersatz nicht mehr in die Woche passt', () => {
    const d = base();
    d.blocks = [blk('a', 'sport', '2026-12-14', 1080)];
    const sunday = { date: '2026-12-20', min: 600 };
    const out = analyze(replan(d, [WS], sunday), WS, sunday).map(i => i.text);
    expect(out).toContain('Verpasst: „Sport“ Mo 14.12. 18:00 – nicht mehr alles passt in diese Woche.');
    expect(out).toContain('„Sport“: 2× passen diese Woche nicht mehr in den Plan.');
  });
});

describe('Zwei Geräte planen gleichzeitig (Probelauf)', () => {
  it('doppelte, gerade begonnene Ersatzblöcke nach dem Zusammenführen: einer bleibt', () => {
    const d = base();
    d.tasks = [{ id: 't', title: 'Ummelden', minutes: 30, deadline: '2026-12-17', priority: 1, done: false }];
    const now = { date: '2026-12-20', min: 21 * 60 };
    const blk = (id: string) => ({ id, weekStart: '2026-12-14', date: '2026-12-20', start: 1260, end: 1290, source: { type: 'task' as const, id: 't' }, status: 'planned' as const });
    d.blocks = [blk('b-zwei'), blk('a-eins')];
    const out = replan(d, [WS_], now).blocks.filter(b => b.source.id === 't');
    expect(out.map(b => b.id)).toEqual(['a-eins']);
  });
  it('fixierte Blöcke werden nie zusammengelegt', () => {
    const d = base();
    const blk = (id: string) => ({ id, weekStart: '2026-12-14', date: '2026-12-16', start: 1200, end: 1260, source: { type: 'goal' as const, id: 'sport' }, status: 'planned' as const, locked: true });
    d.blocks = [blk('x'), blk('y')];
    const now = { date: '2026-12-15', min: 600 };
    expect(replan(d, [WS_], now).blocks.filter(b => b.locked).map(b => b.id).sort()).toEqual(['x', 'y']);
  });
});
const WS_ = '2026-12-14';

describe('Stunden-Ziel mit bevorzugtem Ort: gekürzter Block (Probelauf)', () => {
  it('der Rest kommt nicht direkt hinter den gekürzten Block, sondern auf andere Tage', () => {
    const d = emptyData();
    d.places = [{ id: 'uni', name: 'Uni', color: '#2f7de1' }];
    d.events = [{ id: 'w', kind: 'window', placeId: 'uni', title: 'Uni', start: 14 * 60, end: 18 * 60, weekdays: [2] }];
    d.goals = [{ id: 'th', title: 'Thesis', kind: 'hours', target: 3, sessionMinutes: 30, window: 'any', days: ALL, color: '#000', preferredPlaces: ['uni'] }];
    // Mi: vom Nutzer auf 60 min gekürzt (fixiert)
    d.blocks = [{ id: 'k', weekStart: '2026-12-14', date: '2026-12-16', start: 840, end: 900, source: { type: 'goal', id: 'th' }, status: 'planned', locked: true }];
    const now = { date: '2026-12-16', min: 600 };
    const th = replan(d, ['2026-12-14'], now).blocks.filter(b => b.source.id === 'th');
    expect(th.filter(b => b.date === '2026-12-16').map(b => b.id)).toEqual(['k']);
    expect(th.reduce((n, b) => n + b.end - b.start, 0)).toBe(180);
  });
});
