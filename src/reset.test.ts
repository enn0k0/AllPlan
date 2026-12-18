import { describe, expect, it } from 'vitest';
import { analyze, replan } from './scheduler';
import { emptyData, migrate, normalizePauses } from './store';
import { Block, Data, Goal } from './types';
import { addDays, Now } from './time';
import { affected, applyAction, countOf, pauseDay, pauseWeek, preview, releasePause, resetWeek, resettable } from './reset';
import { UndoHistory } from './undo';
import { mergeData } from './merge';

// Feste Uhr: Woche ab Montag, 30.11.2026 (Mi 2.12., 12:00 = „jetzt“)
const WS = '2026-11-30';
const NEXT = addDays(WS, 7);
const MO = WS, MI = addDays(WS, 2), DO = addDays(WS, 3);
const ALL = [0, 1, 2, 3, 4, 5, 6];
const h = (hh: number, mm = 0) => hh * 60 + mm;
const NOW: Now = { date: MI, min: h(12) };

const sport: Goal = { id: 'sport', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'evening', days: ALL, color: '#e0663a' };
const lesen: Goal = { id: 'lesen', title: 'Lesen', kind: 'daily', target: 7, sessionMinutes: 30, window: 'morning', days: ALL, color: '#2a9d6f' };
const fokus: Goal = { id: 'focus-time', title: 'Fokuszeit', kind: 'hours', target: 5, sessionMinutes: 60, maxBlock: 120, window: 'any', days: [0, 1, 2, 3, 4], color: '#555', focusTime: true };
const base = (p: Partial<Data> = {}): Data => ({ ...emptyData(), goals: [sport, lesen, fokus], ...p });
/** Plant wie die App (laufende, ggf. angezeigte Woche). */
const plan = (d: Data, n: Now = NOW, weeks = [WS, NEXT]) => replan(d, weeks, n);
const live = (d: Data, ws = WS) => d.blocks.filter(b => b.weekStart === ws && b.status === 'planned');
const pos = (bs: Block[]) => bs.map(b => `${b.source.id} ${b.date} ${b.start}-${b.end}`).sort();
const future = (d: Data, ws = WS, n = NOW) => live(d, ws).filter(b => resettable(b, n));
const minutes = (bs: Block[]) => bs.reduce((s, b) => s + b.end - b.start, 0);
/** Minuten fürs Wochenziel (ohne zusätzliche Fokuszeit `extra`) */
const goalMin = (bs: Block[]) => bs.reduce((s, b) => s + b.end - b.start - (b.extra ?? 0), 0);

/** Ein Plan, der seit Montag läuft: Mo/Di erledigt bzw. verpasst, ein Block selbst verschoben, einer verlängert. */
function scenario(): Data {
  let d = plan(base(), { date: MO, min: h(6) });
  // Montag: alles erledigt
  d = { ...d, blocks: d.blocks.map(b => (b.date === MO ? { ...b, status: 'done' as const } : b)) };
  d = plan(d, NOW);
  // Fokusblock am Donnerstag selbst verschoben (fixiert), ein weiterer verlängert (extra), ein Sport-Block geteilt
  const fs = future(d).filter(b => b.source.id === 'focus-time');
  const moved = fs[0], ext = fs[1];
  d = {
    ...d, blocks: d.blocks.map(b => b.id === moved.id ? { ...b, date: DO, start: h(6), end: h(7), locked: true }
      : b.id === ext.id ? { ...b, end: b.end + 30, extra: 30, locked: true } : b),
  };
  return plan(d, NOW);
}

