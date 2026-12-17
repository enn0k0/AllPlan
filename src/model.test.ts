import { describe, expect, it } from 'vitest';
import { activeEvents, analyze, effectiveTarget, externalOn, planWeek, replan } from './scheduler';
import { CURRENT_VERSION, emptyData, migrate, normalize } from './store';
import { archiveCutoff, archiveOld, summarizeWeek } from './archive';
import { reviewGoals, goalStreak, weekResult } from './review';
import { doneMinutes, doneMinutesBySource } from './stats';
import { dueReminders, resolveExtras } from './extras';
import { buildBriefing } from './briefing';
import { addDays } from './time';
import { Absence, Block, BlockStatus, Data, ExternalEvent, Goal, Task } from './types';

const WS = '2026-11-30'; // Montag
const ALL = [0, 1, 2, 3, 4, 5, 6];
const NOW = { date: WS, min: 0 };

const goal = (p: Partial<Goal> = {}): Goal => ({
  id: 'g', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'any', days: ALL, color: '#000', ...p,
});
const task = (p: Partial<Task> = {}): Task => ({ id: 't', title: 'Aufgabe', minutes: 120, priority: 2, done: false, ...p });
let n = 0;
const blk = (p: Partial<Block> & { weekStart: string }): Block => ({
  id: `b${n++}`, date: p.weekStart, start: 600, end: 660, source: { type: 'goal', id: 'g' }, status: 'done', ...p,
});
/** count Blöcke an aufeinanderfolgenden Tagen ab ws */
const blocks = (ws: string, count: number, status: BlockStatus = 'done', p: Partial<Block> = {}) =>
  Array.from({ length: count }, (_, i) => blk({ weekStart: ws, date: addDays(ws, i), status, ...p }));
const ext = (p: Partial<ExternalEvent> = {}): ExternalEvent => ({
  id: `x|${p.date ?? WS}|${p.start ?? 600}`, uid: 'x', calendar: 'Privat', calendarId: 'cal/privat', color: '#1BADF8',
  title: 'Friseur', date: WS, start: 600, end: 660, allDay: false, ...p,
});
const data = (p: Partial<Data> = {}): Data => ({ ...emptyData(), ...p });

/* ---------------- Versionen und Migration ---------------- */

describe('migrate', () => {
  const v1 = {
    version: 1,
    events: [{ id: 'w', title: 'Arbeit', start: 540, end: 1020, weekdays: [0, 1, 2, 3, 4] }],
    goals: [goal()], tasks: [task()], blocks: blocks(WS, 2), absences: [],
    settings: { dayStart: 420, dayEnd: 1320, buffer: 15, maxPerDay: 300, remindMin: 10 },
    unbekannt: { bleibt: true },
  };

  it('v1 → v4 verlustfrei (v4: offene Aufgaben bekommen eine Fokuszeit)', () => {
    const d = migrate(JSON.parse(JSON.stringify(v1)));
    expect(CURRENT_VERSION).toBe(4);
    expect(d.version).toBe(4);
    expect(d.places).toEqual([]);
    expect(d.history).toEqual([]);
    expect(d.external).toEqual([]);
    expect(d.events).toEqual(v1.events);
    expect(d.goals.filter(g => !g.focusTime)).toEqual(v1.goals);
    expect(d.goals.filter(g => g.focusTime)).toHaveLength(1);
    expect(d.tasks).toEqual(v1.tasks);
    expect(d.blocks).toEqual(v1.blocks);
    // remindMin geht in die gemeinsame Standard-Erinnerung über
    const { remindMin, ...settings } = v1.settings;
    expect(d.settings).toMatchObject({ ...settings, defaultAlarms: [remindMin] });
    expect((d as unknown as Record<string, unknown>).unbekannt).toEqual({ bleibt: true });
  });

  it('ohne version gilt v1; aktuelle Version bleibt unverändert; Müll ergibt leere Daten', () => {
    const { version: _, ...noVersion } = v1;
    expect(migrate(noVersion).version).toBe(4);
    const v2 = migrate(v1);
    expect(migrate(JSON.parse(JSON.stringify(v2)))).toEqual(v2);
    expect(migrate(null)).toEqual(emptyData());
    expect(migrate('kaputt')).toEqual(emptyData());
  });

  it('Zusatzfelder und external werden durchgereicht, kaputte Felder abgesichert', () => {
    const e = ext();
    const d = migrate({ ...v1, version: 2, external: [e], goals: [goal({ location: 'Halle', alarms: [10] })], settings: { ...v1.settings, defaultAlarms: [15] } });
    expect(d.external).toEqual([e]);
    expect(d.goals[0]).toMatchObject({ location: 'Halle', alarms: [10] });
    expect(d.settings.defaultAlarms).toEqual([15]);
    const bad = normalize({ external: 'x', history: 3, settings: { defaultAlarms: 'x' } } as unknown as Partial<Data>);
    expect(bad.external).toEqual([]);
    expect(bad.history).toEqual([]);
    expect(bad.settings.defaultAlarms).toEqual([10]);
  });

  it('eine Standard-Erinnerung: defaultAlarms vor remindMin, remindMin wird übernommen und entfernt', () => {
    const s = (x: Record<string, unknown>) => normalize({ settings: x } as unknown as Partial<Data>).settings as unknown as Record<string, unknown>;
    // vorhandenes defaultAlarms gewinnt (auch „keine“)
    expect(s({ remindMin: 5, defaultAlarms: [60, 15, 15] })).toMatchObject({ defaultAlarms: [15, 60] });
    expect(s({ remindMin: 5, defaultAlarms: [] }).defaultAlarms).toEqual([]);
    // sonst die bisherige In-App-Erinnerung
    expect(s({ remindMin: 30 }).defaultAlarms).toEqual([30]);
    expect(s({ remindMin: 0 }).defaultAlarms).toEqual([0]);
    // ohne beides: Standard 10 min
    expect(s({}).defaultAlarms).toEqual([10]);
    expect(s({ remindMin: -3, defaultAlarms: 'x' }).defaultAlarms).toEqual([10]);
    expect(s({ remindMin: 30 })).not.toHaveProperty('remindMin');
    // alte v1-Daten (nur remindMin)
    expect(migrate(v1).settings.defaultAlarms).toEqual([10]);
  });
});

