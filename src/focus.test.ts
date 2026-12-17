import { describe, expect, it } from 'vitest';
import {
  addFocusTime, autoEnd, defaultDuration, FOCUS_GOAL_ID, focusAvailable, focusGoal, focusIssues, focusQueue, focusSlotAt, goalFocusMinutes,
  markRisks, moveInQueue, nextFocusSlot, nextItem, queueCandidates, runningSession, sessionMinutes, setFocusHours, setOrder, spentOn, startSession,
  stopSession, suggestedQueue,
} from './focus';
import { effectiveTarget, fixedFocusMinutes, isFocusBlock, planWeek, replan } from './scheduler';
import { CURRENT_VERSION, emptyData, migrate } from './store';
import { archiveOld } from './archive';
import { Block, Data, FixedEvent, FocusSession, Goal, ProjectTask, Task } from './types';

// Feste Uhr: Mo 30.11.2026
const WS = '2026-11-30', DI = '2026-12-01', MI = '2026-12-02', FR = '2026-12-04';
const MON = { date: WS, min: 0 };
const ALL = [0, 1, 2, 3, 4, 5, 6];

const pt = (id: string, p: Partial<ProjectTask> = {}): ProjectTask =>
  ({ id, projectId: 'p1', project: 'Thesis', title: `Aufgabe ${id}`, minutes: 60, priority: 2, done: false, ...p });
const task = (id: string, p: Partial<Task> = {}): Task => ({ id, title: `Eigene ${id}`, minutes: 30, priority: 2, done: false, ...p });
const goal = (p: Partial<Goal> = {}): Goal => ({ id: 'g', title: 'Schreiben', kind: 'hours', target: 2, sessionMinutes: 60, window: 'any', days: ALL, color: '#a00', ...p });
const sess = (p: Partial<FocusSession> & { ref: FocusSession['ref'] }): FocusSession =>
  ({ id: `s${Math.random().toString(36).slice(2, 8)}`, date: WS, start: 600, end: 660, title: '', ...p });
const fev = (p: Partial<FixedEvent> = {}): FixedEvent => ({ id: 'fx', kind: 'focus', title: 'Fokuszeit', start: 8 * 60, end: 10 * 60, weekdays: [1], ...p });
const data = (p: Partial<Data> = {}): Data => ({ ...emptyData(), ...p });
const keys = (d: Data, now = MON) => focusQueue(d, now).items.map(i => i.key);

describe('Fokuszeit im Kalender', () => {
  it('„X Stunden pro Woche“: der Planer legt Fokusblöcke ohne Aufgabe', () => {
    const d = setFocusHours(data(), 4);
    const g = focusGoal(d)!;
    expect(g).toMatchObject({ id: FOCUS_GOAL_ID, title: 'Fokuszeit', kind: 'hours', target: 4, focusTime: true });
    const bs = planWeek(d, WS, MON).filter(b => b.source.id === g.id);
    expect(bs.reduce((s, b) => s + b.end - b.start, 0)).toBe(240);
    expect(bs.every(b => isFocusBlock(d, b) && !b.projectTask)).toBe(true);
    // Wochenstunden ändern: dasselbe Ziel
    expect(setFocusHours(d, 6).goals).toHaveLength(1);
    expect(focusGoal(setFocusHours(d, 6))!.target).toBe(6);
  });

  it('feste Fokuszeiten zählen für die Wochenstunden mit; beides geht zusammen', () => {
    const d = setFocusHours(data({ events: [fev()] }), 4);
    expect(fixedFocusMinutes(d, WS)).toBe(120);
    expect(effectiveTarget(d, focusGoal(d)!, WS)).toBe(2);
    const bs = planWeek(d, WS, MON).filter(b => b.source.id === FOCUS_GOAL_ID);
    expect(bs.reduce((s, b) => s + b.end - b.start, 0)).toBe(120);
    // feste Fokuszeit belegt die Zeit wie ein Termin
    expect(bs.some(b => b.date === DI && b.start < 600 && b.end > 480)).toBe(false);
    // Fokuszeiten am Dienstag: die feste (8–10) ist dabei
    expect(focusSlotAt(d, { date: DI, min: 9 * 60 })).toMatchObject({ eventId: 'fx', start: 480, end: 600 });
    expect(nextFocusSlot(d, MON)).toBeDefined();
  });

  it('verfügbare Fokuszeit bis zu einer Frist: geplante Blöcke, feste Zeiten, spätere Wochen geschätzt', () => {
    const d = replan(data({ events: [fev()] }), [WS], MON);
    expect(focusAvailable(d, MON, FR)).toBe(120);
    expect(focusAvailable(d, MON, '2026-12-08')).toBe(240);
    const h = replan(setFocusHours(data(), 5, { days: [0, 1, 2, 3, 4] }), [WS], MON);
    // nächste Woche noch nicht geplant: 5 h auf 5 Tage → Mo 7.12. = 1 h
    expect(focusAvailable(h, MON, '2026-12-07') - focusAvailable(h, MON, '2026-12-06')).toBe(60);
  });

  it('vergangener Fokusblock: erledigt, wenn darin gearbeitet wurde, sonst verpasst', () => {
    const d0 = setFocusHours(data(), 1);
    const fb = (id: string, date: string): Block => ({ id, weekStart: WS, date, start: 600, end: 660, source: { type: 'goal', id: FOCUS_GOAL_ID }, status: 'planned', locked: true });
    const d = { ...d0, blocks: [fb('a', WS), fb('b', DI)], focusSessions: [sess({ ref: { type: 'task', id: 'x' }, date: WS, start: 610, end: 640 })] };
    const after = replan(d, [WS], { date: MI, min: 0 });
    expect(after.blocks.find(b => b.id === 'a')!.status).toBe('done');
    expect(after.blocks.find(b => b.id === 'b')!.status).toBe('missed');
  });
});