describe('Woche neu planen', () => {
  it('laufende Woche: entfernt alle offenen Blöcke ab jetzt (auch fixierte/verlängerte), Erledigtes und Vergangenes bleibt', () => {
    const d = scenario();
    const past = d.blocks.filter(b => b.weekStart === WS && !resettable(b, NOW));
    const gone = affected(d, { kind: 'week', ws: WS }, NOW);
    const c = countOf(gone);
    expect(c.n).toBeGreaterThan(3);
    expect(c.locked).toBe(1);
    expect(c.extended).toBe(1);
    const reset = resetWeek(d, WS, NOW);
    // nur Vergangenes/Erledigtes ist übrig
    expect(reset.blocks.filter(b => b.weekStart === WS)).toEqual(past);
    expect(past.some(b => b.status === 'done')).toBe(true);
    // neu geplant: keine fixierten, keine Verlängerung, alles ab jetzt
    const after = plan(reset);
    const fresh = future(after);
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every(b => !b.locked && !b.extra)).toBe(true);
    expect(fresh.some(b => gone.some(o => o.id === b.id))).toBe(false); // neue ids (keine Erinnerung an die alten)
    // Erledigte Blöcke sind unverändert (Fortschritt stimmt)
    for (const b of past) expect(after.blocks).toContainEqual(b);
    // Fokuszeit: die Verlängerung zählt nicht mehr, das Wochenziel bleibt gedeckt
    const fDone = minutes(after.blocks.filter(b => b.weekStart === WS && b.source.id === 'focus-time' && (b.status === 'done' || b.status === 'planned')));
    expect(fDone).toBe(5 * 60);
  });

  it('ergibt denselben Plan wie ein erstes Planen ab jetzt (ohne die alten Blöcke)', () => {
    const d = scenario();
    const reset = plan(resetWeek(d, WS, NOW));
    const first = plan({ ...d, blocks: d.blocks.filter(b => !resettable(b, NOW) || b.weekStart !== WS) });
    expect(pos(future(reset))).toEqual(pos(future(first)));
  });

  it('künftige Woche: die ganze Woche wird neu verteilt', () => {
    let d = plan(base(), NOW, [WS, NEXT]);
    const nb = live(d, NEXT);
    expect(nb.length).toBeGreaterThan(0);
    d = { ...d, blocks: d.blocks.map(b => (b.id === nb[0].id ? { ...b, start: h(5), end: h(5) + (b.end - b.start), locked: true } : b)) };
    const gone = affected(d, { kind: 'week', ws: NEXT }, NOW);
    expect(gone.length).toBe(nb.length);
    const after = plan(resetWeek(d, NEXT, NOW));
    expect(live(after, NEXT).every(b => !b.locked)).toBe(true);
    expect(live(after, NEXT).length).toBe(nb.length);
    // die laufende Woche bleibt unberührt
    expect(pos(live(after, WS))).toEqual(pos(live(d, WS)));
  });

  it('vergangene Woche: nichts passiert', () => {
    const d = scenario();
    expect(resetWeek(d, addDays(WS, -7), NOW)).toBe(d);
  });

  it('stabil: das normale Neuplanen (alle 30 s) behält die neue Verteilung', () => {
    const d = scenario();
    const after = plan(resetWeek(d, WS, NOW));
    let x = after;
    for (const min of [h(12, 1), h(12, 5), h(12, 10)]) x = plan(x, { date: MI, min });
    expect(pos(future(x, WS, { date: MI, min: h(12, 10) }))).toEqual(pos(future(after, WS, { date: MI, min: h(12, 10) })));
    expect(future(x).map(b => b.id).sort()).toEqual(future(after).map(b => b.id).sort());
  });
});

