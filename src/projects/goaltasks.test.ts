import { describe, expect, it } from 'vitest';
import { analyze, goalProgress, goalTasks, planWeek, replan, titleOf } from '../scheduler';
import { emptyData } from '../store';
import { summarizeWeek } from '../archive';
import { Block, Data, Goal } from '../types';
import { buildMirror, effectiveGoal, itemProgress, syncMirror } from './adapter';
import { Item, newItem, newProject, Project } from './model';

const WS = '2026-11-30'; // Montag
const MON = { date: WS, min: 0 };
const ALL = [0, 1, 2, 3, 4, 5, 6];

const proj = (p: Partial<Project> = {}) => newProject('p1', { name: 'Thesis', color: '#3366ff', version: 1, ...p });
const item = (id: string, p: Partial<Item> = {}) => newItem(id, { projectId: 'p1', title: `Aufgabe ${id}`, version: 1, ...p });
const goal = (p: Partial<Goal> = {}): Goal => ({
  id: 'g', title: 'Schreiben', kind: 'hours', target: 4, sessionMinutes: 60, window: 'any', days: ALL, color: '#aa0000', ...p,
});
const len = (b: Block) => b.end - b.start;
const total = (bs: Block[]) => bs.reduce((s, b) => s + len(b), 0);
const goalBlocks = (bs: Block[], id = 'g') => bs.filter(b => b.source.type === 'goal' && b.source.id === id && b.status !== 'missed');
const projBlocks = (bs: Block[]) => bs.filter(b => b.source.type === 'project' && b.status === 'planned');

function setup(items: Item[], goals: Goal[] = [goal()], p: Partial<Project> = {}, base: Partial<Data> = {}): Data {
  return syncMirror({ ...emptyData(), goals, ...base }, [proj(p)], items);
}
/** Minuten je Aufgabe (bzw. '–' für Zielzeit ohne Aufgabe) in Zeitreihenfolge. */
const labels = (bs: Block[]) => goalBlocks(bs).map(b => `${b.projectTask ?? '–'}:${len(b)}`);

describe('Ziel einer Projektaufgabe (Daten)', () => {
  it('Aufgabe → Hauptaufgabe → Standard-Ziel des Projekts; "" = ausdrücklich kein Ziel', () => {
    const p = proj({ goalId: 'g' });
    const parent = item('a', { goalId: 'h' });
    const items = [parent, item('s', { parentId: 'a' }), item('b'), item('c', { goalId: '' })];
    expect(effectiveGoal(items[0], items, p)).toBe('h');
    expect(effectiveGoal(items[1], items, p)).toBe('h');
    expect(effectiveGoal(items[2], items, p)).toBe('g');
    expect(effectiveGoal(items[3], items, p)).toBeNull();
    expect(effectiveGoal(items[2], items, proj())).toBeNull();
  });

  it('Spiegel: Ziel aufgelöst, auch ohne Schätzung; unbekannte Ziele werden ignoriert', () => {
    const items = [item('a', { estimate: 60, goalId: 'g' }), item('b', { goalId: 'g' }), item('c', { goalId: 'x' }), item('d', { estimate: 30, goalId: 'x' })];
    const m = buildMirror([proj()], items, [], new Set(['g']));
    expect(m.map(t => [t.id, t.goalId, t.minutes])).toEqual([['a', 'g', 60], ['b', 'g', 0], ['d', undefined, 30]]);
  });

  it('erledigte Aufgabe bleibt im Spiegel (done), solange ein Zielblock auf sie verweist – Titel bleibt erhalten', () => {
    const items = [item('a', { estimate: 60, goalId: 'g', status: 'done' })];
    const b: Block = { id: 'x', weekStart: WS, date: WS, start: 480, end: 540, source: { type: 'goal', id: 'g' }, projectTask: 'a', status: 'done' };
    const m = buildMirror([proj()], items, [b], new Set(['g']));
    expect(m).toMatchObject([{ id: 'a', done: true, goalId: 'g' }]);
    expect(titleOf({ ...emptyData(), goals: [goal()], projectTasks: m, blocks: [b] }, b)).toBe('Aufgabe a');
  });

  it('Hauptaufgabe ohne Schätzung mit offenen Unteraufgaben: die Unteraufgaben nehmen die Zielzeit', () => {
    const items = [item('a', { goalId: 'g' }), item('s1', { parentId: 'a' }), item('s2', { parentId: 'a', estimate: 30 })];
    expect(buildMirror([proj()], items, [], new Set(['g'])).map(t => t.id)).toEqual(['s1', 's2']);
  });
});

