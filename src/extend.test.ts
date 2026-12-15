import { describe, expect, it } from 'vitest';
import { replan } from './scheduler';
import { emptyData } from './store';
import { goalGroups } from './goalgroup';
import { planExtend, planExtendTo, planSplit, splitDefault, splitRange, PlanResult, BlockPlan } from './extend';
import { relocations } from './relocate';
import { Block, Data, FixedEvent, Goal, Task } from './types';
import { syncMirror } from './projects/adapter';
import { Item, newItem, newProject } from './projects/model';

// Block verlängern („+30“, Ende ziehen) und teilen – feste Uhr: Mo 30.11.2026 0:00.
const WS = '2026-11-30';
const TUE = '2026-12-01';
const SUN = '2026-12-06';
const MON = { date: WS, min: 0 };
const ALL = [0, 1, 2, 3, 4, 5, 6];
const ok = (r: PlanResult | null): BlockPlan => { if (!r) throw new Error('null'); if ('error' in r) throw new Error(r.error); return r; };
const fmt = (bs: Block[]) => bs.filter(b => b.status !== 'missed' && b.status !== 'skipped')
  .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start)
  .map(b => `${b.date.slice(8)} ${b.start}-${b.end}${b.projectTask ? ` ${b.projectTask}` : ''}`);
const ofSrc = (d: Data, id: string) => d.blocks.filter(b => b.source.id === id);
/** fixierte Blöcke einer Quelle (ohne die, die der Planer für die Restzeit dazu legt) */
const pinned = (d: Data, id: string) => ofSrc(d, id).filter(b => b.locked);
const sum = (bs: Block[]) => bs.filter(b => b.status === 'planned' || b.status === 'done').reduce((s, b) => s + b.end - b.start, 0);
const ev = (id: string, title: string, start: number, end: number, date = WS): FixedEvent => ({ id, title, date, start, end });
const task = (p: Partial<Task> = {}): Task => ({ id: 't', title: 'Bericht', minutes: 60, priority: 2, done: false, ...p });
const tb = (id: string, start: number, end: number, p: Partial<Block> = {}): Block =>
  ({ id, weekStart: WS, date: WS, start, end, source: { type: 'task', id: 't' }, status: 'planned', locked: true, ...p });
const plan = (d: Partial<Data>) => replan({ ...emptyData(), ...d }, [WS], MON);

