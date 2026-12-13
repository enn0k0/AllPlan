import { describe, expect, it } from 'vitest';
import { analyze, planWeek, replan, titleOf } from '../scheduler';
import { emptyData } from '../store';
import { summarizeWeek } from '../archive';
import { Block, Data } from '../types';
import { buildMirror, itemProgress, schedulable, syncMirror, taskPriority } from './adapter';
import { Item, newItem, newProject, Project } from './model';

const WS = '2026-11-30'; // Montag
const MON = { date: WS, min: 0 };

const proj = (p: Partial<Project> = {}) => newProject('p1', { name: 'Umzug', color: '#3366FF', version: 1, ...p });
const item = (id: string, p: Partial<Item> = {}) => newItem(id, { projectId: 'p1', title: `Aufgabe ${id}`, version: 1, ...p });
const projBlocks = (bs: Block[]) => bs.filter(b => b.source.type === 'project' && b.status === 'planned');
const total = (bs: Block[]) => bs.reduce((s, b) => s + b.end - b.start, 0);

function planned(projects: Project[], items: Item[], d: Data = emptyData()): Data {
  return syncMirror(d, projects, items);
}

describe('Projektaufgaben → Planer', () => {
  it('nur geschätzte, offene, einplanbare Aufgaben landen im Spiegel', () => {
    const p = proj();
    const items = [
      item('a', { estimate: 90, due: '2026-12-03', priority: 3, places: { preferred: ['uni'], excluded: [] } }),
      item('b'), // ohne Schätzung
      item('c', { estimate: 60, status: 'done' }),
      item('d', { estimate: 60, noSchedule: true }),
    ];
    const m = buildMirror([p], items, []);
    expect(m).toEqual([{ id: 'a', projectId: 'p1', project: 'Umzug', title: 'Aufgabe a', minutes: 90, priority: 1, done: false, color: '#3366ff', deadline: '2026-12-03', preferredPlaces: ['uni'] }]);
    expect(buildMirror([proj({ archived: true })], items, [])).toEqual([]);
    expect(taskPriority(0)).toBe(3);
  });

  it('Planer erzeugt Blöcke vor der Fälligkeit; Titel „Projekt: Aufgabe“', () => {
    const d = planned([proj()], [item('a', { estimate: 240, due: '2026-12-02' })]);
    const bs = projBlocks(planWeek(d, WS, MON));
    expect(total(bs)).toBe(240);
    bs.forEach(b => expect(b.date < '2026-12-02').toBe(true));
    expect(bs[0].source).toEqual({ type: 'project', id: 'a' });
    expect(titleOf(d, bs[0])).toBe('Umzug: Aufgabe a');
  });

  it('Restzeit = Schätzung − erledigte Blöcke; Blöcke à 120 min wie Aufgaben', () => {
    let d = planned([proj()], [item('a', { estimate: 300 })]);
    d = { ...d, blocks: [{ id: 'x', weekStart: WS, date: WS, start: 480, end: 540, source: { type: 'project', id: 'a' }, status: 'done' }] };
    const bs = projBlocks(planWeek(d, WS, MON));
    expect(total(bs)).toBe(240);
    expect(bs.every(b => b.end - b.start <= 120)).toBe(true);
  });

  it('Hauptaufgabe mit geschätzten Unteraufgaben: Unteraufgaben werden eingeplant, Summe am Elternteil', () => {
    const items = [item('a', { estimate: 500 }), item('s1', { parentId: 'a', estimate: 60 }), item('s2', { parentId: 'a', estimate: 30 })];
    const m = buildMirror([proj()], items, []);
    expect(m.map(x => x.id)).toEqual(['s1', 's2']);
    const d = planned([proj()], items);
    const pr = itemProgress(items[0], items, { blocks: [{ id: 'x', weekStart: WS, date: WS, start: 0, end: 30, source: { type: 'project', id: 's1' }, status: 'done' }], history: [] });
    expect(pr).toMatchObject({ estimate: 90, done: 30, complete: false });
    expect(projBlocks(planWeek(d, WS, MON)).map(b => b.source.id).sort()).toEqual(['s1', 's2']);
  });

  it('erledigte Aufgabe mit Blöcken bleibt (done) im Spiegel, damit erledigte Blöcke erhalten bleiben', () => {
    const items = [item('a', { estimate: 60, status: 'done' })];
    const blocks: Block[] = [{ id: 'x', weekStart: WS, date: WS, start: 480, end: 540, source: { type: 'project', id: 'a' }, status: 'done' }];
    const m = buildMirror([proj()], items, blocks);
    expect(m).toHaveLength(1);
    expect(m[0].done).toBe(true);
    const d = { ...planned([proj()], items, { ...emptyData(), blocks }) };
    const after = replan(d, [WS], MON);
    expect(after.blocks.filter(b => b.source.type === 'project')).toHaveLength(1);
    // Gelöscht → Spiegel leer, Planer verwirft den Block
    const gone = replan(syncMirror(after, [proj()], []), [WS], MON);
    expect(gone.blocks).toHaveLength(0);
  });

  it('syncMirror liefert dasselbe Objekt, wenn sich nichts ändert', () => {
    const d = planned([proj()], [item('a', { estimate: 60 })]);
    expect(syncMirror(d, [proj()], [item('a', { estimate: 60 })])).toBe(d);
  });

  it('Fortschritt und „alles erledigt“', () => {
    const it0 = item('a', { estimate: 120 });
    const bl = (s: Block['status'], m: number): Block => ({ id: `${s}${m}`, weekStart: WS, date: WS, start: 0, end: m, source: { type: 'project', id: 'a' }, status: s });
    expect(itemProgress(it0, [it0], { blocks: [bl('done', 60), bl('planned', 30)], history: [] })).toEqual({ estimate: 120, done: 60, planned: 30, unplanned: 30, complete: false });
    expect(itemProgress(it0, [it0], { blocks: [bl('done', 60)], history: [{ weekStart: '2026-01-05', goals: {}, tasks: { a: 60 } }] }).complete).toBe(true);
    expect(schedulable(it0, proj(), [it0])).toBe(true);
  });

  it('Assistent warnt bei Projektaufgaben, die nicht vor die Fälligkeit passen; Archiv zählt Minuten', () => {
    const d0 = planned([proj()], [item('a', { estimate: 6000, due: '2026-12-01' })]);
    const d = replan(d0, [WS], MON);
    const issues = analyze(d, WS, MON);
    expect(issues.some(i => i.text.includes('Projektaufgabe „Umzug: Aufgabe a“ passt nicht'))).toBe(true);
    const done = { ...d, blocks: d.blocks.map(b => ({ ...b, status: 'done' as const })) };
    expect(summarizeWeek(done, WS).tasks.a).toBeGreaterThan(0);
  });
});