describe('Projektaufgaben verbrauchen die Zeit ihres Ziels', () => {
  it('Reihenfolge: Fälligkeit (früheste zuerst), dann ohne Fälligkeit, zuletzt ohne Schätzung', () => {
    const items = [
      item('late', { estimate: 60, due: '2026-12-05', goalId: 'g' }),
      item('nodue', { estimate: 60, goalId: 'g', priority: 3 }),
      item('open', { goalId: 'g' }),
      item('early', { estimate: 60, due: '2026-12-03', goalId: 'g' }),
    ];
    const d = setup(items);
    expect(goalTasks(d, 'g').map(t => t.id)).toEqual(['early', 'late', 'nodue', 'open']);
    const bs = planWeek(d, WS, MON);
    expect(total(goalBlocks(bs))).toBe(240); // Zielzeit wie ohne Aufgaben
    expect(projBlocks(bs)).toEqual([]); // keine zusätzlichen Blöcke
    expect(goalBlocks(bs).map(b => b.projectTask)).toEqual(['early', 'late', 'nodue', 'open']);
  });

  it('Priorität und Reihenfolge entscheiden bei gleicher Fälligkeit', () => {
    const items = [
      item('b', { estimate: 60, due: '2026-12-05', goalId: 'g', sort: 2 }),
      item('a', { estimate: 60, due: '2026-12-05', goalId: 'g', sort: 1 }),
      item('hi', { estimate: 60, due: '2026-12-05', goalId: 'g', sort: 9, priority: 3 }),
    ];
    expect(goalTasks(setup(items), 'g').map(t => t.id)).toEqual(['hi', 'a', 'b']);
  });

  it('Block wird geteilt: Aufgabe A, Aufgabe B, Rest als Ziel – direkt hintereinander', () => {
    const items = [item('a', { estimate: 30, due: '2026-12-01', goalId: 'g' }), item('b', { estimate: 45, due: '2026-12-02', goalId: 'g' })];
    const d = setup(items);
    const bs = planWeek(d, WS, MON);
    expect(labels(bs)).toEqual(['a:30', 'b:30', 'b:15', '–:45', '–:60', '–:60']);
    const g = goalBlocks(bs);
    expect(g[1].start).toBe(g[0].end); // gleicher 60-min-Block, geteilt
    expect(g[3].start).toBe(g[2].end);
    expect(new Set(g.map(b => b.id)).size).toBe(g.length);
    expect(titleOf(d, g[0])).toBe('Aufgabe a');
    expect(titleOf(d, g[3])).toBe('Schreiben');
  });

  it('keine Reste unter 15 min: 110 min Restzeit bekommen den ganzen 120-min-Block', () => {
    const d = setup([item('a', { estimate: 110, goalId: 'g' }), item('b', { estimate: 50, goalId: 'g' })], [goal({ target: 4, sessionMinutes: 120 })]);
    const bs = planWeek(d, WS, MON);
    expect(labels(bs)).toEqual(['a:120', 'b:60', '–:60']); // 50 → 60 (Vielfache von 15)
  });

  it('Aufgabe ohne Schätzung nimmt die übrige Zielzeit, bis sie erledigt ist', () => {
    const d = setup([item('a', { estimate: 90, goalId: 'g' }), item('o', { goalId: 'g' })]);
    expect(labels(planWeek(d, WS, MON))).toEqual(['a:60', 'a:30', 'o:30', 'o:60', 'o:60']);
    const doneO = setup([item('a', { estimate: 90, goalId: 'g' }), item('o', { goalId: 'g', status: 'done' })]);
    expect(labels(planWeek(doneO, WS, MON))).toEqual(['a:60', 'a:30', '–:30', '–:60', '–:60']);
  });

  it('Standard-Ziel des Projekts wird geerbt, „kein Ziel“ plant wie bisher eigene Blöcke', () => {
    const d = setup([item('a', { estimate: 60 }), item('b', { estimate: 60, goalId: '' })], [goal()], { goalId: 'g' });
    const bs = planWeek(d, WS, MON);
    expect(goalBlocks(bs).map(b => b.projectTask)).toContain('a');
    expect(projBlocks(bs).map(b => b.source.id)).toEqual(['b']);
  });

  it('Einheiten-Ziele werden nicht geteilt: ein Block gehört ganz einer Aufgabe', () => {
    const d = setup([item('a', { estimate: 30, goalId: 'g' }), item('b', { estimate: 90, goalId: 'g' })],
      [goal({ kind: 'sessions', target: 3, sessionMinutes: 60 })]);
    const bs = planWeek(d, WS, MON);
    expect(labels(bs)).toEqual(['a:60', 'b:60', 'b:60']);
    expect(goalProgress(d.goals[0], bs).planned).toBe(3);
  });
});

