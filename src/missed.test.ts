import { describe, expect, it } from 'vitest';
import { analyze, goalProgress, missedAmount, missedModeOf, replan } from './scheduler';
import { emptyData, migrate, normalize } from './store';
import { resetWeek } from './reset';
import { Block, Data, Goal, MissedMode } from './types';
import { addDays, Now } from './time';

// Feste Uhr: Woche ab Montag, 11.1.2027
const WS = '2027-01-11';
const day = (i: number) => addDays(WS, i);
const ALL = [0, 1, 2, 3, 4, 5, 6];
const h = (hh: number, mm = 0) => hh * 60 + mm;
const at = (date: string, min = h(6)): Now => ({ date, min });
const goal = (p: Partial<Goal> = {}): Goal => ({
  id: 'g', title: 'Lesen', kind: 'hours', target: 3, sessionMinutes: 60, maxBlock: 60, window: 'any', days: ALL, color: '#000', ...p,
});
const blk = (date: string, start: number, end: number, status: Block['status'], id = `${date}-${start}`, gid = 'g'): Block =>
  ({ id, weekStart: WS, date, start, end, source: { type: 'goal', id: gid }, status });
const data = (mode: MissedMode | undefined, p: Partial<Data> = {}): Data =>
  ({ ...emptyData(), ...p, settings: { ...emptyData().settings, ...(mode ? { missedMode: mode } : {}) } });
const run = (d: Data, n: Now) => replan(d, [WS], n);
const planned = (d: Data, id = 'g') => d.blocks.filter(b => b.source.id === id && b.status === 'planned');
const total = (bs: Block[]) => bs.reduce((s, b) => s + b.end - b.start, 0);
const perDay = (bs: Block[]) => Math.max(0, ...[...new Set(bs.map(b => b.date))].map(x => bs.filter(b => b.date === x).length));
const texts = (d: Data, n: Now) => analyze(d, WS, n).map(i => `${i.level} ${i.text}`);

/** Lesen 3 h (Blöcke 60 min), Mo–Mi je 60 min verpasst, jetzt Samstag früh: nur noch Sa und So. */
const missedThree = (mode?: MissedMode) =>
  data(mode, { goals: [goal()], blocks: [blk(day(0), h(18), h(19), 'missed'), blk(day(1), h(18), h(19), 'missed'), blk(day(2), h(18), h(19), 'missed')] });
const SAT = at(day(5));

