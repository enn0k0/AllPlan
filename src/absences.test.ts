import { describe, expect, it } from 'vitest';
import { absenceOn, activeEvents, analyze, effectiveTarget, goalProgress, planWeek } from './scheduler';
import { buildBriefing, briefingText } from './briefing';
import { emptyData, normalize } from './store';
import { Absence, Data, Goal } from './types';
import { addDays } from './time';

const WS = '2026-11-30'; // Montag
const PREV = '2026-11-23';
const ALL = [0, 1, 2, 3, 4, 5, 6];
const NOW = { date: WS, min: 0 };

const goal = (p: Partial<Goal>): Goal => ({
  id: 'g', title: 'Ziel', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'any', days: ALL, color: '#000', ...p,
});
const away = (from: string, to: string, p: Partial<Absence> = {}): Absence => ({ id: `a${from}`, title: 'Urlaub', from, to, ...p });
const data = (goals: Goal[], absences: Absence[] = []): Data => ({ ...emptyData(), goals, absences });
const work = { id: 'w', title: 'Arbeit', start: 9 * 60, end: 17 * 60, weekdays: [0, 1, 2, 3, 4] };
// Mo–Mi abwesend
const MO_MI = away(WS, addDays(WS, 2));

describe('activeEvents', () => {
  it('lässt wöchentliche Termine an Abwesenheitstagen weg, einmalige bleiben', () => {
    const d = data([], [MO_MI]);
    d.events = [work, { id: 'z', title: 'Zahnarzt', start: 600, end: 660, date: addDays(WS, 1) }];
    expect(activeEvents(d, WS)).toEqual([]);
    expect(activeEvents(d, addDays(WS, 1)).map(e => e.id)).toEqual(['z']);
    expect(activeEvents(d, addDays(WS, 3)).map(e => e.id)).toEqual(['w']); // Donnerstag: wieder Arbeit
  });

  it('skipRecurring: false behält wöchentliche Termine', () => {
    const d = data([], [{ ...MO_MI, skipRecurring: false }]);
    d.events = [work];
    expect(activeEvents(d, WS).map(e => e.id)).toEqual(['w']);
  });

  it('absenceOn: von und bis sind inklusive', () => {
    const d = data([], [MO_MI]);
    expect(absenceOn(d, addDays(WS, -1))).toBeUndefined();
    expect(absenceOn(d, WS)?.title).toBe('Urlaub');
    expect(absenceOn(d, addDays(WS, 2))?.title).toBe('Urlaub');
    expect(absenceOn(d, addDays(WS, 3))).toBeUndefined();
  });
});

describe('planWeek mit Abwesenheit', () => {
  it('legt keine Blöcke auf Abwesenheitstage (Ziele und Aufgaben)', () => {
    const d = data([goal({ target: 4, sessionMinutes: 60 })], [MO_MI]);
    d.tasks = [{ id: 't', title: 'Aufgabe', minutes: 240, priority: 1, done: false }];
    const bs = planWeek(d, WS, NOW);
    expect(bs.length).toBeGreaterThan(0);
    for (const b of bs) expect(b.date > addDays(WS, 2), b.date).toBe(true);
  });

  it('Arbeit entfällt im Urlaub, danach wird um die Arbeit herum geplant', () => {
    const g = goal({ kind: 'daily', sessionMinutes: 60, earliest: 9 * 60, latest: 12 * 60 });
    const d = data([g], [MO_MI]);
    d.events = [work];
    // Mo–Mi abwesend, Do/Fr 9–12 durch Arbeit belegt → nur Sa und So
    expect(planWeek(d, WS, NOW).map(b => b.date)).toEqual([addDays(WS, 5), addDays(WS, 6)]);
    expect([0, 1, 2].every(i => activeEvents(d, addDays(WS, i)).length === 0)).toBe(true);
    expect(activeEvents(d, addDays(WS, 3)).map(e => e.title)).toEqual(['Arbeit']);
  });

  it('behält erledigte Blöcke an Abwesenheitstagen', () => {
    const d = data([goal({ target: 2 })], [MO_MI]);
    d.blocks = [{ id: 'x', weekStart: WS, date: WS, start: 600, end: 660, source: { type: 'goal', id: 'g' }, status: 'done' }];
    const bs = planWeek(d, WS, NOW);
    expect(bs.find(b => b.id === 'x')?.status).toBe('done');
  });
});