/* ---------------- Archiv ---------------- */

describe('archiveOld', () => {
  const today = '2026-12-09'; // Mittwoch, Woche ab 2026-12-07
  const cutoff = archiveCutoff(today);
  const old1 = addDays(cutoff, -14), old2 = addDays(cutoff, -7);

  it('Grenze: 8 Wochen vor der aktuellen bleiben erhalten', () => {
    expect(cutoff).toBe(addDays('2026-12-07', -56));
  });

  it('fasst Wochen vor der Grenze zusammen, entfernt deren Blöcke und ist idempotent', () => {
    const d = data({
      goals: [goal(), goal({ id: 'p', kind: 'hours', target: 2, sessionMinutes: 90 })],
      tasks: [task()],
      blocks: [
        ...blocks(old1, 2), ...blocks(old1, 1, 'missed'),
        ...blocks(old2, 3), blk({ weekStart: old2, source: { type: 'goal', id: 'p' }, start: 600, end: 690 }),
        blk({ weekStart: old2, source: { type: 'task', id: 't' }, start: 800, end: 845 }),
        blk({ weekStart: old2, source: { type: 'task', id: 'weg' }, start: 900, end: 930 }), // gelöschte Aufgabe
        ...blocks(cutoff, 1), // bleibt
      ],
    });
    const a = archiveOld(d, today);
    expect(a.blocks.map(b => b.weekStart)).toEqual([cutoff]);
    expect(a.history.map(({ counted: _c, ...w }) => w)).toEqual([
      { weekStart: old1, goals: { g: { done: 2, target: 3, minutes: 120 } }, tasks: {} },
      { weekStart: old2, goals: { g: { done: 3, target: 3, minutes: 180 }, p: { done: 1.5, target: 2, minutes: 90 } }, tasks: { t: 45, weg: 30 } },
    ]);
    expect(archiveOld(a, today)).toBe(a); // nichts mehr zu tun
    expect(archiveOld(archiveOld(d, today), today)).toEqual(a);
    expect(archiveOld(d, today)).toEqual(a); // deterministisch
  });

  it('nachträglich auftauchende Blöcke einer archivierten Woche werden zusammengeführt', () => {
    const a = archiveOld(data({ goals: [goal()], blocks: blocks(old1, 1) }), today);
    const b = archiveOld({ ...a, blocks: blocks(old1, 2) }, today);
    expect(b.history).toEqual([{ weekStart: old1, goals: { g: { done: 3, target: 3, minutes: 180 } }, tasks: {}, counted: expect.any(Array) }]);
    expect(b.history[0].counted).toHaveLength(3);
  });

  it('effektives Ziel bei Urlaub und Übertrag aus archivierter Vorwoche', () => {
    const vac: Absence = { id: 'v', title: 'Urlaub', from: old2, to: addDays(old2, 3) }; // Mo–Do weg → 3/7 · 3 ≈ 1
    const g = goal({ carryOver: true });
    const d = data({ goals: [g], absences: [vac], blocks: [...blocks(old1, 1), ...blocks(addDays(old2, 4), 1, 'done', { weekStart: old2 })] });
    const target2 = effectiveTarget(d, g, old2); // 1 + Fehlbetrag 2 der Vorwoche (gedeckelt auf 3)
    const a = archiveOld(d, today);
    expect(a.history[0].goals.g).toEqual({ done: 1, target: 3, minutes: 60 });
    expect(a.history[1].goals.g.target).toBe(target2);
    expect(target2).toBe(3);
    // Übertrag in die erste nicht archivierte Woche nutzt die Zusammenfassung
    expect(effectiveTarget(a, g, cutoff)).toBe(effectiveTarget(d, g, cutoff));
  });

  it('archivierte Aufgaben-Minuten zählen weiter für die Restzeit (Fokus-Liste); Aufgaben bekommen keine Blöcke', () => {
    const t = task({ minutes: 120 });
    const d = data({ tasks: [t], blocks: [blk({ weekStart: old1, source: { type: 'task', id: 't' }, start: 600, end: 660 })] });
    const a = archiveOld(d, today);
    expect(a.history[0].tasks.t).toBe(60);
    const now = { date: today, min: 0 };
    expect(replan(a, ['2026-12-07'], now).blocks.filter(b => b.status === 'planned')).toHaveLength(0);
  });
});