describe('Verlängern: einfache Blöcke', () => {
  it('ohne Hindernis: Ende rückt nach hinten, Block fixiert; Schätzung wächst, wenn sie sonst überschritten würde', () => {
    const d = plan({ tasks: [task()], blocks: [tb('b1', 600, 660)] });
    const r = ok(planExtend(d, 'b1', 30, MON));
    expect(fmt(ofSrc(r.data, 't'))).toEqual(['30 600-690']);
    expect(r.crossed).toBe(false);
    expect(r.data.tasks[0].minutes).toBe(90);
    expect(r.estimate).toMatchObject({ type: 'task', id: 't', from: 60, to: 90 });
    expect(r.message).toBe('+30 Min. Schätzung von „Bericht“: 1 h → 1 h 30 min.');
    // nach dem Neuplanen bleibt alles so (keine weiteren Blöcke, nichts gekürzt)
    expect(fmt(ofSrc(replan(r.data, [WS], MON), 't'))).toEqual(['30 600-690']);
  });

  it('Schätzung bleibt, wenn die Aufgabe noch nicht ganz eingeplant war (Verlängern nutzt die Restzeit)', () => {
    const d = { ...emptyData(), tasks: [task({ minutes: 180 })], blocks: [tb('b1', 600, 660)] };
    const r = ok(planExtend(d, 'b1', 30, MON));
    expect(r.estimate).toBeUndefined();
    expect(r.data.tasks[0].minutes).toBe(180);
  });

  it('über „Lunch“: bis zum Beginn, der Rest direkt danach als fixierte Fortsetzung', () => {
    const d = plan({ tasks: [task()], events: [ev('l', 'Lunch', 750, 810)], blocks: [tb('b1', 690, 735)] });
    const r = ok(planExtend(d, 'b1', 30, MON));
    expect(fmt(pinned(r.data, 't'))).toEqual(['30 690-750', '30 810-825']);
    const cont = ofSrc(r.data, 't').find(b => b.start === 810)!;
    expect(cont).toMatchObject({ locked: true, status: 'planned', source: { type: 'task', id: 't' } });
    expect(cont.id).not.toBe('b1');
    expect(r.crossed).toBe(true);
    expect(r.message).toContain('+30 Min. – geht nach „Lunch“ um 13:30 weiter');
  });

  it('Block endet direkt vor dem Termin: ganze Verlängerung danach', () => {
    const d = plan({ tasks: [task()], events: [ev('l', 'Lunch', 750, 810)], blocks: [tb('b1', 690, 750)] });
    const r = ok(planExtend(d, 'b1', 30, MON));
    expect(fmt(ofSrc(r.data, 't'))).toEqual(['30 690-750', '30 810-840']);
  });

  it('mehrere Hindernisse (Apple-Termin, fixierter Block, zu kleine Lücke) werden übersprungen', () => {
    const d = plan({
      tasks: [task({ minutes: 240 }), task({ id: 'x', title: 'Fix', minutes: 30 })],
      events: [ev('l', 'Lunch', 750, 810)],
      external: [{ id: 'e1', uid: 'u1', calendar: 'Privat', calendarId: 'c', title: 'Call', date: WS, start: 810, end: 840, allDay: false }],
      blocks: [tb('b1', 690, 750), tb('x1', 850, 880, { source: { type: 'task', id: 'x' } })],
    });
    const r = ok(planExtend(d, 'b1', 60, MON));
    // 840–850 ist kleiner als 15 min → übersprungen; nach „Fix“ (bis 14:40) geht es weiter
    expect(fmt(pinned(r.data, 't'))).toEqual(['30 690-750', '30 880-940']);
    expect(r.message).toContain('geht nach „Fix“ um 14:40 weiter');
  });

  it('kein Reststück unter 15 min: 25 + 5 wird zu 15 + 15', () => {
    const d = plan({ tasks: [task({ minutes: 240 })], events: [ev('l', 'Lunch', 750, 810), ev('z', 'Zahnarzt', 835, 900), ev('k', 'Kurs', 915, 960)],
      blocks: [tb('b1', 690, 750)] });
    const r = ok(planExtend(d, 'b1', 30, MON));
    expect(fmt(pinned(r.data, 't'))).toEqual(['30 690-750', '30 810-825', '30 900-915']);
  });

  it('Tagesende: am nächsten Tag am nächsten freien Platz weiter (mit Meldung)', () => {
    const d = plan({ tasks: [task()], blocks: [tb('b1', 1260, 1320)] });
    const r = ok(planExtend(d, 'b1', 30, MON));
    expect(fmt(ofSrc(r.data, 't'))).toEqual(['30 1260-1320', '01 420-450']);
    expect(r.message).toContain('an diesem Tag kein Platz mehr, geht Di 1.12. um 07:00 weiter');
  });

  it('nicht fixierte Blöcke im Weg weichen (Planer); die Fortsetzung bleibt direkt nach dem Termin', () => {
    const other = task({ id: 'u', title: 'Lesen', minutes: 60 });
    const d0 = plan({ tasks: [task({ minutes: 120 }), other], events: [ev('l', 'Lunch', 750, 810)],
      blocks: [tb('b1', 690, 750), tb('u1', 825, 885, { source: { type: 'task', id: 'u' }, locked: false })] });
    expect(fmt(ofSrc(d0, 'u'))).toEqual(['30 825-885']);
    const r = ok(planExtend(d0, 'b1', 60, MON));
    const after = replan(r.data, [WS], MON);
    expect(fmt(pinned(after, 't'))).toEqual(['30 690-750', '30 810-870']);
    const u = ofSrc(after, 'u')[0];
    expect(u.start >= 870 + 15 || u.date !== WS || u.end <= 810).toBe(true);
    expect(relocations(d0, after, MON).some(i => i.text.includes('„Lesen“') && i.text.includes('verschoben'))).toBe(true);
  });

  it('Ende ziehen über einen Termin: Teile davor und danach (bis zur gezogenen Zeit)', () => {
    const d = plan({ tasks: [task({ minutes: 240 })], events: [ev('l', 'Lunch', 750, 810)], blocks: [tb('b1', 660, 720)] });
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

  it('Projektaufgabe: Schätzung wächst über den Spiegel (Ergebnis nennt die Änderung für den Projektmanager)', () => {
    const items = [newItem('p', { projectId: 'p1', title: 'Kapitel', version: 1, estimate: 60 })];
    const d0 = syncMirror({ ...emptyData() }, [newProject('p1', { name: 'Thesis', version: 1 })], items);
    const d = { ...d0, blocks: [tb('b1', 600, 660, { source: { type: 'project', id: 'p' } })] };
    const r = ok(planExtend(d, 'b1', 15, MON));
    expect(r.estimate).toMatchObject({ type: 'project', id: 'p', from: 60, to: 75 });
    expect(r.data.projectTasks![0].minutes).toBe(75);
  });
});

// Ziele: „Schreiben“ 4 h mit den Projektaufgaben a (1 h), b (1 h), c (2 h)
const proj = () => newProject('p1', { name: 'Thesis', version: 1 });
const item = (id: string, p: Partial<Item> = {}) => newItem(id, { projectId: 'p1', title: `Aufgabe ${id}`, version: 1, goalId: 'g', ...p });
const goal: Goal = { id: 'g', title: 'Schreiben', kind: 'hours', target: 4, sessionMinutes: 60, window: 'any', days: ALL, color: '#aa0000' };
const ITEMS = [item('a', { estimate: 60, sort: 1 }), item('b', { estimate: 60, sort: 2 }), item('c', { estimate: 120, sort: 3 })];
const gb = (id: string, start: number, end: number, task?: string, p: Partial<Block> = {}): Block =>
  ({ id, weekStart: WS, date: WS, start, end, source: { type: 'goal', id: 'g' }, status: 'planned', locked: true, ...(task ? { projectTask: task } : {}), ...p });
function goalData(blocks: Block[], extra: Partial<Data> = {}, items = ITEMS): Data {
  return replan(syncMirror({ ...emptyData(), goals: [goal], blocks, ...extra }, [proj()], items), [WS], MON);
}
const goalTotal = (d: Data) => sum(d.blocks.filter(b => b.source.type === 'goal'));
const taskTime = (d: Data, t: string) => sum(d.blocks.filter(b => b.projectTask === t));

describe('Verlängern: Zielblock mit Aufgaben („Block im Block“)', () => {
  it('innerer Teil: folgende Teile rücken hinter die Verlängerung und um „Lunch“ herum', () => {
    const d = goalData([gb('a1', 600, 660, 'a'), gb('b1', 660, 720, 'b')], { events: [ev('l', 'Lunch', 720, 780)] });
    expect(fmt(d.blocks.filter(b => b.date === WS))).toEqual(['30 600-660 a', '30 660-720 b']);
    const r = ok(planExtend(d, 'a1', 90, MON));
    // a wächst bis zum Lunch, Rest danach; b folgt direkt hinter der Fortsetzung
    expect(fmt(r.data.blocks.filter(b => b.date === WS))).toEqual(['30 600-720 a', '30 780-810 a', '30 810-870 b']);
    expect(r.message).toContain('+90 Min. für „Aufgabe a“ – geht nach „Lunch“ um 13:00 weiter');
    expect(r.message).toContain('„Aufgabe b“ und „Aufgabe c“ rutschen nach hinten');
    const after = replan(r.data, [WS], MON);
    expect(fmt(after.blocks.filter(b => b.date === WS))).toEqual(['30 600-720 a', '30 780-810 a', '30 810-870 b']);
    expect(after.blocks.filter(b => b.date === WS).every(b => b.locked)).toBe(true);
  });

  it('innerer Teil ohne eigene Fortsetzung: der folgende Teil wird um den Termin herum geteilt', () => {
    const d = goalData([gb('a1', 600, 660, 'a'), gb('b1', 660, 720, 'b')], { events: [ev('l', 'Lunch', 720, 780)] });
    const r = ok(planExtend(d, 'a1', 30, MON));
    expect(fmt(r.data.blocks.filter(b => b.date === WS))).toEqual(['30 600-690 a', '30 690-720 b', '30 780-810 b']);
    expect(r.message).toContain('„Aufgabe b“ geht nach „Lunch“ um 13:00 weiter');
  });

  it('Warteschlange: Zielzeit wächst um die Verlängerung, spätere Zielblöcke behalten ihre Zeit, keine Aufgabe verliert Zeit', () => {
    const d = goalData([gb('a1', 600, 660, 'a'), gb('b1', 660, 720, 'b')]);
    const later = fmt(d.blocks.filter(b => b.source.type === 'goal' && b.date !== WS));
    expect(goalTotal(d)).toBe(240);
    const r = ok(planExtend(d, 'a1', 30, MON));
    expect(r.estimate).toMatchObject({ id: 'a', from: 60, to: 90 });
    const after = replan(r.data, [WS], MON);
    expect(goalTotal(after)).toBe(270);
    expect(fmt(after.blocks.filter(b => b.source.type === 'goal' && b.date !== WS))).toEqual(later);
    expect([taskTime(after, 'a'), taskTime(after, 'b'), taskTime(after, 'c')]).toEqual([90, 60, 120]);
    expect(fmt(after.blocks.filter(b => b.date === WS))).toEqual(['30 600-690 a', '30 690-750 b']);
  });

  it('Warteschlange: was nach der Verlängerung nicht mehr in den Zielblock passt, rutscht in die nächsten Zielblöcke', () => {
    // a hat 2 h: Mo 1 h (fixiert) + Rest in späteren Blöcken; c bekommt nichts gekürzt
    const items = [item('a', { estimate: 120, sort: 1 }), item('b', { estimate: 60, sort: 2 }), item('c', { estimate: 60, sort: 3 })];
    const d = goalData([gb('a1', 600, 660, 'a')], {}, items);
    expect([taskTime(d, 'a'), taskTime(d, 'b'), taskTime(d, 'c')]).toEqual([120, 60, 60]);
    const r = ok(planExtend(d, 'a1', 60, MON));
    const after = replan(r.data, [WS], MON);
    // a braucht jetzt 3 h, b und c behalten ihre Zeit; das Ziel wächst um 1 h statt andere Aufgaben zu kürzen
    expect([taskTime(after, 'a'), taskTime(after, 'b'), taskTime(after, 'c')]).toEqual([180, 60, 60]);
    expect(goalTotal(after)).toBe(300);
    expect(r.message).toContain('„Aufgabe b“ und „Aufgabe c“ rutschen nach hinten');
  });

  it('Stunden-Ziel ohne Aufgaben: Wochenziel bleibt, spätere nicht fixierte Blöcke werden kürzer', () => {
    const d = replan({ ...emptyData(), goals: [goal], blocks: [gb('g1', 600, 660)] }, [WS], MON);
    expect(goalTotal(d)).toBe(240);
    const r = ok(planExtend(d, 'g1', 30, MON));
    expect(r.message).toContain('spätere Blöcke von „Schreiben“ werden kürzer (Wochenziel bleibt)');
    expect(goalTotal(replan(r.data, [WS], MON))).toBe(240);
  });

  it('Einheiten-Ziel: Verlängern bis zum Termin geht, eine Fortsetzung als zweiter Block nicht', () => {
    const sess: Goal = { ...goal, kind: 'sessions', target: 2, sessionMinutes: 60 };
    const d = replan({ ...emptyData(), goals: [sess], events: [ev('l', 'Lunch', 720, 780)], blocks: [gb('g1', 600, 660)] }, [WS], MON);
    expect(fmt(ok(planExtend(d, 'g1', 60, MON)).data.blocks.filter(b => b.date === WS && b.source.type === 'goal'))).toEqual(['30 600-720']);
    const r = planExtend(d, 'g1', 90, MON);
    expect('error' in r && r.error).toContain('Einheit');
  });

  it('Ziel: am Sonntagabend kein Platz mehr in dieser Woche → Meldung statt Block in der nächsten Woche', () => {
    const d = replan({ ...emptyData(), goals: [goal], blocks: [gb('g1', 1260, 1320, undefined, { date: SUN })] }, [WS], { date: SUN, min: 0 });
    const r = planExtend(d, 'g1', 60, { date: SUN, min: 0 });
    expect('error' in r && r.error).toContain('diese Woche');
  });
});

describe('Teilen', () => {
  it('Standard: Mitte (auf 15 min), zwei fixierte Blöcke derselben Quelle', () => {
    const d = plan({ tasks: [task({ minutes: 120 })], blocks: [tb('b1', 600, 735)] });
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
    const d = plan({ tasks: [task({ minutes: 120 })], events: [ev('l', 'Lunch', 750, 810)], blocks: [tb('b1', 600, 720)] });
    const r = ok(planSplit(d, 'b1', 660, 30, MON));
    expect(fmt(ofSrc(r.data, 't'))).toEqual(['30 600-660', '30 690-750']);
    expect(r.message).toBe('Pause 11:00–11:30 eingefügt – „Bericht“ geht um 11:30 weiter.');
    const r2 = ok(planSplit(d, 'b1', 660, 60, MON));
    expect(fmt(ofSrc(r2.data, 't'))).toEqual(['30 600-660', '30 720-750', '30 810-840']);
  });

  it('Zielblock mit Aufgaben: Aufgaben-Teil wird geschnitten; mit Pause zwei äußere Blöcke', () => {
    const d = goalData([gb('a1', 600, 660, 'a'), gb('b1', 660, 720, 'b')]);
    expect(splitRange(d, 'a1')).toEqual({ start: 600, end: 720 });
    const r = ok(planSplit(d, 'a1', 630, 0, MON));
    expect(fmt(r.data.blocks.filter(b => b.date === WS))).toEqual(['30 600-630 a', '30 630-660 a', '30 660-720 b']);
    const p = ok(planSplit(d, 'b1', 630, 30, MON));
    expect(fmt(p.data.blocks.filter(b => b.date === WS))).toEqual(['30 600-630 a', '30 660-690 a', '30 690-750 b']);
    const after = replan(p.data, [WS], MON);
    expect(goalGroups(after.blocks.filter(b => b.date === WS)).length).toBe(2);
    expect(goalTotal(after)).toBe(240);
  });

  it('Grenzen: nicht in den ersten/letzten 15 min, nicht bei Einheiten-Zielen', () => {
    const d = plan({ tasks: [task()], blocks: [tb('b1', 600, 660)] });
    expect('error' in planSplit(d, 'b1', 610, 0, MON)).toBe(true);
    const sess: Goal = { ...goal, kind: 'sessions', target: 2 };
    const s = replan({ ...emptyData(), goals: [sess], blocks: [gb('g1', 600, 660)] }, [WS], MON);
    expect('error' in planSplit(s, 'g1', 630, 0, MON)).toBe(true);
  });
});

void TUE;