describe('Fokus-Liste', () => {
  it('enthält offene Projektaufgaben, eigene Aufgaben und Ziele „in der Fokuszeit“ – ohne Ausgeschlossene', () => {
    const d = data({
      projectTasks: [pt('a'), pt('b', { done: true }), pt('c', { projectId: 'p2', project: 'Garten' })],
      tasks: [task('t'), task('u', { done: true })],
      goals: [goal({ inFocus: true }), goal({ id: 'sport', title: 'Sport' })],
      focus: { excludedProjects: ['p2'] },
    });
    expect(queueCandidates(d, MON).map(i => i.key).sort()).toEqual(['goal:g', 'project:a', 'task:t']);
  });

  it('Ziel mit offenen Aufgaben: die Aufgaben stehen in der Liste, nicht das Ziel; ihre Zeit zählt für das Ziel', () => {
    const d = data({ projectTasks: [pt('a', { goalId: 'g' })], goals: [goal({ inFocus: true })] });
    const q = queueCandidates(d, MON);
    expect(q.map(i => i.key)).toEqual(['project:a']);
    expect(q[0]).toMatchObject({ owner: 'goal:g', goalId: 'g' });
    const s = startSession(d, { type: 'project', id: 'a' }, { date: WS, min: 600 }, 30);
    expect(runningSession(s)).toMatchObject({ goalId: 'g', projectId: 'p1', title: 'Thesis: Aufgabe a', plan: 30 });
    const done = stopSession(s, { date: WS, min: 630 });
    expect(goalFocusMinutes(done, 'g', WS)).toBe(30);
    expect(spentOn(done, { type: 'project', id: 'a' })).toBe(30);
  });

  it('Vorschlag: dringende Fristen zuerst, dann Ausgewogenheit, dann Priorität, dann Reihenfolge im Projekt', () => {
    const d = setFocusHours(data({
      projectTasks: [
        pt('a1', { order: 2 }), pt('a2', { order: 1 }), pt('hi', { priority: 1, order: 3 }),
        pt('due', { deadline: DI, order: 9 }),
        pt('b1', { projectId: 'p2', project: 'Garten' }),
      ],
    }), 10);
    const plan = replan(d, [WS], MON);
    // p1 hatte diese Woche schon Zeit, p2 noch nicht → Garten vor Thesis (außer der dringenden Frist morgen)
    const withTime = { ...plan, focusSessions: [sess({ ref: { type: 'project', id: 'a1' }, projectId: 'p1' })] };
    expect(suggestedQueue(withTime, MON).map(i => i.ref.id)).toEqual(['due', 'b1', 'hi', 'a2', 'a1']);
  });

  it('Ausgewogenheit nach Anteil: Projekt-Wochenstunden bzw. Ziel – wer seinen Anteil schon hat, kommt später', () => {
    const d = data({
      projectTasks: [pt('a', { weekly: 120 }), pt('b', { projectId: 'p2', project: 'Garten', weekly: 600 })],
      focusSessions: [
        sess({ ref: { type: 'project', id: 'a' }, projectId: 'p1', start: 600, end: 720 }), // p1: 2 h von 2 h
        sess({ ref: { type: 'project', id: 'b' }, projectId: 'p2', start: 800, end: 980 }), // p2: 3 h von 10 h
      ],
    });
    expect(suggestedQueue(d, { date: WS, min: 1000 }).map(i => i.ref.id)).toEqual(['b', 'a']);
  });

  it('Frist in Gefahr: „Frist!“ mit fehlender Zeit, auch wenn die Frist noch nicht morgen ist', () => {
    const d = replan(setFocusHours(data({ projectTasks: [pt('big', { minutes: 600, deadline: FR }), pt('x')] }), 2), [WS], MON);
    const items = markRisks(d, MON, queueCandidates(d, MON));
    const big = items.find(i => i.ref.id === 'big')!;
    expect(big.risk).toMatchObject({ deadline: FR, overdue: false });
    expect(big.risk!.missing).toBe(600 - focusAvailable(d, MON, FR));
    expect(items.find(i => i.ref.id === 'x')!.risk).toBeUndefined();
    expect(suggestedQueue(d, MON)[0].ref.id).toBe('big');
  });

  it('eigene Reihenfolge (Ziehen) hat Vorrang; neue Punkte kommen dahinter; „nach oben“; zurück zum Vorschlag', () => {
    let d = data({ projectTasks: [pt('a', { order: 1 }), pt('b', { order: 2 }), pt('c', { order: 3 })] });
    expect(keys(d)).toEqual(['project:a', 'project:b', 'project:c']);
    d = moveInQueue(d, MON, 'project:c', 0);
    expect(keys(d)).toEqual(['project:c', 'project:a', 'project:b']);
    expect(focusQueue(d, MON).manual).toBe(true);
    d = { ...d, projectTasks: [...d.projectTasks!, pt('n', { order: 0 })] };
    expect(keys(d)).toEqual(['project:c', 'project:a', 'project:b', 'project:n']);
    expect(keys(setOrder(d, []))[0]).toBe('project:n');
  });

  it('Ort der Fokuszeit: bevorzugte Punkte zuerst, ausgeschlossene nie', () => {
    const d = data({ places: [{ id: 'uni', name: 'Uni', color: '#00f' }], projectTasks: [pt('a', { order: 1, excludedPlaces: ['uni'] }), pt('b', { order: 2 }), pt('c', { order: 3, preferredPlaces: ['uni'] })] });
    expect(nextItem(d, MON)!.ref.id).toBe('a');
    expect(nextItem(d, MON, { placeId: 'uni' })!.ref.id).toBe('c');
    expect(nextItem(d, MON, { placeId: 'uni' }, ['project:c'])!.ref.id).toBe('b');
  });

  it('„Wie lange?“: Restschätzung, höchstens bis zum Ende der Fokuszeit', () => {
    expect(defaultDuration({ remaining: 50 })).toBe(60);
    expect(defaultDuration({ remaining: 50 }, 30)).toBe(30);
    expect(defaultDuration({ remaining: 0 })).toBe(60);
    expect(defaultDuration(undefined, 200)).toBe(60);
  });
});

