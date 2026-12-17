import { describe, expect, it } from 'vitest';
import { replan } from './scheduler';
import { emptyData } from './store';
import { planExtend, planExtendTo, planSplit, splitDefault, splitRange, PlanResult, BlockPlan } from './extend';
import { relocations } from './relocate';
import { setFocusHours } from './focus';
import { Block, Data, FixedEvent, Goal } from './types';

// Block verlängern („+30“, Ende ziehen) und teilen – feste Uhr: Mo 30.11.2026 0:00.
// Seit der Fokuszeit (v4) gibt es keine Aufgabenblöcke und kein „Block im Block“ mehr: es geht um Zielblöcke und
// Fokusblöcke.
const WS = '2026-11-30';
const SUN = '2026-12-06';
const MON = { date: WS, min: 0 };
const ALL = [0, 1, 2, 3, 4, 5, 6];
const ok = (r: PlanResult | null): BlockPlan => { if (!r) throw new Error('null'); if ('error' in r) throw new Error(r.error); return r; };
const fmt = (bs: Block[]) => bs.filter(b => b.status !== 'missed' && b.status !== 'skipped')
  .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start)
  .map(b => `${b.date.slice(8)} ${b.start}-${b.end}`);
const ofSrc = (d: Data, id: string) => d.blocks.filter(b => b.source.id === id);
/** fixierte Blöcke einer Quelle (ohne die, die der Planer für die Restzeit dazu legt) */
const pinned = (d: Data, id: string) => ofSrc(d, id).filter(b => b.locked);
const sum = (bs: Block[]) => bs.filter(b => b.status === 'planned' || b.status === 'done').reduce((s, b) => s + b.end - b.start, 0);
const ev = (id: string, title: string, start: number, end: number, date = WS): FixedEvent => ({ id, title, date, start, end });
/** Stunden-Ziel „Bericht“ (Ziel so groß wie die fixierten Blöcke: der Planer legt nichts dazu) */
const goal = (p: Partial<Goal> = {}): Goal => ({ id: 't', title: 'Bericht', kind: 'hours', target: 1, sessionMinutes: 30, window: 'any', days: ALL, color: '#aa0000', ...p });
const tb = (id: string, start: number, end: number, p: Partial<Block> = {}): Block =>
  ({ id, weekStart: WS, date: WS, start, end, source: { type: 'goal', id: 't' }, status: 'planned', locked: true, ...p });
const plan = (d: Partial<Data>) => replan({ ...emptyData(), ...d }, [WS], MON);