describe('effectiveTarget mit Abwesenheit', () => {
  it('kürzt sessions anteilig und rundet', () => {
    expect(effectiveTarget(data([goal({ target: 3 })], [MO_MI]), goal({ target: 3 }), WS)).toBe(2); // 3 · 4/7 = 1,71 → 2
    expect(effectiveTarget(data([], [MO_MI]), goal({ target: 4 }), WS)).toBe(2); // 4 · 4/7 = 2,29 → 2
    expect(effectiveTarget(data([], [away(WS, addDays(WS, 6))]), goal({ target: 4 }), WS)).toBe(0);
    expect(effectiveTarget(data([], []), goal({ target: 4 }), WS)).toBe(4);
  });

  it('kürzt hours auf 0,5 h genau', () => {
    expect(effectiveTarget(data([], [MO_MI]), goal({ kind: 'hours', target: 3 }), WS)).toBe(1.5); // 1,71 → 1,5
    expect(effectiveTarget(data([], [MO_MI]), goal({ kind: 'hours', target: 5 }), WS)).toBe(3); // 2,86 → 3
  });

  it('nur erlaubte Tage zählen', () => {
    // erlaubt Mo, Mi, Fr; abwesend Mo–Mi → 1 von 3 Tagen
    expect(effectiveTarget(data([], [MO_MI]), goal({ target: 3, days: [0, 2, 4] }), WS)).toBe(1);
    // erlaubt nur Sa/So → keine Kürzung
    expect(effectiveTarget(data([], [MO_MI]), goal({ target: 2, days: [5, 6] }), WS)).toBe(2);
  });

  it('daily zählt Abwesenheitstage nicht mit', () => {
    const g = goal({ kind: 'daily', target: 0, sessionMinutes: 10 });
    const d = data([g], [MO_MI]);
    expect(effectiveTarget(d, g, WS)).toBe(4);
    d.settings.freeDays = [6];
    expect(effectiveTarget(d, g, WS)).toBe(3);
    const bs = planWeek(d, WS, NOW);
    expect(bs.map(b => b.date)).toEqual([addDays(WS, 3), addDays(WS, 4), addDays(WS, 5)]);
    expect(goalProgress(g, bs, effectiveTarget(d, g, WS))).toEqual({ done: 0, planned: 3, target: 3 });
    expect(analyze({ ...d, blocks: bs }, WS, NOW).filter(i => i.level === 'warn')).toHaveLength(0);
  });

  it('Übertrag: Abwesenheitswoche ohne Blöcke zählt nicht als verpasst', () => {
    const g = goal({ target: 3, carryOver: true });
    const d = data([g], [away(PREV, addDays(PREV, 6))]);
    expect(effectiveTarget(d, g, WS)).toBe(3);
    // Teilweise abwesend in der Vorwoche (Mo–Mi): dort war das Ziel 2, erledigt 2 → kein Übertrag
    d.absences = [away(PREV, addDays(PREV, 2))];
    d.blocks = [0, 1].map(i => ({ id: `p${i}`, weekStart: PREV, date: addDays(PREV, 4 + i), start: 600, end: 660, source: { type: 'goal' as const, id: 'g' }, status: 'done' as const }));
    expect(effectiveTarget(d, g, WS)).toBe(3);
    // Nur 1 erledigt → Fehlbetrag 1 wird übertragen
    d.blocks = d.blocks.slice(0, 1);
    expect(effectiveTarget(d, g, WS)).toBe(4);
    // Übertrag bleibt bei teilweiser Abwesenheit in dieser Woche bestehen
    d.absences.push(MO_MI);
    expect(effectiveTarget(d, g, WS)).toBe(3); // 2 + 1
  });

  it('planWeek plant nur das gekürzte Ziel; analyze warnt nicht', () => {
    const d = data([goal({ target: 3 })], [MO_MI]);
    d.blocks = planWeek(d, WS, NOW);
    expect(d.blocks.filter(b => b.source.id === 'g')).toHaveLength(2);
    expect(analyze(d, WS, NOW).filter(i => i.level === 'warn')).toHaveLength(0);
  });
});

describe('analyze', () => {
  it('meldet einmalige Termine im Urlaub als Info', () => {
    const d = data([], [MO_MI]);
    d.events = [work, { id: 'z', title: 'Zahnarzt', start: 600, end: 660, date: addDays(WS, 1) }];
    const infos = analyze(d, WS, NOW).filter(i => i.level === 'info');
    expect(infos.map(i => i.text)).toEqual(['Termin „Zahnarzt“ (Di 1.12.) liegt in deinem Urlaub.']);
    d.absences = [{ ...MO_MI, title: 'Krank' }];
    expect(analyze(d, WS, NOW).some(i => i.text.includes('liegt in deinem Urlaub „Krank“'))).toBe(true);
  });

  it('keine Überschneidungs-Fehler mit entfallenden wöchentlichen Terminen', () => {
    const d = data([], [MO_MI]);
    d.events = [work, { id: 'z', title: 'Zahnarzt', start: 600, end: 660, date: addDays(WS, 1) }];
    expect(analyze(d, WS, NOW).some(i => i.level === 'error')).toBe(false);
    d.absences = [];
    expect(analyze(d, WS, NOW).some(i => i.level === 'error')).toBe(true);
  });
});

describe('Briefing', () => {
  it('erwähnt eine Abwesenheit heute', () => {
    const d = data([], [MO_MI]);
    d.events = [work];
    const b = buildBriefing(d, { date: addDays(WS, 1), min: 600 }, []);
    expect(b.absence?.title).toBe('Urlaub');
    expect(b.eventCount).toBe(0);
    expect(briefingText(b, addDays(WS, 1))).toContain('Heute: 🏖 Urlaub (bis Mi 2.12.)');
    expect(buildBriefing(d, { date: addDays(WS, 3), min: 600 }, []).absence).toBeUndefined();
  });
});

describe('normalize', () => {
  it('lädt alte Daten ohne absences', () => {
    const old = { version: 1, events: [work], goals: [], tasks: [], blocks: [], settings: { dayStart: 420, dayEnd: 1320, buffer: 15, maxPerDay: 300, remindMin: 10 } } as unknown as Partial<Data>;
    const d = normalize(old);
    expect(d.absences).toEqual([]);
    expect(d.events).toHaveLength(1);
    expect(planWeek(d, WS, NOW)).toEqual([]);
    expect(normalize({ ...old, absences: [MO_MI] }).absences).toEqual([MO_MI]);
    expect(normalize({ ...old, absences: 'kaputt' as unknown as Absence[] }).absences).toEqual([]);
    expect(emptyData().absences).toEqual([]);
  });
});
