import { describe, expect, it } from 'vitest';
import { activeEvents, analyze, planWeek } from './scheduler';
import { emptyData } from './store';
import { Block, Data } from './types';

const WS = '2026-11-30'; // Montag
const ALL = [0, 1, 2, 3, 4, 5, 6];

function base(): Data {
  const d = emptyData();
  d.events = [{ id: 'work', title: 'Arbeit', start: 540, end: 1020, weekdays: [0, 1, 2, 3, 4] }];
  d.goals = [{ id: 'sport', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'evening', days: ALL, color: '#000' }];
  return d;
}

const noClash = (d: Data, blocks: Block[]) => {
  for (const b of blocks)
    for (const e of activeEvents(d, b.date))
      expect(b.start >= e.end + d.settings.buffer || b.end <= e.start - d.settings.buffer).toBe(true);
  for (const a of blocks) for (const b of blocks)
    if (a !== b && a.date === b.date) expect(a.end <= b.start || b.end <= a.start).toBe(true);
};

describe('planWeek', () => {
  it('verteilt Sitzungen auf verschiedene Tage ohne Überschneidung', () => {
    const d = base();
    const blocks = planWeek(d, WS, { date: WS, min: 0 });
    expect(blocks).toHaveLength(3);
    expect(new Set(blocks.map(b => b.date)).size).toBe(3);
    blocks.forEach(b => expect(b.start).toBeGreaterThanOrEqual(17 * 60));
    noClash(d, blocks);
  });

  it('markiert vergangene Blöcke als verpasst und plant Ersatz', () => {
    const d = base();
    d.blocks = [{ id: 'x', weekStart: WS, date: WS, start: 1080, end: 1140, source: { type: 'goal', id: 'sport' }, status: 'planned' }];
    const blocks = planWeek(d, WS, { date: '2026-12-01', min: 0 });
    expect(blocks.find(b => b.id === 'x')?.status).toBe('missed');
    const planned = blocks.filter(b => b.status === 'planned');
    expect(planned).toHaveLength(3);
    planned.forEach(b => expect(b.date >= '2026-12-01').toBe(true));
  });

  it('plant Aufgaben vor der Deadline und splittet lange Aufgaben', () => {
    const d = base();
    d.tasks = [{ id: 't', title: 'Steuer', minutes: 180, deadline: '2026-12-02', priority: 1, done: false }];
    const blocks = planWeek(d, WS, { date: WS, min: 0 }).filter(b => b.source.type === 'task');
    expect(blocks.reduce((s, b) => s + b.end - b.start, 0)).toBe(180);
    blocks.forEach(b => expect(b.date <= '2026-12-02').toBe(true));
    noClash(d, blocks);
  });

  it('meldet überschneidende Termine', () => {
    const d = base();
    d.events.push({ id: 'arzt', title: 'Arzt', start: 600, end: 660, date: WS });
    const issues = analyze(d, WS, { date: WS, min: 0 });
    expect(issues.some(i => i.level === 'error' && i.text.includes('Arzt'))).toBe(true);
  });
});