describe('Fälligkeit: reicht die Zielzeit nicht, wird zusätzlich eingeplant', () => {
  it('fehlender Teil vor der Fälligkeit als normale Projektaufgabe + Hinweis', () => {
    // Ziel 2 h/Woche (Blöcke verteilt über die Woche); Aufgabe 4 h fällig Mittwoch
    const d = setup([item('a', { estimate: 240, due: '2026-12-02', goalId: 'g' })], [goal({ target: 2 })]);
    const bs = planWeek(d, WS, MON);
    const inGoal = goalBlocks(bs).filter(b => b.projectTask === 'a' && b.date <= '2026-12-02');
    const extra = projBlocks(bs);
    expect(extra.length).toBeGreaterThan(0);
    extra.forEach(b => expect(b.date <= '2026-12-02').toBe(true));
    expect(total(inGoal) + total(extra)).toBeGreaterThanOrEqual(240);
    expect(total(goalBlocks(bs))).toBe(120); // Zielzeit unverändert
    const after = { ...d, blocks: bs };
    expect(analyze(after, WS, MON).map(i => i.text)).toContain('Aufgabe „Aufgabe a“ braucht mehr Zeit als das Ziel „Schreiben“ bis zur Fälligkeit hergibt – zusätzlich eingeplant.');
  });

  it('passt die Aufgabe in die Zielzeit, gibt es keine Zusatzblöcke und keinen Hinweis', () => {
    const d = setup([item('a', { estimate: 60, due: '2026-12-04', goalId: 'g' })]);
    const bs = planWeek(d, WS, MON);
    expect(projBlocks(bs)).toEqual([]);
    expect(analyze({ ...d, blocks: bs }, WS, MON).some(i => i.text.includes('zusätzlich eingeplant'))).toBe(false);
  });

  it('Fälligkeit in einer späteren Woche: geschätzte Zielzeit der Wochen bis dahin zählt mit', () => {
    // 4 h/Woche, Aufgabe 6 h fällig nächsten Donnerstag: diese Woche 4 h + Mo–Do nächster Woche 4/7 · 4 h → passt
    const ok = setup([item('a', { estimate: 360, due: '2026-12-10', goalId: 'g' })]);
    expect(projBlocks(planWeek(ok, WS, MON))).toEqual([]);
    // 6 h bis nächsten Mittwoch passen nicht (4 h + 3/7 · 4 h): der fehlende Teil wird schon jetzt zusätzlich eingeplant
    const tight = setup([item('a', { estimate: 360, due: '2026-12-09', goalId: 'g' })]);
    expect(total(projBlocks(planWeek(tight, WS, MON)))).toBe(30); // 360 − 240 − 102,9 → 17,1 → 30 min
  });

  it('überfällige Aufgaben nehmen zuerst die Zielzeit, ohne Zusatzblöcke', () => {
    const d = setup([item('a', { estimate: 60, goalId: 'g' }), item('late', { estimate: 60, due: '2026-11-20', goalId: 'g' })]);
    const bs = planWeek(d, WS, MON);
    expect(goalBlocks(bs)[0].projectTask).toBe('late');
    expect(projBlocks(bs)).toEqual([]);
  });
});

describe('Fortschritt: erledigte Zielblöcke zählen für Ziel und Aufgabe', () => {
  const doneBlock = (id: string, task: string, start: number, end: number): Block =>
    ({ id, weekStart: WS, date: WS, start, end, source: { type: 'goal', id: 'g' }, projectTask: task, status: 'done' });

  it('Restzeit = Schätzung − erledigte Minuten; Ziel zählt dieselben Minuten', () => {
    const items = [item('a', { estimate: 120, goalId: 'g' }), item('b', { estimate: 120, goalId: 'g' })];
    const d = setup(items, [goal()], {}, { blocks: [doneBlock('x', 'a', 480, 540)] });
    const now = { date: WS, min: 600 };
    const bs = planWeek(d, WS, now);
    const p = goalProgress(d.goals[0], bs);
    expect(p.done).toBe(1);
    expect(p.done + p.planned).toBe(4);
    // a: 60 min erledigt, 60 min Rest
    expect(total(goalBlocks(bs).filter(b => b.projectTask === 'a' && b.status === 'planned'))).toBe(60);
    expect(itemProgress(items[0], items, { blocks: bs, history: [] })).toMatchObject({ estimate: 120, done: 60, planned: 60, complete: false });
  });

  it('alles erledigt: Aufgabe bekommt keine Zielzeit mehr, „Als Erledigt markieren“ wird angeboten', () => {
    const items = [item('a', { estimate: 60, goalId: 'g' })];
    const d = setup(items, [goal()], {}, { blocks: [doneBlock('x', 'a', 480, 540)] });
    const bs = planWeek(d, WS, { date: WS, min: 600 });
    expect(goalBlocks(bs).filter(b => b.status === 'planned').every(b => !b.projectTask)).toBe(true);
    expect(itemProgress(items[0], items, { blocks: bs, history: [] }).complete).toBe(true);
  });

  it('Archiv: erledigte Zielblöcke zählen für das Ziel und für die Aufgabe', () => {
    const d = setup([item('a', { estimate: 60, goalId: 'g' })], [goal()], {}, { blocks: [doneBlock('x', 'a', 480, 540)] });
    const s = summarizeWeek(d, WS);
    expect(s.goals.g.minutes).toBe(60);
    expect(s.tasks.a).toBe(60);
  });
});

