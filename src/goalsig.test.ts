import { describe, expect, it } from 'vitest';
import { goalSig, replan } from './scheduler';
import { emptyData } from './store';
import { Block, Data, Goal } from './types';
import { addDays, Now, weekdayOf } from './time';

// Woche ab Montag, 30.11.2026; geplant wird Montag früh
const WS = '2026-11-30';
const MO = WS;
const ALL = [0, 1, 2, 3, 4, 5, 6];
const h = (hh: number, mm = 0) => hh * 60 + mm;
const at = (date: string, min = h(7)): Now => ({ date, min });
const goal = (p: Partial<Goal>): Goal => ({
  id: 'g', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'any', days: ALL, color: '#000', ...p,
});
const data = (p: Partial<Data> = {}): Data => ({ ...emptyData(), ...p });
const run = (d: Data, n: Now) => replan(d, [WS], n);
const of = (bs: Block[], id: string) => bs.filter(b => b.source.id === id && b.status === 'planned');
const days = (bs: Block[]) => bs.map(b => weekdayOf(b.date)).sort();
const pos = (bs: Block[]) => bs.map(b => `${b.id} ${b.date} ${b.start}-${b.end}`).sort();
const setGoal = (d: Data, id: string, p: Partial<Goal>): Data => ({ ...d, goals: d.goals.map(g => (g.id === id ? { ...g, ...p } : g)) });

describe('Ziel-Einstellungen geändert: sofort neu verteilen (goalSig)', () => {
  it('Fingerabdruck: nur verteilungsrelevante Felder, Reihenfolge der Listen egal', () => {
    const g = goal({});
    expect(goalSig(g)).toBe(goalSig({ ...g, title: 'Anders', color: '#fff', notes: 'x' }));
    expect(goalSig({ ...g, days: [6, 5, 4, 3, 2, 1, 0] })).toBe(goalSig(g));
    for (const p of [{ preferredDays: [1] }, { days: [0, 1] }, { window: 'evening' as const }, { earliest: h(8) }, { latest: h(20) },
      { preferredPlaces: ['uni'] }, { excludedPlaces: ['uni'] }, { maxBlock: 90 }, { maxPerDay: 2 }, { sessionMinutes: 45 },
      { noConsecutive: true }, { target: 4 }])
      expect(goalSig({ ...g, ...p }), JSON.stringify(p)).not.toBe(goalSig(g));
  });

  it('stempelt geplante Zielblöcke', () => {
    const d = run(data({ goals: [goal({})] }), at(MO));
    const bs = of(d.blocks, 'g');
    expect(bs).toHaveLength(3);
    bs.forEach(b => expect(b.sig).toBe(goalSig(d.goals[0])));
  });

  it('bevorzugte Wochentage geändert: Ziel landet sofort auf den neuen Tagen, andere Ziele bleiben', () => {
    // ohne Montag (heute), damit die Regel „heute bleibt“ hier nicht greift
    const wd = [1, 2, 3, 4, 5, 6];
    let d = run(data({ goals: [goal({ days: wd }), goal({ id: 'r', title: 'Lesen', target: 2, sessionMinutes: 30 })] }), at(MO));
    const before = days(of(d.blocks, 'g'));
    const other = pos(of(d.blocks, 'r'));
    // Wochentage wählen, die bisher nicht belegt sind (mit Lücken, wegen der Abstandsregel)
    const want = wd.filter(x => !before.includes(x)).slice(0, 3);
    expect(want).toHaveLength(3);
    d = run(setGoal(d, 'g', { preferredDays: want }), at(MO, h(7, 5)));
    expect(days(of(d.blocks, 'g'))).toEqual(want);
    expect(pos(of(d.blocks, 'r'))).toEqual(other);
    // erneutes Planen ändert nichts mehr (stabil)
    const again = run(d, at(MO, h(7, 10)));
    expect(pos(of(again.blocks, 'g'))).toEqual(pos(of(d.blocks, 'g')));
  });

  it('heute bleibt: liegt heute schon ein Block, bleibt er; verteilt wird ab morgen', () => {
    let d = run(data({ goals: [goal({ target: 3 })] }), at(MO));
    const today = of(d.blocks, 'g').filter(b => b.date === MO);
    expect(today).toHaveLength(1);
    d = run(setGoal(d, 'g', { preferredDays: [2, 4] }), at(MO, h(7, 5)));
    const bs = of(d.blocks, 'g');
    expect(bs.filter(b => b.date === MO).map(b => b.id)).toEqual(today.map(b => b.id));
    expect(days(bs)).toEqual([0, 2, 4]);
  });

  it('Stunden-Ziel: Tageszeit und Blocklänge geändert → neu verteilt; ohne Änderung stabil', () => {
    const hours = goal({ id: 'th', title: 'Thesis', kind: 'hours', target: 4, sessionMinutes: 30 });
    let d = run(data({ goals: [hours] }), at(MO));
    const first = pos(of(d.blocks, 'th'));
    expect(pos(of(run(d, at(MO, h(7, 5))).blocks, 'th'))).toEqual(first);
    d = run(setGoal(d, 'th', { maxBlock: 60 }), at(MO, h(7, 5)));
    const bs = of(d.blocks, 'th');
    expect(bs.reduce((s, b) => s + b.end - b.start, 0)).toBe(240);
    bs.forEach(b => expect(b.end - b.start).toBeLessThanOrEqual(60));
  });

  it('Blöcke ohne Fingerabdruck (alter Stand) gelten als passend: kein Umräumen', () => {
    let d = run(data({ goals: [goal({})] }), at(MO));
    d = { ...d, blocks: d.blocks.map(b => { const c = { ...b }; delete c.sig; return c; }) };
    const p0 = pos(of(d.blocks, 'g'));
    const n = run(d, at(MO, h(7, 5)));
    expect(pos(of(n.blocks, 'g'))).toEqual(p0);
    of(n.blocks, 'g').forEach(b => expect(b.sig).toBe(goalSig(n.goals[0])));
  });

  it('nur Titel/Farbe geändert: nichts wird verschoben', () => {
    let d = run(data({ goals: [goal({})] }), at(MO));
    const p0 = pos(of(d.blocks, 'g'));
    d = run(setGoal(d, 'g', { title: 'Laufen', color: '#123456' }), at(MO, h(7, 5)));
    expect(pos(of(d.blocks, 'g'))).toEqual(p0);
  });
});
