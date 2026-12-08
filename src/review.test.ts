import { describe, expect, it } from 'vitest';
import { goalStreak, reviewGoals, suggestions, weekResult } from './review';
import { emptyData } from './store';
import { addDays } from './time';
import { Block, BlockStatus, Data, Goal } from './types';

const CUR = '2026-12-07'; // aktuelle Woche (Montag)
const W1 = addDays(CUR, -7), W2 = addDays(CUR, -14), W3 = addDays(CUR, -21), W4 = addDays(CUR, -28);
const ALL = [0, 1, 2, 3, 4, 5, 6];

const sport: Goal = { id: 'sport', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'any', days: ALL, color: '#000' };
const proj: Goal = { id: 'proj', title: 'Projekt', kind: 'hours', target: 4, sessionMinutes: 60, window: 'any', days: ALL, color: '#111' };

let n = 0;
/** Erzeugt `count` Blöcke à `min` Minuten in Woche `ws` mit Status `st`. */
function blocks(g: Goal, ws: string, count: number, st: BlockStatus = 'done', min = 60): Block[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `b${n++}`, weekStart: ws, date: addDays(ws, i), start: 600, end: 600 + min, source: { type: 'goal' as const, id: g.id }, status: st,
  }));
}
const data = (goals: Goal[], bs: Block[]): Data => ({ ...emptyData(), goals, blocks: bs });

describe('weekResult', () => {
  it('null ohne Blöcke, sonst erreicht/nicht erreicht', () => {
    expect(weekResult(sport, [], W1)).toBeNull();
    expect(weekResult(sport, blocks(sport, W1, 3), W1)).toEqual({ done: 3, met: true });
    expect(weekResult(sport, [...blocks(sport, W1, 2), ...blocks(sport, W1, 1, 'missed')], W1)).toEqual({ done: 2, met: false });
  });
  it('Stunden-Ziele zählen Stunden', () => {
    expect(weekResult(proj, blocks(proj, W1, 3, 'done', 90), W1)).toEqual({ done: 4.5, met: true });
  });
});

describe('Serie', () => {
  it('zählt zusammenhängende erreichte Wochen ab der Vorwoche', () => {
    const bs = [...blocks(sport, W1, 3), ...blocks(sport, W2, 4), ...blocks(sport, W3, 1), ...blocks(sport, W4, 3)];
    expect(goalStreak(sport, bs, W1)).toBe(2);
  });
  it('Wochen ohne Blöcke beenden die Serie', () => {
    const bs = [...blocks(sport, W1, 3), ...blocks(sport, W3, 3)];
    expect(goalStreak(sport, bs, W1)).toBe(1);
  });
  it('Vorwoche nicht erreicht → 0', () => {
    expect(goalStreak(sport, [...blocks(sport, W1, 1), ...blocks(sport, W2, 3)], W1)).toBe(0);
  });
  it('Blöcke der aktuellen Woche zählen nicht', () => {
    expect(goalStreak(sport, blocks(sport, CUR, 3), W1)).toBe(0);
  });
});

describe('reviewGoals', () => {
  it('liefert erreicht vs. Ziel der Vorwoche', () => {
    const d = data([sport, proj], [...blocks(sport, W1, 2), ...blocks(sport, W1, 1, 'skipped'), ...blocks(sport, W2, 3)]);
    const r = reviewGoals(d, CUR);
    expect(r[0]).toMatchObject({ done: 2, target: 3, met: false, hasData: true, streak: 0 });
    expect(r[1]).toMatchObject({ done: 0, target: 4, met: false, hasData: false, streak: 0 });
  });
});

describe('Vorschläge', () => {
  it('3 Wochen nicht erreicht → reduzieren auf gerundeten Schnitt', () => {
    const d = data([sport], [...blocks(sport, W1, 2), ...blocks(sport, W2, 1), ...blocks(sport, W3, 2), ...blocks(sport, W3, 1, 'missed')]);
    expect(suggestions(d, CUR)).toEqual([
      { kind: 'reduce', goalId: 'sport', to: 2, text: '„Sport“ wurde 3 Wochen in Folge nicht erreicht. Ziel auf 2× reduzieren?' },
    ]);
  });
  it('mindestens 1', () => {
    const d = data([sport], [...blocks(sport, W1, 3, 'missed'), ...blocks(sport, W2, 3, 'missed'), ...blocks(sport, W3, 3, 'missed')]);
    expect(suggestions(d, CUR)[0]).toMatchObject({ kind: 'reduce', to: 1 });
  });
  it('Stunden-Ziel: Schnitt in Stunden', () => {
    const d = data([proj], [...blocks(proj, W1, 2, 'done', 90), ...blocks(proj, W2, 2), ...blocks(proj, W3, 3)]);
    // (3 + 2 + 3) / 3 = 2,67 → 3
    expect(suggestions(d, CUR)[0]).toMatchObject({ kind: 'reduce', to: 3, text: expect.stringContaining('3 h') });
  });
  it('kein Vorschlag bei weniger als 3 Wochen Daten oder gemischtem Verlauf', () => {
    expect(suggestions(data([sport], [...blocks(sport, W1, 1), ...blocks(sport, W2, 1)]), CUR)).toEqual([]);
    expect(suggestions(data([sport], [...blocks(sport, W1, 1), ...blocks(sport, W3, 1), ...blocks(sport, W4, 1)]), CUR)).toEqual([]);
    expect(suggestions(data([sport], [...blocks(sport, W1, 1), ...blocks(sport, W2, 3), ...blocks(sport, W3, 1)]), CUR)).toEqual([]);
  });
  it('3 Wochen erreicht → Lob mit Serienlänge', () => {
    const d = data([sport], [...blocks(sport, W1, 3), ...blocks(sport, W2, 3), ...blocks(sport, W3, 3), ...blocks(sport, W4, 4)]);
    expect(suggestions(d, CUR)).toEqual([{ kind: 'praise', goalId: 'sport', text: 'Stark! „Sport“ 4 Wochen in Folge erreicht.' }]);
  });
});