describe('Fokus-Einheiten', () => {
  it('„Erledigt“ hakt den Punkt ab, der nächste erscheint; „Stopp“ speichert nur die Zeit', () => {
    const d = data({ projectTasks: [pt('a', { order: 1 }), pt('b', { order: 2 })], tasks: [] });
    let x = startSession(d, nextItem(d, MON)!.ref, { date: WS, min: 600 }, 45);
    expect(runningSession(x)!.ref.id).toBe('a');
    expect(sessionMinutes(runningSession(x)!, { date: WS, min: 620 })).toBe(20);
    x = stopSession(x, { date: WS, min: 630 }, true);
    expect(runningSession(x)).toBeUndefined();
    expect(x.projectTasks!.find(t => t.id === 'a')!.done).toBe(true);
    expect(x.focusSessions).toEqual([expect.objectContaining({ start: 600, end: 630, done: true })]);
    expect(nextItem(x, MON)!.ref.id).toBe('b');
    // Stopp: Zeit gespeichert, nicht abgehakt
    const y = stopSession(startSession(x, { type: 'project', id: 'b' }, { date: WS, min: 700 }, 30), { date: WS, min: 715 });
    expect(y.projectTasks!.find(t => t.id === 'b')!.done).toBe(false);
    expect(spentOn(y, { type: 'project', id: 'b' })).toBe(15);
    // sofort gestoppt: keine leere Einheit
    expect(stopSession(startSession(y, { type: 'project', id: 'b' }, { date: WS, min: 800 }, 30), { date: WS, min: 800 }).focusSessions).toHaveLength(2);
  });

  it('eigene Aufgabe erledigt; neue Einheit beendet die laufende; abgelaufene Dauer endet von selbst', () => {
    const d = data({ tasks: [task('t'), task('u')] });
    let x = startSession(d, { type: 'task', id: 't' }, { date: WS, min: 600 }, 30);
    x = startSession(x, { type: 'task', id: 'u' }, { date: WS, min: 610 }, 15);
    expect(x.focusSessions!.map(s => [s.ref.id, s.end])).toEqual([['t', 610], ['u', undefined]]);
    expect(autoEnd(x, { date: WS, min: 620 })).toBe(x);
    const ended = autoEnd(x, { date: WS, min: 700 });
    expect(runningSession(ended)).toBeUndefined();
    expect(ended.focusSessions![1].end).toBe(625);
    expect(stopSession(startSession(d, { type: 'task', id: 't' }, { date: WS, min: 600 }, 30), { date: WS, min: 610 }, true).tasks[0].done).toBe(true);
  });

  it('Archiv: alte Einheiten werden zur Wochen-Zusammenfassung (Aufgabe und Ziel)', () => {
    const old = '2026-09-07';
    const d = data({
      goals: [goal({ inFocus: true })],
      focusSessions: [sess({ id: 'o1', date: old, ref: { type: 'project', id: 'a' }, goalId: 'g' }), sess({ id: 'n1', ref: { type: 'task', id: 't' } })],
    });
    const a = archiveOld(d, WS);
    expect(a.focusSessions!.map(s => s.id)).toEqual(['n1']);
    const w = a.history.find(h => h.weekStart === old)!;
    expect(w.tasks.a).toBe(60);
    expect(w.goals.g).toMatchObject({ done: 1, minutes: 60 });
    expect(archiveOld(a, WS)).toBe(a);
  });
});