describe('Verlängern: einfache Blöcke', () => {
  it('ohne Hindernis: Ende rückt nach hinten, Block fixiert', () => {
    const d = plan({ goals: [goal()], blocks: [tb('b1', 600, 660)] });
    const r = ok(planExtend(d, 'b1', 30, MON));
    expect(fmt(ofSrc(r.data, 't'))).toEqual(['30 600-690']);
    expect(r.crossed).toBe(false);
    expect(r.message).toBe('+30 Min.');
    // nach dem Neuplanen bleibt alles so (keine weiteren Blöcke, nichts gekürzt)
    expect(fmt(ofSrc(replan(r.data, [WS], MON), 't'))).toEqual(['30 600-690']);
  });

  it('über „Lunch“: bis zum Beginn, der Rest direkt danach als fixierte Fortsetzung', () => {
    const d = plan({ goals: [goal()], events: [ev('l', 'Lunch', 750, 810)], blocks: [tb('b1', 690, 750, { end: 735 })] });
    const r = ok(planExtend(d, 'b1', 30, MON));
    expect(fmt(pinned(r.data, 't'))).toEqual(['30 690-750', '30 810-825']);
    const cont = ofSrc(r.data, 't').find(b => b.start === 810)!;
    expect(cont).toMatchObject({ locked: true, status: 'planned', source: { type: 'goal', id: 't' } });
    expect(cont.id).not.toBe('b1');
    expect(r.crossed).toBe(true);
    expect(r.message).toContain('+30 Min. – geht nach „Lunch“ um 13:30 weiter');
  });

  it('Block endet direkt vor dem Termin: ganze Verlängerung danach', () => {
    const d = plan({ goals: [goal()], events: [ev('l', 'Lunch', 750, 810)], blocks: [tb('b1', 690, 750)] });
    const r = ok(planExtend(d, 'b1', 30, MON));
    expect(fmt(ofSrc(r.data, 't'))).toEqual(['30 690-750', '30 810-840']);
  });

  it('mehrere Hindernisse (Apple-Termin, fixierter Block, zu kleine Lücke) werden übersprungen', () => {
    const d = plan({
      goals: [goal(), goal({ id: 'x', title: 'Fix', target: 0.5 })],
      events: [ev('l', 'Lunch', 750, 810)],
      external: [{ id: 'e1', uid: 'u1', calendar: 'Privat', calendarId: 'c', title: 'Call', date: WS, start: 810, end: 840, allDay: false }],
      blocks: [tb('b1', 690, 750), tb('x1', 850, 880, { source: { type: 'goal', id: 'x' } })],
    });
    const r = ok(planExtend(d, 'b1', 60, MON));
    // 840–850 ist kleiner als 15 min → übersprungen; nach „Fix“ (bis 14:40) geht es weiter
    expect(fmt(pinned(r.data, 't'))).toEqual(['30 690-750', '30 880-940']);
    expect(r.message).toContain('geht nach „Fix“ um 14:40 weiter');
  });

  it('kein Reststück unter 15 min: 25 + 5 wird zu 15 + 15', () => {
    const d = plan({ goals: [goal()], events: [ev('l', 'Lunch', 750, 810), ev('z', 'Zahnarzt', 835, 900), ev('k', 'Kurs', 915, 960)],
      blocks: [tb('b1', 690, 750)] });
    const r = ok(planExtend(d, 'b1', 30, MON));
    expect(fmt(pinned(r.data, 't'))).toEqual(['30 690-750', '30 810-825', '30 900-915']);
  });

  it('Tagesende: am nächsten Tag am nächsten freien Platz weiter (mit Meldung)', () => {
    const d = plan({ goals: [goal()], blocks: [tb('b1', 1260, 1320)] });
    const r = ok(planExtend(d, 'b1', 30, MON));
    expect(fmt(ofSrc(r.data, 't'))).toEqual(['30 1260-1320', '01 420-450']);
    expect(r.message).toContain('an diesem Tag kein Platz mehr, geht Di 1.12. um 07:00 weiter');
  });

  it('nicht fixierte Blöcke im Weg weichen (Planer); die Fortsetzung bleibt direkt nach dem Termin', () => {
    const lesen = goal({ id: 'u', title: 'Lesen', target: 1, sessionMinutes: 60 });
    const d0 = plan({ goals: [goal({ target: 2 }), lesen], events: [ev('l', 'Lunch', 750, 810)],
      blocks: [tb('b1', 690, 750), tb('b2', 900, 960), tb('u1', 825, 885, { source: { type: 'goal', id: 'u' }, locked: false })] });
    expect(fmt(ofSrc(d0, 'u'))).toEqual(['30 825-885']);
    const r = ok(planExtend(d0, 'b1', 60, MON));
    const after = replan(r.data, [WS], MON);
    expect(fmt(pinned(after, 't'))).toEqual(['30 690-750', '30 810-870', '30 900-960']);
    const u = ofSrc(after, 'u')[0];
    expect(u.start >= 870 || u.date !== WS || u.end <= 810).toBe(true);
    expect(relocations(d0, after, MON).some(i => i.text.includes('„Lesen“') && i.text.includes('verschoben'))).toBe(true);
  });

  it('Ende ziehen über einen Termin: Teile davor und danach (bis zur gezogenen Zeit)', () => {
    const d = plan({ goals: [goal()], events: [ev('l', 'Lunch', 750, 810)], blocks: [tb('b1', 660, 720)] });
    const r = ok(planExtendTo(d, 'b1', 840, MON));
    expect(fmt(pinned(r.data, 't'))).toEqual(['30 660-750', '30 810-840']);
    expect(r.crossed).toBe(true);
    expect(r.pieces).toEqual(expect.arrayContaining([{ date: WS, start: 660, end: 750 }, { date: WS, start: 810, end: 840 }]));
    // Ende im Termin: nur bis zu dessen Beginn
    expect(fmt(pinned(ok(planExtendTo(d, 'b1', 780, MON)).data, 't'))).toEqual(['30 660-750']);
    // ohne Hindernis: einfach länger
    expect(ok(planExtendTo(d, 'b1', 750, MON)).crossed).toBe(false);
    expect(planExtendTo(d, 'b1', 700, MON)).toBeNull();
  });
});

