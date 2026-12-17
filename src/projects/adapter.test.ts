import { describe, expect, it } from 'vitest';
import { planWeek, replan, titleOf } from '../scheduler';
import { emptyData } from '../store';
import { summarizeWeek } from '../archive';
import { focusIssues, queueCandidates, setFocusHours } from '../focus';
import { Block, Data, FocusSession } from '../types';
import { buildMirror, inFocus, itemProgress, projectWeekMinutes, syncMirror, taskPriority } from './adapter';
import { Item, newItem, newProject, Project } from './model';

const WS = '2026-11-30'; // Montag
const MON = { date: WS, min: 0 };

const proj = (p: Partial<Project> = {}) => newProject('p1', { name: 'Umzug', color: '#3366FF', version: 1, ...p });
const item = (id: string, p: Partial<Item> = {}) => newItem(id, { projectId: 'p1', title: `Aufgabe ${id}`, version: 1, ...p });
const session = (p: Partial<FocusSession> & { ref: FocusSession['ref'] }): FocusSession =>
  ({ id: `s-${p.ref.id}-${p.start ?? 600}`, date: WS, start: 600, end: 660, title: '', ...p });

function mirrored(projects: Project[], items: Item[], d: Data = emptyData()): Data {
  return syncMirror(d, projects, items);
}