/* ---------------- Rückblick mit Verlauf und effektivem Ziel ---------------- */

describe('Rückblick', () => {
  const CUR = '2026-12-07', W1 = addDays(CUR, -7), W2 = addDays(CUR, -14);

  it('nutzt das bei Urlaub gekürzte Ziel (nicht g.target)', () => {
    const vac: Absence = { id: 'v', title: 'Urlaub', from: W1, to: addDays(W1, 3) }; // 3 von 7 Tagen → round(3·3/7) = 1
    const d = data({ goals: [goal()], absences: [vac], blocks: blocks(addDays(W1, 4), 1, 'done', { weekStart: W1 }) });
    const r = reviewGoals(d, CUR)[0];
    expect(r).toMatchObject({ done: 1, target: 1, met: true, hasData: true, streak: 1 });
    expect(weekResult(goal(), d, W1)).toEqual({ done: 1, met: true });
    // ohne Urlaub nicht erreicht
    expect(reviewGoals({ ...d, absences: [] }, CUR)[0]).toMatchObject({ target: 3, met: false });
  });

  it('Serie läuft über archivierte Wochen weiter', () => {
    const today = '2026-12-09';
    const old = archiveCutoff(today);
    const bs: Block[] = [];
    for (let ws = addDays(old, -21); ws <= W1; ws = addDays(ws, 7)) bs.push(...blocks(ws, 3));
    const d = data({ goals: [goal()], blocks: bs });
    const a = archiveOld(d, today);
    expect(a.history.length).toBe(3);
    expect(goalStreak(goal(), a, W1)).toBe(goalStreak(goal(), d, W1));
    expect(goalStreak(goal(), a, W1)).toBe(11); // 3 archivierte + 8 erhaltene Wochen
    // archivierte Woche einzeln
    expect(weekResult(goal(), a, addDays(old, -7))).toEqual({ done: 3, met: true });
    expect(weekResult(goal(), a, addDays(old, -70))).toBeNull();
  });

  it('archivierte Woche nutzt das gespeicherte Ziel', () => {
    const d = data({ goals: [goal()], history: [{ weekStart: W2, goals: { g: { done: 1, target: 1, minutes: 60 } }, tasks: {} }] });
    expect(weekResult(goal(), d, W2)).toEqual({ done: 1, met: true });
  });
});

/* ---------------- Statistik ---------------- */