describe('Assistent: Fristen und Fokuszeit', () => {
  it('„Bis Fr fehlen … Fokuszeit“ mit Knöpfen: zusätzliche Fokuszeit bzw. mehr Wochenstunden', () => {
    const d = replan(setFocusHours(data({ projectTasks: [pt('big', { minutes: 600, deadline: FR })] }), 2), [WS], MON);
    const issue = focusIssues(d, WS, MON).find(i => i.text.startsWith('Bis Fr 4.12. fehlen'))!;
    expect(issue.text).toContain('Fokuszeit für „Thesis: Aufgabe big“');
    expect(issue.actions!.map(a => a.label)).toEqual([expect.stringMatching(/^\+.+ Fokuszeit bis Fr 4\.12\.$/), expect.stringMatching(/^Fokuszeit auf .+ pro Woche$/)]);
    // zusätzliche Fokuszeit: Risiko weg
    const more = replan(issue.actions![0].apply(d, MON), [WS], MON);
    expect(focusIssues(more, WS, MON).some(i => i.text.startsWith('Bis Fr 4.12.'))).toBe(false);
    expect(more.blocks.filter(b => b.extra).every(b => b.locked && b.source.id === FOCUS_GOAL_ID && b.date <= FR)).toBe(true);
  });

  it('keine Fokuszeit, aber offene Punkte: Hinweis mit „Fokuszeit einrichten“', () => {
    const d = data({ tasks: [task('t')] });
    const i = focusIssues(d, WS, MON).find(x => x.text.startsWith('Keine Fokuszeit'))!;
    expect(i.text).toBe('Keine Fokuszeit eingerichtet: 1 Punkt wartet in der Fokus-Liste.');
    expect(focusGoal(i.actions![0].apply(d, MON))!.target).toBe(5);
  });

  it('Ziele in der Fokuszeit brauchen mehr als die Fokuszeit hat', () => {
    const d = setFocusHours(data({ goals: [goal({ inFocus: true, target: 6 })] }), 3);
    const i = focusIssues(d, WS, MON).find(x => x.text.startsWith('Ziele in der Fokuszeit'))!;
    expect(i.text).toBe('Ziele in der Fokuszeit brauchen 6 h pro Woche, die Fokuszeit hat 3 h.');
    expect(focusGoal(i.actions![0].apply(d, MON))!.target).toBe(6);
  });

  it('zusätzliche Fokuszeit nur in freier Zeit, höchstens 3 h je Block', () => {
    const d = data({ events: [{ id: 'w', title: 'Arbeit', start: 420, end: 1020, date: WS }] });
    const x = addFocusTime(d, MON, 240, WS);
    const bs = x.blocks.filter(b => b.extra);
    // Mo frei erst ab 17:15 (Puffer) bis 22:00: 3 h, Puffer, 1 h
    expect(bs.map(b => [b.start, b.end])).toEqual([[1035, 1215], [1230, 1290]]);
    bs.forEach(b => expect(b.extra).toBe(b.end - b.start));
  });
});