describe('Einstellung „Verpasstes“', () => {
  it('Standard ist Nachholen; normalize behält nur gültige Werte (alte Daten ohne Feld bleiben unverändert)', () => {
    expect(missedModeOf(undefined)).toBe('catchup');
    expect(missedModeOf({})).toBe('catchup');
    expect(missedModeOf({ missedMode: 'gentle' })).toBe('gentle');
    expect(missedModeOf({ missedMode: 'x' as MissedMode })).toBe('catchup');
    expect(normalize({ settings: { missedMode: 'drop' } } as unknown as Data).settings.missedMode).toBe('drop');
    expect('missedMode' in normalize({ settings: { missedMode: 'bald' } } as unknown as Data).settings).toBe(false);
    expect('missedMode' in migrate({ version: 1, settings: { dayStart: 420 } }).settings).toBe(false);
    // Push-Einstellung „verpasste Blöcke melden“ ist etwas anderes und bleibt unberührt
    const n = normalize({ settings: { missedMode: 'gentle', notify: { missed: false } } } as unknown as Data).settings;
    expect([n.missedMode, n.notify?.missed]).toEqual(['gentle', false]);
  });

  it('Nachholen (Standard): alles Verpasste kommt auf Sa/So – mit Stapeln', () => {
    for (const mode of [undefined, 'catchup'] as const) {
      const d = run(missedThree(mode), SAT);
      expect(total(planned(d))).toBe(180);
      expect(perDay(planned(d))).toBe(2);
    }
  });

  it('Sanft nachholen: höchstens ein Block pro Tag, der Rest wird losgelassen – ohne Warnung', () => {
    const d = run(missedThree('gentle'), SAT);
    const bs = planned(d);
    expect(bs.map(b => b.date).sort()).toEqual([day(5), day(6)]);
    expect(total(bs)).toBe(120);
    expect(run(d, SAT).blocks).toEqual(d.blocks); // stabil
    const t = texts(d, SAT);
    expect(t.filter(x => x.startsWith('warn'))).toEqual([]);
    expect(t).toContain('info „Lesen“: 1 h diese Woche losgelassen (verpasst).');
    expect(t.find(x => x.includes('Verpasst: „Lesen“'))).toMatch(/nachgeholt, soweit Platz ist; der Rest ist losgelassen\.$/);
    // Fortschritt/Statistik: Verpasstes zählt weiter als nicht erledigt
    expect(goalProgress(d.goals[0], d.blocks)).toMatchObject({ done: 0, planned: 2, target: 3 });
  });

  it('Sanft nachholen: an den Tagen mit dem meisten Platz, maxBlock und Tageslimit gelten', () => {
    // Samstag fast voll (nur 45 min frei), Sonntag frei: der Mindestblock (60) passt nur Sonntag
    const d0 = { ...missedThree('gentle'), events: [{ id: 'e', title: 'Ausflug', date: day(5), start: h(7, 45), end: h(22) }] };
    const d = run(d0, SAT);
    expect(planned(d).map(b => [b.date, b.end - b.start])).toEqual([[day(6), 60]]);
    expect(texts(d, SAT)).toContain('info „Lesen“: 2 h diese Woche losgelassen (verpasst).');
    // Tageslimit: Sonntag nur 30 min erlaubt → nichts nachzuholen (Mindestblock 60)
    const lim = run({ ...d0, settings: { ...d0.settings, maxPerDay: 30 } }, SAT);
    expect(planned(lim)).toEqual([]);
    expect(texts(lim, SAT).filter(x => x.startsWith('warn'))).toEqual([]);
  });

  it('Sanft nachholen: was ohne Verpasstes schon nicht passt, wird weiter gemeldet', () => {
    // Ziel 5 h, 1 h verpasst, nur noch Sa/So mit je 60 min → 2 h geplant, 1 h losgelassen, 2 h passen nicht
    const d0 = data('gentle', {
      goals: [goal({ target: 5 })],
      blocks: [blk(day(0), h(18), h(19), 'missed')],
      events: [{ id: 'sa', title: 'x', date: day(5), start: h(8, 15), end: h(22) }, { id: 'so', title: 'x', date: day(6), start: h(8, 15), end: h(22) }],
    });
    const d = run(d0, SAT);
    expect(total(planned(d))).toBe(120);
    const t = texts(d, SAT);
    expect(t).toContain('warn „Lesen“: 2 h passen diese Woche nicht mehr in den Plan.');
    expect(t).toContain('info „Lesen“: 1 h diese Woche losgelassen (verpasst).');
  });

  it('Verfällt: kein Ersatz, der Bedarf sinkt um das Verpasste; nur „verfällt“ im Assistenten', () => {
    const d = run(missedThree('drop'), SAT);
    expect(planned(d)).toEqual([]);
    const t = texts(d, SAT);
    expect(t.filter(x => x.startsWith('warn'))).toEqual([]);
    expect(t.some(x => x.includes('losgelassen'))).toBe(false);
    expect(t).toContain('info Verpasst: „Lesen“ Mo 11.1. 18:00, Di 12.1. 18:00, Mi 13.1. 18:00 – verfällt, wird nicht nachgeholt.');
    expect(goalProgress(d.goals[0], d.blocks)).toMatchObject({ done: 0, planned: 0, target: 3 });
    // ein Teil verpasst: der Rest bleibt, wie er war
    const one = data('drop', { goals: [goal()] });
    const p = run(one, at(day(0)));
    const first = planned(p)[0];
    const now = at(first.date, first.end + 30);
    const q = run(p, now);
    expect(total(planned(q))).toBe(120);
    expect(planned(q).map(b => b.id).sort()).toEqual(planned(p).filter(b => b.id !== first.id).map(b => b.id).sort());
  });

  it('Einheiten-Ziel: Verfällt plant nur den Rest, Sanft nachholen auf Tage ohne Einheit', () => {
    const base = (mode: MissedMode) => data(mode, {
      goals: [goal({ kind: 'sessions', target: 3, title: 'Sport' })],
      blocks: [blk(day(0), h(18), h(19), 'missed'), blk(day(1), h(18), h(19), 'missed')],
    });
    const n = at(day(2));
    expect(planned(run(base('drop'), n))).toHaveLength(1);
    const g = run(base('gentle'), n);
    expect(planned(g)).toHaveLength(3);
    expect(perDay(planned(g))).toBe(1);
    expect(missedAmount(g, g.goals[0], WS)).toBe(2);
    // Sonntag früh: nur noch ein Tag → die eine offene Einheit, beide verpassten losgelassen
    const sun = at(day(6));
    const gs = run(base('gentle'), sun);
    expect(planned(gs)).toHaveLength(1);
    expect(texts(gs, sun)).toContain('info „Sport“: 2× diese Woche losgelassen (verpasst).');
    expect(texts(gs, sun).filter(x => x.startsWith('warn'))).toEqual([]);
  });

  it('Tägliche Routine: Nachholen ersetzt heute einmal, Sanft/Verfällt nicht (der Tag ist weg), ohne Warnung', () => {
    const med = goal({ id: 'm', title: 'Meditieren', kind: 'daily', target: 1, sessionMinutes: 10, maxBlock: undefined });
    const base = (mode?: MissedMode) => data(mode, { goals: [med], blocks: [blk(day(2), h(7), h(7, 10), 'planned', 'b1', 'm')] });
    const n = at(day(2), h(8));
    const today = (d: Data) => planned(d, 'm').filter(b => b.date === day(2));
    expect(today(run(base(), n))).toHaveLength(1);
    for (const mode of ['gentle', 'drop'] as const) {
      const d = run(base(mode), n);
      expect(today(d)).toEqual([]);
      expect(planned(d, 'm').map(b => b.date)).toEqual([day(3), day(4), day(5), day(6)]);
      expect(texts(d, n).filter(x => x.startsWith('warn'))).toEqual([]);
    }
  });

  it('Pausierter Tag: Verpasstes dort zählt nicht als verpasst – die Zeit wandert wie bei jeder Pause', () => {
    const d0 = { ...missedThree('drop'), pauses: [{ id: `day:${day(2)}`, kind: 'day' as const, date: day(2) }] };
    expect(missedAmount(d0, d0.goals[0], WS)).toBe(2);
    expect(total(planned(run(d0, SAT)))).toBe(60);
  });

  it('„Neu planen…“ (Woche) verhält sich wie die Einstellung: Verpasstes bleibt und wird je nach Einstellung (nicht) ersetzt', () => {
    const counts = (mode?: MissedMode) => {
      const d = run(missedThree(mode), SAT);
      return total(planned(run(resetWeek(d, WS, SAT), SAT)));
    };
    expect(counts()).toBe(180);
    expect(counts('gentle')).toBe(120);
    expect(counts('drop')).toBe(0);
  });
});