describe('stats', () => {
  it('doneMinutes kombiniert Verlauf und Blöcke, optional im Zeitraum', () => {
    const d = data({
      goals: [goal()],
      history: [
        { weekStart: '2026-09-07', goals: { g: { done: 2, target: 3, minutes: 120 } }, tasks: { t: 30 } },
        { weekStart: '2026-09-14', goals: { g: { done: 1, target: 3, minutes: 90 } }, tasks: {} },
      ],
      blocks: [...blocks(WS, 2), ...blocks(WS, 1, 'planned'), blk({ weekStart: WS, source: { type: 'task', id: 't' } })],
    });
    expect(doneMinutes(d, 'g')).toBe(120 + 90 + 120);
    expect(doneMinutes(d, 't')).toBe(30 + 60);
    expect(doneMinutes(d, 'g', '2026-09-16')).toBe(90 + 120); // Woche ab 14.9. zählt ganz
    expect(doneMinutes(d, 'g', undefined, '2026-09-13')).toBe(120);
    expect(doneMinutes(d, 'g', WS, WS)).toBe(60);
    expect(doneMinutesBySource(d)).toEqual({ g: 330, t: 90 });
  });
});

/* ---------------- Apple-Termine ---------------- */

describe('externe Termine', () => {
  const g = goal({ kind: 'daily', sessionMinutes: 60 });
  const st = { ...emptyData().settings, dayStart: 9 * 60, dayEnd: 12 * 60, buffer: 15 };

  it('zeitgebundene blockieren die Planung inkl. Puffer', () => {
    const d = data({ goals: [g], settings: st, external: [ext({ start: 9 * 60, end: 10 * 60 + 30 })] });
    const mon = planWeek(d, WS, NOW).filter(b => b.date === WS);
    expect(mon).toHaveLength(1);
    expect(mon[0].start).toBeGreaterThanOrEqual(10 * 60 + 45);
    expect(activeEvents(d, WS).map(e => e.id)).toEqual([`ext:${d.external![0].id}`]);
    expect(activeEvents(d, WS, { external: false })).toEqual([]);
  });

  it('ganztägige blockieren nicht', () => {
    const d = data({ goals: [g], settings: st, external: [ext({ allDay: true, start: 0, end: 1440, title: 'Geburtstag' })] });
    expect(planWeek(d, WS, NOW).filter(b => b.date === WS)[0].start).toBe(9 * 60);
    expect(activeEvents(d, WS)).toEqual([]);
    expect(externalOn(d, WS, true).map(x => x.title)).toEqual(['Geburtstag']);
  });

  it('voller Tag durch externen Termin → kein Block', () => {
    const d = data({ goals: [g], settings: st, external: [ext({ start: 8 * 60, end: 13 * 60 })] });
    expect(planWeek(d, WS, NOW).filter(b => b.date === WS)).toEqual([]);
  });

  it('an Abwesenheitstagen sichtbar, aber nicht blockierend', () => {
    const vac: Absence = { id: 'v', title: 'Urlaub', from: WS, to: WS };
    const x = ext();
    const d = data({ settings: st, absences: [vac], external: [x] });
    expect(activeEvents(d, WS)).toEqual([]);
    expect(externalOn(d, WS)).toEqual([x]);
    expect(analyze(d, WS, NOW).filter(i => i.text.includes('Friseur'))).toEqual([]);
  });

  it('analyze meldet Überschneidungen mit festen Terminen und fixierten Blöcken', () => {
    const d = data({
      goals: [goal()],
      events: [{ id: 'e', title: 'Arzt', date: WS, start: 630, end: 700 }],
      external: [ext(), ext({ id: 'y', title: 'Kino', start: 610, end: 640 })],
      blocks: [blk({ weekStart: WS, date: WS, start: 620, end: 680, status: 'planned', locked: true })],
    });
    const texts = analyze(d, WS, NOW).map(i => i.text);
    expect(texts).toContain('Überschneidung Mo 30.11.: „Arzt“ mit Apple-Termin „Friseur“ (Privat).');
    expect(texts).toContain('Überschneidung Mo 30.11.: „Arzt“ mit Apple-Termin „Kino“ (Privat).');
    expect(texts.some(t => t.includes('Friseur') && t.includes('Kino'))).toBe(false); // Apple untereinander: kein Hinweis
    expect(texts.some(t => t.includes('„Sport“ (fixiert) kollidiert mit Apple-Termin'))).toBe(true);
  });

  it('Briefing zählt Apple-Termine mit Kalenderfarbe (ganztägige oben, ohne Uhrzeit)', () => {
    const d = data({ external: [ext({ start: 700, end: 760 }), ext({ id: 'ganz', title: 'Feiertag', allDay: true, start: 0, end: 1440 })] });
    const b = buildBriefing(d, { date: WS, min: 600 }, []);
    expect(b.eventCount).toBe(2);
    expect(b.agenda[0]).toMatchObject({ title: 'Feiertag', allDay: true });
    expect(b.agenda[1]).toMatchObject({ title: 'Friseur', color: '#1BADF8', start: 700 });
  });
});

