import type { Data } from '../../src/types';

export function sampleData(): Data {
  return {
    version: 1,
    events: [],
    goals: [{ id: 'g1', title: 'Sport, Laufen; draußen', location: 'Stadtpark', alarms: [10] }],
    tasks: [{ id: 't1', title: 'Steuer', notes: 'Belege sortieren' }],
    blocks: [
      { id: 'b1', weekStart: '2026-12-07', date: '2026-12-10', start: 18 * 60, end: 19 * 60, source: { type: 'goal', id: 'g1' }, status: 'planned' },
      { id: 'b2', weekStart: '2026-12-07', date: '2026-12-11', start: 9 * 60, end: 10 * 60 + 30, source: { type: 'task', id: 't1' }, status: 'done' },
    ],
    settings: { defaultAlarms: [5] },
  };
}