describe('Projektaufgaben → Fokus-Liste (Spiegel)', () => {
  it('offene Aufgaben landen im Spiegel – auch ohne Schätzung; erledigte, „nicht in Fokuszeit“ und archivierte nicht', () => {
    const p = proj({ weeklyMinutes: 300 });
    const items = [
      item('a', { estimate: 90, due: '2026-12-03', priority: 3, places: { preferred: ['uni'], excluded: [] } }),
      item('b'), // ohne Schätzung
      item('c', { estimate: 60, status: 'done' }),
      item('d', { estimate: 60, noSchedule: true }),
    ];
    const m = buildMirror([p], items, []);
    expect(m.map(x => x.id)).toEqual(['a', 'b']);
    expect(m[0]).toEqual({ id: 'a', projectId: 'p1', project: 'Umzug', title: 'Aufgabe a', minutes: 90, priority: 1, done: false, color: '#3366ff', deadline: '2026-12-03', preferredPlaces: ['uni'], weekly: 300 });
    expect(m[1]).toMatchObject({ id: 'b', minutes: 0 });
    expect(buildMirror([proj({ archived: true })], items, [])).toEqual([]);
    expect(taskPriority(0)).toBe(3);
  });

  it('Projektaufgaben bekommen keine festen Blöcke mehr; alte erledigte Blöcke behalten ihren Titel', () => {
    const d = mirrored([proj()], [item('a', { estimate: 240, due: '2026-12-02' })]);
    expect(planWeek(d, WS, MON).filter(b => b.source.type === 'project')).toHaveLength(0);
    const old: Block = { id: 'x', weekStart: WS, date: WS, start: 480, end: 540, source: { type: 'project', id: 'a' }, status: 'done' };
    expect(titleOf(d, old)).toBe('Umzug: Aufgabe a');
  });

  it('Hauptaufgabe mit offenen Unteraufgaben: die Unteraufgaben stehen in der Liste, Summe am Elternteil', () => {
    const items = [item('a', { estimate: 500 }), item('s1', { parentId: 'a', estimate: 60 }), item('s2', { parentId: 'a', estimate: 30 })];
    expect(buildMirror([proj()], items, []).map(x => x.id)).toEqual(['s1', 's2']);
    expect(inFocus(items[0], proj(), items)).toBe(false);
    const sessions = [session({ ref: { type: 'project', id: 's1' }, start: 0, end: 30 })];
    const pr = itemProgress(items[0], items, { blocks: [], history: [], focusSessions: sessions });
    expect(pr).toMatchObject({ estimate: 90, done: 30, complete: false });
    // alle Unteraufgaben erledigt → die Hauptaufgabe selbst steht in der Liste
    const done = [items[0], { ...items[1], status: 'done' }, { ...items[2], status: 'done' }];
    expect(buildMirror([proj()], done, []).map(x => x.id)).toEqual(['a']);
  });

  it('nicht mehr offene Aufgabe bleibt (done) im Spiegel, solange alte Blöcke oder Fokus-Einheiten auf sie verweisen', () => {
    const items = [item('a', { estimate: 60, status: 'done' })];
    const blocks: Block[] = [{ id: 'x', weekStart: WS, date: WS, start: 480, end: 540, source: { type: 'project', id: 'a' }, status: 'done' }];
    const m = buildMirror([proj()], items, blocks);
    expect(m).toHaveLength(1);
    expect(m[0].done).toBe(true);
    expect(buildMirror([proj()], items, [], undefined, [session({ ref: { type: 'project', id: 'a' } })])[0].done).toBe(true);
    expect(buildMirror([proj()], items, [])).toEqual([]);
    const d = { ...mirrored([proj()], items, { ...emptyData(), blocks }) };
    const after = replan(d, [WS], MON);
    expect(after.blocks.filter(b => b.source.type === 'project')).toHaveLength(1);
    // Gelöscht → Spiegel leer, Planer verwirft den Block
    const gone = replan(syncMirror(after, [proj()], []), [WS], MON);
    expect(gone.blocks).toHaveLength(0);
  });

  it('syncMirror liefert dasselbe Objekt, wenn sich nichts ändert', () => {
    const d = mirrored([proj()], [item('a', { estimate: 60 })]);
    expect(syncMirror(d, [proj()], [item('a', { estimate: 60 })])).toBe(d);
  });

  it('Fortschritt: Fokus-Einheiten, alte Blöcke und archivierte Wochen zählen', () => {
    const it0 = item('a', { estimate: 120 });
    const bl: Block = { id: 'd', weekStart: WS, date: WS, start: 0, end: 30, source: { type: 'project', id: 'a' }, status: 'done' };
    const fs = [session({ ref: { type: 'project', id: 'a' }, start: 600, end: 630 })];
    expect(itemProgress(it0, [it0], { blocks: [bl], history: [], focusSessions: fs })).toEqual({ estimate: 120, done: 60, planned: 0, unplanned: 60, complete: false });
    expect(itemProgress(it0, [it0], { blocks: [bl], history: [{ weekStart: '2026-01-05', goals: {}, tasks: { a: 90 } }] }).complete).toBe(true);
    // laufende Einheit zählt hier noch nicht
    expect(itemProgress(it0, [it0], { blocks: [], history: [], focusSessions: [{ ...fs[0], end: undefined }] }).done).toBe(0);
    expect(projectWeekMinutes({ blocks: [bl], focusSessions: fs }, WS, new Set(['a']))).toEqual({ done: 60, planned: 0 });
  });

  it('Fokus-Liste und Frist-Warnung für Projektaufgaben; Archiv zählt Fokus-Minuten', () => {
    const d0 = setFocusHours(mirrored([proj()], [item('a', { estimate: 6000, due: '2026-12-01' })]), 2);
    const d = replan(d0, [WS], MON);
    expect(queueCandidates(d, MON).map(i => i.key)).toEqual(['project:a']);
    const issues = focusIssues(d, WS, MON);
    const warn = issues.find(i => i.text.includes('Fokuszeit für „Umzug: Aufgabe a“'));
    expect(warn?.text).toMatch(/^Bis Di 1\.12\. fehlen .+ Fokuszeit für „Umzug: Aufgabe a“\.$/);
    expect(warn?.actions?.map(a => a.label)[0]).toMatch(/^\+.+ Fokuszeit bis Di 1\.12\.$/);
    const withS = { ...d, focusSessions: [session({ ref: { type: 'project', id: 'a' }, projectId: 'p1' })] };
    expect(summarizeWeek(withS, WS).tasks.a).toBe(60);
  });
});