/* ---------------- Detailfelder und Erinnerungen ---------------- */

describe('Detailfelder', () => {
  const g = goal({ location: 'Halle', notes: 'Schuhe', url: 'https://x.de', alarms: [10] });
  const b = blk({ weekStart: WS, status: 'planned' });

  it('Block-Feld vor Quelle, leer heißt ausdrücklich nichts', () => {
    const d = data({ goals: [g] });
    expect(resolveExtras(d, b)).toEqual({ location: 'Halle', notes: 'Schuhe', url: 'https://x.de', alarms: [10] });
    expect(resolveExtras(d, { ...b, location: 'Park', alarms: [30, 60] })).toMatchObject({ location: 'Park', alarms: [30, 60] });
    expect(resolveExtras(d, { ...b, location: '', notes: '', alarms: [] })).toEqual({ location: undefined, notes: undefined, url: 'https://x.de', alarms: [] });
  });

  it('alarms: Quelle → Standard-Erinnerung (settings.defaultAlarms)', () => {
    const plain = goal();
    expect(resolveExtras(data({ goals: [plain] }), b).alarms).toEqual([10]);
    const d = data({ goals: [plain], settings: { ...emptyData().settings, defaultAlarms: [15] } });
    expect(resolveExtras(d, b).alarms).toEqual([15]);
    expect(resolveExtras(data({ goals: [{ ...plain, alarms: [] }], settings: d.settings }), b).alarms).toEqual([]);
  });

  it('dueReminders nutzt alarms, sonst die Standard-Erinnerung; jede Erinnerung nur einmal', () => {
    const d = data({
      goals: [g],
      blocks: [{ ...b, start: 600, end: 660 }],
      events: [{ id: 'e', title: 'Arzt', date: WS, start: 700, end: 730 }],
    });
    const seen = new Set<string>();
    expect(dueReminders(d, { date: WS, min: 580 }, seen)).toEqual([]); // 20 min vorher: weder 10 noch Standard 10
    expect(dueReminders(d, { date: WS, min: 591 }, seen).map(r => r.title)).toEqual(['Sport']);
    expect(dueReminders(d, { date: WS, min: 592 }, seen)).toEqual([]);
    expect(dueReminders(d, { date: WS, min: 690 }, seen).map(r => r.title)).toEqual(['Arzt']); // Standard-Erinnerung 10
    // mehrere Erinnerungen: 60 und 10 min vorher, beim späten Öffnen nur eine
    const d2 = data({ goals: [{ ...g, alarms: [10, 60] }], blocks: [{ ...b, start: 600, end: 660 }] });
    const s2 = new Set<string>();
    expect(dueReminders(d2, { date: WS, min: 545 }, s2).map(r => r.alarm)).toEqual([60]);
    expect(dueReminders(d2, { date: WS, min: 560 }, s2)).toEqual([]);
    expect(dueReminders(d2, { date: WS, min: 595 }, s2).map(r => r.alarm)).toEqual([10]);
    const s3 = new Set<string>();
    expect(dueReminders(d2, { date: WS, min: 595 }, s3).map(r => r.alarm)).toEqual([10]);
    expect(dueReminders(d2, { date: WS, min: 596 }, s3)).toEqual([]);
    // 1 Tag vorher: Termin morgen
    const d3 = data({ events: [{ id: 'm', title: 'Flug', date: addDays(WS, 1), start: 480, end: 600, alarms: [1440] }] });
    expect(dueReminders(d3, { date: WS, min: 480 }, new Set())).toMatchObject([{ title: 'Flug', date: addDays(WS, 1), alarm: 1440 }]);
    // Apple-Termin mit eigener Erinnerung
    const d4 = data({ external: [ext({ alarms: [30] })] });
    expect(dueReminders(d4, { date: WS, min: 575 }, new Set()).map(r => r.title)).toEqual(['Friseur']);
  });
});