describe('Ein Ziel neu planen', () => {
  it('nur die Blöcke dieses Ziels (auch fixierte/verlängerte Fokusblöcke), andere Ziele bleiben', () => {
    const d = scenario();
    const gone = affected(d, { kind: 'goal', ws: WS, goalId: 'focus-time' }, NOW);
    expect(gone.every(b => b.source.id === 'focus-time')).toBe(true);
    expect(countOf(gone)).toMatchObject({ locked: 1, extended: 1 });
    const after = plan(resetWeek(d, WS, NOW, 'focus-time'));
    // andere Ziele unverändert (gleiche ids und Zeiten)
    const others = (x: Data) => future(x).filter(b => b.source.id !== 'focus-time').map(b => `${b.id} ${b.date} ${b.start}`).sort();
    expect(others(after)).toEqual(others(d));
    const fresh = future(after).filter(b => b.source.id === 'focus-time');
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every(b => !b.locked && !b.extra && !gone.some(o => o.id === b.id))).toBe(true);
  });

  it('Vorschau nennt Anzahl, selbst verschobene und verlängerte Blöcke', () => {
    const d = scenario();
    const p = preview(d, { type: 'goal', goalId: 'focus-time' }, WS, NOW, x => plan(x));
    expect(p.text).toMatch(/^„Fokuszeit“: \d+ Blöcke werden entfernt und neu verteilt \(davon 1 selbst verschoben\/fixiert, 1 verlängert\)\.$/);
    expect(p.note).toContain('ab jetzt');
    expect(p.note).toMatch(/Danach sind \d+ Blöcke geplant/);
    const w = preview(d, { type: 'week' }, NEXT, NOW);
    expect(w.note).toContain('für die ganze Woche');
  });
});

describe('Nur leeren: Tag', () => {
  it('Tag leeren: offene Blöcke weg, Tag pausiert; die Zeit wandert auf andere Tage, nichts wird dort geplant', () => {
    const d = scenario();
    const before = goalMin(future(d).filter(b => b.source.id === 'focus-time'));
    const x = plan(pauseDay(d, DO, NOW));
    expect(x.pauses).toEqual([{ id: `day:${DO}`, kind: 'day', date: DO }]);
    expect(live(x).filter(b => b.date === DO)).toHaveLength(0);
    // Fokuszeit und Sport werden anderswo eingeplant (Wochenziel bleibt)
    expect(goalMin(future(x).filter(b => b.source.id === 'focus-time'))).toBe(before);
    expect(x.blocks.filter(b => b.weekStart === WS && b.source.id === 'sport' && b.status !== 'missed').length).toBe(3);
    // stabil, auch beim nächsten Neuplanen nichts am pausierten Tag
    const y = plan(x, { date: MI, min: h(12, 1) });
    expect(live(y).filter(b => b.date === DO)).toHaveLength(0);
  });

  it('heute leeren: nur ab jetzt; tägliche Routine meldet weder „fehlt“ noch „verpasst“ für den Tag', () => {
    const d = scenario();
    const x = plan(pauseDay(d, MI, NOW));
    expect(live(x).filter(b => b.date === MI && b.start > NOW.min)).toHaveLength(0);
    // was heute schon vorbei ist, bleibt (verpasst bzw. erledigt)
    for (const b of d.blocks.filter(b => b.date === MI && !resettable(b, NOW))) expect(x.blocks.some(o => o.id === b.id)).toBe(true);
    // später am Tag: keine „Verpasst“-Zeile für heute, keine Warnung „Lesen passt nicht mehr“
    const later: Now = { date: MI, min: h(21) };
    const y = plan(x, later);
    const texts = analyze(y, WS, later).map(i => i.text);
    expect(texts.some(t => t.startsWith('Verpasst') && t.includes('Mi 2.12.'))).toBe(false);
    expect(texts.filter(t => t.includes('„Lesen“') && !t.includes('Di 1.12.'))).toEqual([]);
  });

  it('Pause aufheben: der Tag wird wieder normal geplant', () => {
    const d = scenario();
    const x = plan(pauseDay(d, DO, NOW));
    const y = plan(releasePause(x, `day:${DO}`));
    expect(y.pauses).toEqual([]);
    expect(live(y).some(b => b.date === DO)).toBe(true);
  });
});