describe('Stabile Planung mit Aufgaben im Ziel', () => {
  const times = (bs: Block[]) => goalBlocks(bs).map(b => `${b.date} ${b.start}-${b.end}`);
  /** Zeitbereiche der Zielblöcke, aufeinanderfolgende Teile zusammengefasst. */
  const ranges = (bs: Block[]) => {
    const out: string[] = [];
    let last: Block | null = null;
    for (const b of goalBlocks(bs)) {
      if (last && last.date === b.date && last.end === b.start) out[out.length - 1] = out[out.length - 1].replace(/-\d+$/, `-${b.end}`);
      else out.push(`${b.date} ${b.start}-${b.end}`);
      last = b;
    }
    return out;
  };

  it('erneutes Planen ändert nichts (gleiche ids, Zeiten, Aufgaben)', () => {
    const items = [item('a', { estimate: 30, goalId: 'g' }), item('b', { estimate: 45, goalId: 'g' })];
    const d1 = replan(setup(items), [WS], MON);
    const d2 = replan(d1, [WS], MON);
    expect(d2.blocks).toEqual(d1.blocks);
  });

  it('Aufgabe erledigt: Zielblöcke werden nur neu beschriftet, nicht verschoben', () => {
    const items = [item('a', { estimate: 30, goalId: 'g' }), item('b', { estimate: 45, goalId: 'g' })];
    const d1 = replan(setup(items), [WS], MON);
    const items2 = [item('a', { estimate: 30, goalId: 'g', status: 'done' }), items[1]];
    const d2 = replan(syncMirror(d1, [proj()], items2), [WS], MON);
    expect(ranges(d2.blocks)).toEqual(ranges(d1.blocks));
    expect(labels(d2.blocks)).toEqual(['b:45', '–:15', '–:60', '–:60', '–:60']);
    // erster Teil behält seine id
    expect(goalBlocks(d2.blocks)[0].id).toBe(goalBlocks(d1.blocks)[0].id);
  });

  it('Zuordnen/Entfernen einer Aufgabe bewegt andere Ziele nicht', () => {
    const other = goal({ id: 'o', title: 'Sport', target: 3 });
    const items = [item('a', { estimate: 120 })];
    const d1 = replan(setup(items, [goal(), other]), [WS], MON);
    const d2 = replan(syncMirror(d1, [proj()], [item('a', { estimate: 120, goalId: 'g' })]), [WS], MON);
    expect(times(goalBlocks(d2.blocks, 'o'))).toEqual(times(goalBlocks(d1.blocks, 'o')));
    expect(ranges(d2.blocks)).toEqual(ranges(d1.blocks));
    expect(projBlocks(d2.blocks)).toEqual([]);
    const d3 = replan(syncMirror(d2, [proj()], [item('a', { estimate: 120, goalId: '' })]), [WS], MON);
    expect(times(goalBlocks(d3.blocks, 'o'))).toEqual(times(goalBlocks(d1.blocks, 'o')));
    expect(total(projBlocks(d3.blocks))).toBe(120);
  });

  it('laufender erster Teil: der direkt anschließende Rest bleibt an seiner Stelle', () => {
    const items = [item('a', { estimate: 30, goalId: 'g' }), item('b', { estimate: 60, goalId: 'g' })];
    const d1 = replan(setup(items), [WS], MON);
    const first = goalBlocks(d1.blocks)[0];
    const now = { date: first.date, min: first.start + 10 };
    const d2 = replan(d1, [WS], now);
    expect(ranges(d2.blocks)).toEqual(ranges(d1.blocks));
    expect(labels(d2.blocks)).toEqual(labels(d1.blocks));
  });
});