/* ---------------- Stabile Block-IDs ---------------- */

describe('stabile Block-IDs', () => {
  const st = { ...emptyData().settings, dayStart: 9 * 60, dayEnd: 20 * 60, buffer: 0 };

  it('verschobene Blöcke behalten die id der verworfenen Blöcke derselben Quelle', () => {
    const d = data({ goals: [goal({ kind: 'daily', sessionMinutes: 60 })], settings: st });
    const first = planWeek(d, WS, NOW);
    expect(first).toHaveLength(7);
    // Termin am Montag und Mittwoch um 9 Uhr zwingt zum Verschieben
    const d2 = { ...d, blocks: first, events: [{ id: 'e', title: 'Termin', start: 9 * 60, end: 11 * 60, weekdays: [0, 2] }] };
    const second = planWeek(d2, WS, NOW);
    expect(second.map(b => b.id)).toEqual(first.map(b => b.id));
    expect(second[0].start).toBe(11 * 60);
    // nochmal planen: unverändert
    expect(planWeek({ ...d2, blocks: second }, WS, NOW)).toEqual(second);
  });

  it('exakte Treffer zuerst, dann der Reihe nach; neue ids nur bei mehr Blöcken', () => {
    const d = data({ goals: [goal({ target: 2 })], settings: st });
    const first = planWeek(d, WS, NOW);
    expect(first).toHaveLength(2);
    const more = planWeek({ ...d, goals: [goal({ target: 3 })], blocks: first }, WS, NOW);
    expect(more).toHaveLength(3);
    for (const b of first) expect(more.some(m => m.id === b.id)).toBe(true);
    const fewer = planWeek({ ...d, goals: [goal({ target: 1 })], blocks: more }, WS, NOW);
    expect(fewer).toHaveLength(1);
    expect(more.map(b => b.id)).toContain(fewer[0].id);
  });

  it('keine Übernahme zwischen verschiedenen Quellen; Block-Felder wandern mit', () => {
    const d = data({ goals: [goal({ target: 1 }), goal({ id: 'h', title: 'Lesen', target: 1 })], settings: st });
    const first = planWeek(d, WS, NOW);
    const gb = first.find(b => b.source.id === 'g')!;
    const tb = first.find(b => b.source.id === 'h')!;
    const withExtras = first.map(b => (b.id === gb.id ? { ...b, location: '', alarms: [5] } : b));
    const d2 = { ...d, blocks: withExtras, events: [{ id: 'e', title: 'Termin', date: gb.date, start: gb.start, end: gb.end + 60 }] };
    const second = planWeek(d2, WS, NOW);
    const g2 = second.find(b => b.source.id === 'g')!;
    expect(g2.id).toBe(gb.id);
    expect(g2).toMatchObject({ location: '', alarms: [5] });
    expect(second.find(b => b.source.id === 'h')!.id).toBe(tb.id);
  });

  it('fixierte und erledigte Blöcke werden nicht wiederverwendet', () => {
    const d = data({ goals: [goal({ target: 2 })], settings: st });
    const first = planWeek(d, WS, NOW);
    const done = first.map((b, i) => (i === 0 ? { ...b, status: 'done' as const } : b));
    const second = planWeek({ ...d, blocks: done }, WS, NOW);
    expect(new Set(second.map(b => b.id)).size).toBe(second.length);
    expect(second.map(b => b.id).sort()).toEqual(first.map(b => b.id).sort());
  });
});

/* ---------------- Zusammenfassung ---------------- */

describe('summarizeWeek', () => {
  it('nur Ziele mit Blöcken; gelöschte Ziele fehlen', () => {
    const d = data({ goals: [goal(), goal({ id: 'leer' })], blocks: [...blocks(WS, 1), blk({ weekStart: WS, source: { type: 'goal', id: 'weg' } })] });
    const { counted, ...sum } = summarizeWeek(d, WS);
    expect(sum).toEqual({ weekStart: WS, goals: { g: { done: 1, target: 3, minutes: 60 } }, tasks: {} });
    expect(counted).toHaveLength(2); // erledigte Blöcke inkl. des gelöschten Ziels
  });
});