describe('Verlängern: Ziele und Fokuszeit', () => {
  const g4 = goal({ id: 'g', title: 'Schreiben', target: 4, sessionMinutes: 60 });
  const gb = (id: string, start: number, end: number, p: Partial<Block> = {}): Block => tb(id, start, end, { source: { type: 'goal', id: 'g' }, ...p });
  const goalTotal = (d: Data, id = 'g') => sum(d.blocks.filter(b => b.source.type === 'goal' && b.source.id === id));

  it('Stunden-Ziel: Wochenziel bleibt, spätere nicht fixierte Blöcke werden kürzer', () => {
    const d = plan({ goals: [g4], blocks: [gb('g1', 600, 660)] });
    expect(goalTotal(d)).toBe(240);
    const r = ok(planExtend(d, 'g1', 30, MON));
    expect(r.message).toContain('spätere Blöcke von „Schreiben“ werden kürzer (Wochenziel bleibt)');
    expect(goalTotal(replan(r.data, [WS], MON))).toBe(240);
  });

  it('Fokusblock: die Verlängerung ist zusätzliche Fokuszeit – spätere Fokusblöcke behalten ihre Zeit', () => {
    const d0 = setFocusHours({ ...emptyData() }, 4);
    const id = d0.goals[0].id;
    const d = plan({ ...d0, blocks: [gb('f1', 600, 660, { source: { type: 'goal', id } })] });
    expect(goalTotal(d, id)).toBe(240);
    const later = fmt(d.blocks.filter(b => b.source.id === id && b.id !== 'f1'));
    const r = ok(planExtend(d, 'f1', 30, MON));
    expect(r.message).toBe('+30 Min. – zusätzliche Fokuszeit.');
    const after = replan(r.data, [WS], MON);
    expect(goalTotal(after, id)).toBe(270);
    expect(fmt(after.blocks.filter(b => b.source.id === id && b.id !== 'f1'))).toEqual(later);
  });

  it('Einheiten-Ziel: Verlängern bis zum Termin geht, eine Fortsetzung als zweiter Block nicht', () => {
    const sess: Goal = { ...g4, kind: 'sessions', target: 2, sessionMinutes: 60 };
    const d = plan({ goals: [sess], events: [ev('l', 'Lunch', 720, 780)], blocks: [gb('g1', 600, 660)] });
    expect(fmt(ok(planExtend(d, 'g1', 60, MON)).data.blocks.filter(b => b.date === WS && b.source.type === 'goal'))).toEqual(['30 600-720']);
    const r = planExtend(d, 'g1', 90, MON);
    expect('error' in r && r.error).toContain('Einheit');
  });

  it('Ziel: am Sonntagabend kein Platz mehr in dieser Woche → Meldung statt Block in der nächsten Woche', () => {
    const d = replan({ ...emptyData(), goals: [g4], blocks: [gb('g1', 1260, 1320, { date: SUN })] }, [WS], { date: SUN, min: 0 });
    const r = planExtend(d, 'g1', 60, { date: SUN, min: 0 });
    expect('error' in r && r.error).toContain('diese Woche');
  });
});

describe('Teilen', () => {
  it('Standard: Mitte (auf 15 min), zwei fixierte Blöcke derselben Quelle', () => {
    const d = plan({ goals: [goal({ target: 2.25 })], blocks: [tb('b1', 600, 735)] });
    const at = splitDefault(splitRange(d, 'b1')!);
    expect(at).toBe(675);
    const r = ok(planSplit(d, 'b1', at, 0, MON));
    const bs = ofSrc(r.data, 't');
    expect(fmt(bs)).toEqual(['30 600-675', '30 675-735']);
    expect(bs.every(b => b.locked && b.source.id === 't')).toBe(true);
    expect(new Set(bs.map(b => b.id)).size).toBe(2);
    expect(r.message).toBe('„Bericht“ um 11:15 geteilt.');
    // nach dem Neuplanen bleiben beide Teile (unabhängig verschiebbar)
    expect(fmt(ofSrc(replan(r.data, [WS], MON), 't'))).toEqual(['30 600-675', '30 675-735']);
  });

  it('Pause einfügen: zweiter Teil rückt um die Pause nach hinten (um Termine herum)', () => {
    const d = plan({ goals: [goal({ target: 2 })], events: [ev('l', 'Lunch', 750, 810)], blocks: [tb('b1', 600, 720)] });
    const r = ok(planSplit(d, 'b1', 660, 30, MON));
    expect(fmt(ofSrc(r.data, 't'))).toEqual(['30 600-660', '30 690-750']);
    expect(r.message).toBe('Pause 11:00–11:30 eingefügt – „Bericht“ geht um 11:30 weiter.');
    const r2 = ok(planSplit(d, 'b1', 660, 60, MON));
    expect(fmt(ofSrc(r2.data, 't'))).toEqual(['30 600-660', '30 720-750', '30 810-840']);
  });

  it('Grenzen: nicht in den ersten/letzten 15 min, nicht bei Einheiten-Zielen', () => {
    const d = plan({ goals: [goal()], blocks: [tb('b1', 600, 660)] });
    expect('error' in planSplit(d, 'b1', 610, 0, MON)).toBe(true);
    const sess: Goal = goal({ kind: 'sessions', target: 2, sessionMinutes: 60 });
    const s = replan({ ...emptyData(), goals: [sess], blocks: [tb('g1', 600, 660)] }, [WS], MON);
    expect('error' in planSplit(s, 'g1', 630, 0, MON)).toBe(true);
  });
});
