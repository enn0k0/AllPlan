import { describe, expect, it } from 'vitest';
import { planWeeks, replan } from './scheduler';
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