describe('Nur leeren: Woche', () => {
  it('Woche pausieren: nichts geplant, keine Warnungen zu offenen Zielen', () => {
    let d = plan(base(), NOW);
    d = pauseWeek(d, NEXT, NOW);
    const x = plan(d);
    expect(live(x, NEXT)).toHaveLength(0);
    expect(analyze(x, NEXT, NOW).filter(i => i.level !== 'info' || /passen|Zeitfenster/.test(i.text))).toEqual([]);
    // laufende Woche pausieren: auch ab jetzt nichts mehr, Erledigtes bleibt
    const s = scenario();
    const y = plan(pauseWeek(s, WS, NOW));
    expect(future(y)).toHaveLength(0);
    expect(y.blocks.filter(b => b.weekStart === WS && b.status === 'done').length).toBe(s.blocks.filter(b => b.weekStart === WS && b.status === 'done').length);
    expect(analyze(y, WS, NOW).some(i => /passen diese Woche nicht mehr/.test(i.text))).toBe(false);
  });

  it('Woche pausieren ersetzt Tagespausen darin; Aufheben plant wieder', () => {
    let d = plan(base(), NOW);
    d = pauseDay(d, addDays(NEXT, 2), NOW);
    d = pauseWeek(d, NEXT, NOW);
    expect(d.pauses).toEqual([{ id: `week:${NEXT}`, kind: 'week', date: NEXT }]);
    const y = plan(releasePause(plan(d), `week:${NEXT}`));
    expect(live(y, NEXT).length).toBeGreaterThan(0);
  });

  it('alte Pausen werden beim nächsten Pausieren aufgeräumt', () => {
    const d = { ...base(), pauses: [{ id: 'day:2026-01-05', kind: 'day' as const, date: '2026-01-05' }] };
    expect(pauseDay(d, DO, NOW).pauses).toEqual([{ id: `day:${DO}`, kind: 'day', date: DO }]);
  });
});

describe('Rückgängig', () => {
  it('stellt nach „Woche neu planen“ und „Woche pausieren“ den alten Plan wieder her (Blöcke, Pause weg)', () => {
    const d = scenario();
    for (const a of [{ type: 'week' } as const, { type: 'pauseWeek' } as const, { type: 'pauseDay', date: DO } as const]) {
      const hist = new UndoHistory(() => {});
      const next = plan(applyAction(d, a, WS, NOW));
      hist.addData(d);
      expect(next).not.toEqual(d);
      const back = plan(hist.pop()!.data!);
      expect(pos(future(back))).toEqual(pos(future(d)));
      expect(future(back).map(b => b.id).sort()).toEqual(future(d).map(b => b.id).sort());
      expect(back.pauses ?? []).toEqual([]);
      expect(back.blocks.some(b => b.extra === 30)).toBe(true);
    }
  });
});

describe('Daten', () => {
  it('normalize: nur gültige Pausen, feste ids, doppelte fallen weg; fehlt = bleibt weg', () => {
    expect(normalizePauses([{ kind: 'day', date: MI }, { id: 'x', kind: 'day', date: MI }, { kind: 'week', date: WS }, { kind: 'jahr', date: MI },
      { kind: 'day', date: '2.12.' }, null, 'x'])).toEqual([{ id: `day:${MI}`, kind: 'day', date: MI }, { id: `week:${WS}`, kind: 'week', date: WS }]);
    expect('pauses' in migrate({ version: 4 })).toBe(false);
    expect(migrate({ version: 4, pauses: [{ kind: 'day', date: MI }] }).pauses).toEqual([{ id: `day:${MI}`, kind: 'day', date: MI }]);
  });

  it('Zusammenführung je id: Pausen von zwei Geräten bleiben beide, Aufheben auf einem Gerät gilt', () => {
    const b = { ...base(), pauses: [{ id: `day:${DO}`, kind: 'day' as const, date: DO }] };
    const l = { ...b, pauses: [...b.pauses, { id: `day:${MI}`, kind: 'day' as const, date: MI }] };
    const r = { ...b, pauses: [...b.pauses, { id: `week:${NEXT}`, kind: 'week' as const, date: NEXT }] };
    expect((mergeData(b, l, r) as Data).pauses!.map(p => p.id).sort()).toEqual([`day:${DO}`, `day:${MI}`, `week:${NEXT}`].sort());
    const released = { ...b, pauses: [] };
    expect((mergeData(b, released, b) as Data).pauses).toEqual([]);
  });
});