describe('Migration v3 → v4', () => {
  const v3 = {
    version: 3,
    events: [], places: [], absences: [], history: [], external: [],
    goals: [goal(), { ...goal(), id: 'sport', title: 'Sport', kind: 'sessions', target: 3 }],
    tasks: [task('t', { minutes: 120 })],
    projectTasks: [pt('a', { goalId: 'g' }), pt('b', { minutes: 90 })],
    blocks: [
      { id: 'tp', weekStart: WS, date: WS, start: 600, end: 660, source: { type: 'task', id: 't' }, status: 'planned' },
      { id: 'td', weekStart: WS, date: WS, start: 500, end: 560, source: { type: 'task', id: 't' }, status: 'done' },
      { id: 'pp', weekStart: WS, date: DI, start: 600, end: 660, source: { type: 'project', id: 'b' }, status: 'planned', locked: true },
      { id: 'gi', weekStart: WS, date: MI, start: 600, end: 660, source: { type: 'goal', id: 'g' }, status: 'planned', projectTask: 'a', extra: 15 },
      { id: 'gd', weekStart: WS, date: WS, start: 700, end: 760, source: { type: 'goal', id: 'g' }, status: 'done', projectTask: 'a' },
    ],
    settings: {},
  };

  it('Aufgabenblöcke entfallen (erledigte bleiben), „Block im Block“-Beschriftung weg, verknüpfte Ziele in der Fokuszeit, Fokuszeit angelegt', () => {
    expect(CURRENT_VERSION).toBe(4);
    const d = migrate(JSON.parse(JSON.stringify(v3)));
    expect(d.version).toBe(4);
    expect(d.blocks.map(b => b.id).sort()).toEqual(['gd', 'gi', 'td']);
    expect(d.blocks.find(b => b.id === 'gi')).not.toHaveProperty('projectTask');
    expect(d.blocks.find(b => b.id === 'gi')).not.toHaveProperty('extra');
    expect(d.blocks.find(b => b.id === 'gd')!.projectTask).toBe('a');
    expect(d.goals.find(g => g.id === 'g')!.inFocus).toBe(true);
    expect(d.goals.find(g => g.id === 'sport')!.inFocus).toBeUndefined();
    // Fokuszeit = Wochenzeit der Ziele in der Fokuszeit (2 h)
    expect(focusGoal(d)).toMatchObject({ id: FOCUS_GOAL_ID, target: 2, focusTime: true });
    // idempotent
    expect(migrate(JSON.parse(JSON.stringify(d)))).toEqual(d);
  });

  it('ohne verknüpfte Ziele: Fokuszeit aus offenen Schätzungen (2–10 h); ohne offene Aufgaben keine', () => {
    const d = migrate({ ...JSON.parse(JSON.stringify(v3)), projectTasks: [pt('b', { minutes: 90 })] });
    expect(focusGoal(d)!.target).toBe(3.5); // 120 + 90 min
    const none = migrate({ ...JSON.parse(JSON.stringify(v3)), tasks: [], projectTasks: [] });
    expect(focusGoal(none)).toBeUndefined();
  });
});
