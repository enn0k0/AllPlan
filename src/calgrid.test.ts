import { describe, expect, it } from 'vitest';
import { addMonths, makeSummarizer, monthGrid, monthLabel, monthStartOf, yearLayout } from './calgrid';
import { emptyData } from './store';
import { Data } from './types';

describe('Monatsraster', () => {
  it('beginnt am Montag und enthält Rand-Tage aus Vor- und Folgemonat', () => {
    // Dezember 2026: 1.12. ist ein Dienstag, 31.12. ein Donnerstag
    const g = monthGrid('2026-12-17');
    expect(g).toHaveLength(5);
    expect(g[0][0]).toBe('2026-11-30');
    expect(g[0][1]).toBe('2026-12-01');
    expect(g[4][3]).toBe('2026-12-31');
    expect(g[4][6]).toBe('2027-01-03');
    expect(g.every(w => w.length === 7)).toBe(true);
  });
  it('hat 4 Zeilen, wenn der Monat genau aufgeht (Februar 2027 beginnt am Montag)', () => {
    const g = monthGrid('2027-02-10');
    expect(g).toHaveLength(4);
    expect(g[0][0]).toBe('2027-02-01');
    expect(g[3][6]).toBe('2027-02-28');
  });
  it('hat 6 Zeilen, wenn nötig (August 2027: 1. ist Sonntag, 31 Tage)', () => {
    const g = monthGrid('2027-08-01');
    expect(g).toHaveLength(6);
    expect(g[0][6]).toBe('2027-08-01');
    expect(g[5][1]).toBe('2027-08-31');
  });
  it('Monatsrechnung', () => {
    expect(monthStartOf('2026-12-17')).toBe('2026-12-01');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-12-10', 1)).toBe('2027-01-10');
    expect(addMonths('2026-01-10', -1)).toBe('2025-12-10');
    expect(addMonths('2026-05-10', -17)).toBe('2024-12-10');
    expect(monthLabel('2026-03-05')).toBe('März 2026');
  });
});

describe('Jahreslayout', () => {
  it('hat 12 Monate mit passendem Raster', () => {
    const y = yearLayout(2026);
    expect(y).toHaveLength(12);
    expect(y.map(m => m.start)[0]).toBe('2026-01-01');
    expect(y[11].start).toBe('2026-12-01');
    for (const m of y) {
      const inMonth = m.weeks.flat().filter(d => d.slice(0, 7) === m.start.slice(0, 7));
      expect(inMonth[0]).toBe(m.start);
      expect(new Set(inMonth).size).toBe(inMonth.length);
    }
    const days = y.flatMap(m => m.weeks.flat().filter(d => d.slice(0, 7) === m.start.slice(0, 7)));
    expect(days).toHaveLength(365);
  });
});

describe('Tageszusammenfassung', () => {
  const data: Data = {
    ...emptyData(),
    events: [
      { id: 'w', title: 'Arbeit', start: 540, end: 1020, weekdays: [0, 1, 2, 3, 4], skipDates: ['2026-12-09'] },
      { id: 'z', title: 'Zahnarzt', start: 600, end: 660, date: '2026-12-10' },
    ],
    goals: [{ id: 'g', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'any', days: [0, 1, 2, 3, 4, 5, 6], color: '#e0663a' }],
    tasks: [{ id: 't', title: 'Steuer', minutes: 60, priority: 1, done: false }],
    blocks: [
      { id: 'b1', weekStart: '2026-12-07', date: '2026-12-10', start: 1080, end: 1140, source: { type: 'goal', id: 'g' }, status: 'planned' },
      { id: 'b2', weekStart: '2026-12-07', date: '2026-12-10', start: 420, end: 480, source: { type: 'task', id: 't' }, status: 'done' },
      { id: 'b3', weekStart: '2026-12-07', date: '2026-12-10', start: 1200, end: 1260, source: { type: 'goal', id: 'g' }, status: 'skipped' },
    ],
    absences: [{ id: 'a', title: 'Urlaub', from: '2026-12-21', to: '2026-12-23' }],
    external: [
      { id: 'x1', uid: 'u', calendar: 'Privat', calendarId: 'p', color: '#00aa00', title: 'Geburtstag', date: '2026-12-10', start: 0, end: 1440, allDay: true },
      { id: 'x2', uid: 'v', calendar: 'Privat', calendarId: 'p', title: 'Essen', date: '2026-12-22', start: 1140, end: 1260, allDay: false },
    ],
  };
  const sum = makeSummarizer(data);

  it('sammelt Termine, Serien, Blöcke und Apple-Termine sortiert (ganztägig zuerst)', () => {
    const s = sum('2026-12-10'); // Donnerstag
    expect(s.entries.map(e => e.title)).toEqual(['Geburtstag', 'Steuer', 'Arbeit', 'Zahnarzt', 'Sport']);
    expect(s.entries.find(e => e.title === 'Arbeit')?.series).toBe(true);
    expect(s.entries.find(e => e.title === 'Sport')?.color).toBe('#e0663a');
    expect(s.entries.find(e => e.title === 'Steuer')?.status).toBe('done');
    expect(s.entries.find(e => e.title === 'Arbeit')?.icons.map(i => i.kind)).toEqual(['series']);
    expect(s.entries.find(e => e.title === 'Steuer')?.icons.map(i => i.kind)).toEqual(['task-done']);
    expect(s.colors).toEqual(['#00aa00', '#6b7280', 'var(--event)', '#e0663a']);
    expect(s.absence).toBeUndefined();
  });
  it('beachtet abgesagte Vorkommen, Wochenenden und Abwesenheiten', () => {
    expect(sum('2026-12-09').entries).toHaveLength(0);
    expect(sum('2026-12-12').entries).toHaveLength(0);
    const away = sum('2026-12-22');
    expect(away.absence?.title).toBe('Urlaub');
    // Serie entfällt im Urlaub, Apple-Termin bleibt sichtbar
    expect(away.entries.map(e => e.title)).toEqual(['Essen']);
    expect(away.entries[0].color).toBe('var(--event)');
  });
  it('merkt sich Ergebnisse je Tag', () => {
    expect(sum('2026-12-10')).toBe(sum('2026-12-10'));
  });
});
