import { describe, expect, it } from 'vitest';
import { archiveOld } from './archive';
import { mergeData } from './merge';
import { emptyData } from './store';
import { Block, Data } from './types';

const goal = { id: 'p', title: 'Projekt', kind: 'hours' as const, target: 3, sessionMinutes: 60, window: 'any' as const, days: [0, 1, 2, 3, 4, 5, 6], color: '#000' };
const done = (id: string, ws: string, date: string): Block =>
  ({ id, weekStart: ws, date, start: 600, end: 720, source: { type: 'goal', id: 'p' }, status: 'done' });

function data(blocks: Block[]): Data {
  return { ...emptyData(), goals: [goal], blocks };
}

describe('Verlauf und Sync', () => {
  it('zählt Blöcke einer schon archivierten Woche nicht doppelt', () => {
    const today = '2026-12-09';
    const once = archiveOld(data([done('a', '2026-09-07', '2026-09-08')]), today);
    expect(once.blocks).toHaveLength(0);
    const minutesBefore = once.history.find(w => w.weekStart === '2026-09-07')!.goals.p.minutes;
    // Ein anderes Gerät bringt per Sync denselben Block zurück
    const again = archiveOld({ ...once, blocks: [done('a', '2026-09-07', '2026-09-08')] }, today);
    expect(again.blocks).toHaveLength(0);
    expect(again.history.find(w => w.weekStart === '2026-09-07')!.goals.p.minutes).toBe(minutesBefore);
  });

  it('vereint die Verläufe beider Geräte beim Zusammenführen', () => {
    const today = '2026-12-09';
    const base = data([]);
    const local = archiveOld(data([done('a', '2026-09-07', '2026-09-08')]), today);
    const remote = archiveOld(data([done('b', '2026-09-14', '2026-09-15')]), today);
    const merged = mergeData(base, local, remote);
    expect(merged.history.map(w => w.weekStart)).toEqual(['2026-09-07', '2026-09-14']);
  });
});
