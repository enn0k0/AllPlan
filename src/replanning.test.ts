import { describe, expect, it } from 'vitest';
import { analyze, planWeek, replan } from './scheduler';
import { relocations } from './relocate';
import { rescheduleBlock } from './blockMove';
import { emptyData } from './store';
import { Block, Data, ExternalEvent, FixedEvent, Goal, Place, Task } from './types';
import { addDays, Now } from './time';

// Feste Uhr: Woche ab Montag, 30.11.2026
const WS = '2026-11-30';
const MO = WS, DI = addDays(WS, 1), MI = addDays(WS, 2), DO = addDays(WS, 3), FR = addDays(WS, 4), SA = addDays(WS, 5);
const ALL = [0, 1, 2, 3, 4, 5, 6];
const h = (hh: number, mm = 0) => hh * 60 + mm;
const at = (date: string, min = h(7)): Now => ({ date, min });

const UNI: Place = { id: 'uni', name: 'Uni', color: '#9b5de5' };
const uniWin = (weekdays: number[], start = h(14), end = h(18)): FixedEvent =>
  ({ id: 'w-uni', kind: 'window', placeId: 'uni', title: 'Uni', start, end, weekdays });
const goal = (p: Partial<Goal>): Goal => ({
  id: 'g', title: 'Thesis', kind: 'hours', target: 4, sessionMinutes: 30, window: 'any', days: ALL, color: '#000', ...p,
});
const data = (p: Partial<Data> = {}): Data => ({ ...emptyData(), ...p });
const len = (b: Block) => b.end - b.start;
const total = (bs: Block[]) => bs.reduce((s, b) => s + len(b), 0);
const of = (bs: Block[], id: string) => bs.filter(b => b.source.id === id && (b.status === 'planned' || b.status === 'done'));
const planned = (bs: Block[], id: string) => bs.filter(b => b.source.id === id && b.status === 'planned');
const pos = (bs: Block[]) => bs.map(b => `${b.date} ${b.start}-${b.end}`).sort();
const inUni = (b: Block) => b.placeId === 'uni';
/** Plant die Woche zum Zeitpunkt n neu (wie die App nach jeder Änderung). */
const run = (d: Data, n: Now) => replan(d, [WS], n);

/** Keine zwei zählenden Blöcke übereinander, keiner über einem Termin (mit Puffer). */
function noOverlap(d: Data) {
  const live = d.blocks.filter(b => b.status === 'planned' || b.status === 'done');
  for (const a of live) for (const b of live)
    if (a !== b && a.date === b.date) expect(a.end <= b.start || b.end <= a.start, `${a.date} ${a.start} / ${b.start}`).toBe(true);
}

describe('Bevorzugter Ort: gleichmäßig über alle Zeitfenster', () => {
  it('verteilt das Ziel auf alle Fenster der Woche (gleich lang, nur im Fenster)', () => {
    const d = data({ places: [UNI], events: [uniWin([0, 2, 4])], goals: [goal({ preferredPlaces: ['uni'] })] });
    const bs = of(planWeek(d, WS, at(MO)), 'g');
    expect(total(bs)).toBe(240);
    expect(bs.map(b => b.date).sort()).toEqual([MO, MI, FR]);
    expect(bs.every(inUni)).toBe(true);
    const ls = bs.map(len);
    expect(Math.max(...ls) - Math.min(...ls)).toBeLessThanOrEqual(15);
  });

  it('viele Fenster: nicht zwei lange, sondern mehrere gleich lange Blöcke', () => {
    const d = data({ places: [UNI], events: [uniWin([0, 1, 2, 3, 4])], goals: [goal({ preferredPlaces: ['uni'] })] });
    const bs = of(planWeek(d, WS, at(MO)), 'g');
    expect(total(bs)).toBe(240);
    expect(bs).toHaveLength(4);
    bs.forEach(b => { expect(len(b)).toBe(60); expect(inUni(b)).toBe(true); });
  });

  it('verpasster Uni-Tag: Rest auf die übrigen Fenster verteilt, nicht alles ins nächste', () => {
    let d = data({ places: [UNI], events: [uniWin([0, 2, 4])], goals: [goal({ preferredPlaces: ['uni'] })] });
    d = run(d, at(MO));
    d = run(d, at(DI, h(8))); // Montag verpasst
    const bs = planned(d.blocks, 'g');
    expect(total(bs)).toBe(240);
    expect(bs.map(b => b.date).sort()).toEqual([MI, FR]);
    expect(bs.every(inUni)).toBe(true);
    bs.forEach(b => expect(len(b)).toBe(120));
  });

  it('nur noch ein Fenster übrig: kein überlanger Block, Rest auf andere Tage', () => {
    // wie im Probelauf: Uni Mo/Mi/Fr, Freitag Urlaub, Montag verpasst, Mittwoch 10:30
    let d = data({
      places: [UNI], events: [uniWin([0, 2, 4])], goals: [goal({ preferredPlaces: ['uni'] })],
      absences: [{ id: 'a', title: 'Urlaub', from: FR, to: FR }],
    });
    d = run(d, at(MO));
    expect(of(d.blocks, 'g').every(inUni)).toBe(true);
    d = run(d, at(MI, h(10, 30)));
    const bs = planned(d.blocks, 'g');
    expect(total(bs)).toBe(210); // 4 h × 6/7
    const uni = bs.filter(inUni);
    expect(uni.map(b => b.date)).toEqual([MI]);
    expect(total(uni)).toBeGreaterThanOrEqual(105);
    expect(total(uni)).toBeLessThanOrEqual(120);
    bs.forEach(b => expect(len(b)).toBeLessThanOrEqual(120));
    expect(bs.filter(b => !inUni(b)).every(b => b.date > MI && b.date !== FR)).toBe(true);
  });

  it('Fenster zu klein: so viel wie hineinpasst, der Rest anderswo', () => {
    const d = data({ places: [UNI], events: [uniWin([2], h(14), h(15))], goals: [goal({ target: 3, preferredPlaces: ['uni'] })] });
    const bs = of(planWeek(d, WS, at(MO)), 'g');
    expect(total(bs)).toBe(180);
    expect(total(bs.filter(inUni))).toBe(60);
  });

  it('Maximalblock gilt auch in den Fenstern', () => {
    let d = data({ places: [UNI], events: [uniWin([0, 2, 4])], goals: [goal({ target: 5, maxBlock: 90, preferredPlaces: ['uni'] })] });
    d = run(run(d, at(MO)), at(DI, h(8)));
    planned(d.blocks, 'g').forEach(b => expect(len(b)).toBeLessThanOrEqual(90));
    expect(total(planned(d.blocks, 'g'))).toBe(300);
  });
});

describe('Blöcke bearbeiten: Rest des Ziels wird neu verteilt', () => {
  // Thesis 6 h (ab Mo), Sport 3× abends: Sport ist „unbeteiligt“ und soll liegen bleiben.
  const base = () => data({
    goals: [
      goal({ target: 6 }),
      { id: 'sport', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'evening', days: ALL, color: '#111' },
    ],
  });
  const N = at(MO);

  it('Kürzen: übrige Blöcke werden länger, Summe bleibt, andere Ziele bleiben liegen', () => {
    const d0 = run(base(), N);
    const later = planned(d0.blocks, 'g').filter(b => b.date > MO);
    const x = later[1];
    const d1 = run(rescheduleBlock(d0, x.id, { date: x.date, start: x.start, end: x.start + 30 }, N), N);
    const g = of(d1.blocks, 'g');
    expect(total(g)).toBe(360);
    expect(d1.blocks.find(b => b.id === x.id)).toMatchObject({ start: x.start, end: x.start + 30, locked: true });
    expect(pos(planned(d1.blocks, 'sport'))).toEqual(pos(planned(d0.blocks, 'sport')));
    // gleichmäßig: die ungefixten Blöcke unterscheiden sich höchstens um 15 min
    const ls = planned(d1.blocks, 'g').filter(b => !b.locked).map(len);
    expect(Math.max(...ls) - Math.min(...ls)).toBeLessThanOrEqual(15);
    noOverlap(d1);
  });

  it('Verlängern: übrige Blöcke werden kürzer bzw. entfallen', () => {
    const d0 = run(base(), N);
    const x = planned(d0.blocks, 'g').find(b => b.date === MI)!;
    const d1 = run(rescheduleBlock(d0, x.id, { date: x.date, start: x.start, end: x.start + 180 }, N), N);
    expect(total(of(d1.blocks, 'g'))).toBe(360);
    expect(planned(d1.blocks, 'g').filter(b => !b.locked).length).toBeLessThan(planned(d0.blocks, 'g').length);
    expect(pos(planned(d1.blocks, 'sport'))).toEqual(pos(planned(d0.blocks, 'sport')));
    noOverlap(d1);
  });

  it('Block von Hand hinzufügen (fixiert): die anderen schrumpfen, Summe bleibt', () => {
    const d0 = run(base(), N);
    const add: Block = { id: 'manual', weekStart: WS, date: SA, start: h(8), end: h(10), source: { type: 'goal', id: 'g' }, status: 'planned', locked: true };
    const d1 = run({ ...d0, blocks: [...d0.blocks, add] }, N);
    expect(total(of(d1.blocks, 'g'))).toBe(360);
    expect(d1.blocks.find(b => b.id === 'manual')).toMatchObject({ start: h(8), end: h(10) });
    expect(planned(d1.blocks, 'g').filter(b => b.date === SA)).toHaveLength(1); // kein zweiter Block am Samstag
    noOverlap(d1);
  });

  it('Block löschen bzw. „Verschieben“: Zeit wird auf andere Tage verteilt', () => {
    const d0 = run(base(), N);
    const x = planned(d0.blocks, 'g').find(b => b.date === DO)!;
    const d1 = run({ ...d0, blocks: d0.blocks.map(b => (b.id === x.id ? { ...b, status: 'skipped' as const } : b)) }, N);
    expect(total(planned(d1.blocks, 'g'))).toBe(360);
    expect(pos(planned(d1.blocks, 'sport'))).toEqual(pos(planned(d0.blocks, 'sport')));
  });

  it('Verschieben auf einen Tag mit einem anderen Block des Ziels: der andere weicht auf einen freien Tag aus', () => {
    const d0 = run(base(), N);
    const [a, b] = planned(d0.blocks, 'g').filter(x => x.date > MO);
    const d1 = run(rescheduleBlock(d0, a.id, { date: b.date, start: h(7), end: h(7) + len(a) }, N), N);
    const g = planned(d1.blocks, 'g');
    expect(total(g)).toBe(360);
    expect(g.filter(x => x.date === b.date)).toHaveLength(1);
    noOverlap(d1);
  });

  it('heute bleibt stabil: heutiger Block unverändert, neu verteilt wird ab morgen', () => {
    const N2 = at(MI, h(8));
    const d0 = run(base(), N2);
    const today = planned(d0.blocks, 'g').filter(b => b.date === MI);
    expect(today).toHaveLength(1);
    const x = planned(d0.blocks, 'g').find(b => b.date === FR)!;
    const d1 = run(rescheduleBlock(d0, x.id, { date: x.date, start: x.start, end: x.start + 30 }, N2), N2);
    expect(planned(d1.blocks, 'g').filter(b => b.date === MI)).toEqual(today);
    expect(total(of(d1.blocks, 'g'))).toBe(360);
  });

  it('heute erledigt: kein weiterer Block heute, Rest an den folgenden Tagen', () => {
    const N2 = at(MI, h(12));
    const done: Block = { id: 'd', weekStart: WS, date: MI, start: h(8), end: h(9), source: { type: 'goal', id: 'g' }, status: 'done' };
    const d1 = run(data({ goals: [goal({ target: 6 })], blocks: [done] }), N2);
    const g = planned(d1.blocks, 'g');
    expect(total(g)).toBe(300);
    expect(g.every(b => b.date > MI)).toBe(true);
  });

  it('heute noch kein Block: heute bekommt einen, wenn noch Zeit ist', () => {
    // Do 8:00, Mo–Mi ist vorbei; heute ohne Block → heute darf einer dazu
    const d0 = run(data({ goals: [goal({ target: 4 })] }), at(DO, h(8)));
    expect(planned(d0.blocks, 'g').some(b => b.date === DO)).toBe(true);
    // Heutiger Block gelöscht („Verschieben“) → Rest wird ab morgen verteilt, heute kommt keiner nach
    const t = planned(d0.blocks, 'g').find(b => b.date === DO)!;
    const d1 = run({ ...d0, blocks: d0.blocks.map(b => (b.id === t.id ? { ...b, status: 'skipped' as const } : b)) }, at(DO, h(8)));
    expect(total(planned(d1.blocks, 'g'))).toBe(240);
  });

  it('ohne Änderung bleibt der Plan stehen – auch Stunden später am selben Tag', () => {
    const b0 = base();
    b0.goals[1].days = [1, 2, 3, 4, 5, 6]; // Sport nicht montags
    const d0 = run(b0, at(MO, h(6)));
    const d1 = run(d0, at(MO, h(6, 30)));
    expect(d1.blocks).toEqual(d0.blocks);
    // Dienstag früh: Montag ist vorbei (Thesis verpasst) – die Thesis wird neu verteilt, Sport bleibt, wo er war
    const d2 = run(d0, at(DI, h(6)));
    expect(pos(planned(d2.blocks, 'sport'))).toEqual(pos(planned(d0.blocks, 'sport')));
    expect(total(planned(d2.blocks, 'g'))).toBe(360);
    expect(planned(d2.blocks, 'g').every(b => b.date >= DI)).toBe(true);
  });

  it('dringende Aufgabe hat Vorrang vor stabilen Blöcken (sonst Neuplanung von Grund auf)', () => {
    // Nur Montag erlaubt und fast voll mit dem Ziel; neue Aufgabe mit Deadline heute muss trotzdem hinein
    const st = { ...emptyData().settings, dayStart: h(8), dayEnd: h(12), buffer: 0 };
    const d0 = run(data({ settings: st, goals: [goal({ target: 3, days: [0], sessionMinutes: 60 })] }), at(MO));
    expect(total(planned(d0.blocks, 'g'))).toBe(180);
    const task: Task = { id: 't', title: 'Abgabe', minutes: 60, deadline: MO, priority: 1, done: false };
    const d1 = run({ ...d0, tasks: [task] }, at(MO));
    expect(total(planned(d1.blocks, 't'))).toBe(60);
    noOverlap(d1);
  });
});

describe('Überschneidungen: ungefixte Blöcke weichen automatisch aus', () => {
  const base = () => data({
    goals: [
      { id: 'sport', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'evening', days: ALL, color: '#111' },
      { id: 'lesen', title: 'Lesen', kind: 'sessions', target: 3, sessionMinutes: 30, window: 'evening', days: ALL, color: '#222' },
    ],
  });
  const N = at(MO);

  it('auf einen anderen Block gezogen: der gezogene gewinnt, der andere wird verlegt (mit Hinweis)', () => {
    const d0 = run(base(), N);
    const sp = planned(d0.blocks, 'sport').find(b => b.date > MO)!;
    const le = planned(d0.blocks, 'lesen').find(b => b.date !== sp.date)!;
    const d1 = run(rescheduleBlock(d0, le.id, { date: sp.date, start: sp.start, end: sp.start + 30 }, N), N);
    expect(d1.blocks.find(b => b.id === le.id)).toMatchObject({ date: sp.date, start: sp.start, locked: true });
    expect(planned(d1.blocks, 'sport')).toHaveLength(3);
    noOverlap(d1);
    // die übrigen Sport-Blöcke bleiben liegen
    const others = (d: Data) => pos(planned(d.blocks, 'sport').filter(b => b.date !== sp.date));
    expect(others(d1).filter(p => others(d0).includes(p)).length).toBeGreaterThanOrEqual(2);
    const hints = relocations(d0, d1, N);
    expect(hints).toHaveLength(1);
    expect(hints[0]).toMatchObject({ level: 'info' });
    expect(hints[0].text).toMatch(/^Block „Sport“ verschoben \(.+ → .+\), weil dort jetzt „Lesen“ liegt\.$/);
  });

  it('neuer Apple-Termin über einem Block: Block weicht aus, Hinweis nennt den Apple-Termin', () => {
    const d0 = run(base(), N);
    const sp = planned(d0.blocks, 'sport').find(b => b.date > MO)!;
    const kino: ExternalEvent = { id: 'k|1|' + sp.date, uid: 'k', calendar: 'Privat', calendarId: 'p', title: 'Kino', date: sp.date, start: sp.start - 15, end: sp.end + 30, allDay: false };
    const d1 = run({ ...d0, external: [kino] }, N);
    expect(planned(d1.blocks, 'sport')).toHaveLength(3);
    expect(planned(d1.blocks, 'sport').some(b => b.date === sp.date && b.start < kino.end && kino.start < b.end)).toBe(false);
    const hints = relocations(d0, d1, N);
    expect(hints.map(i => i.text)).toContainEqual(expect.stringMatching(/^Block „Sport“ verschoben .*Apple-Termin „Kino“ liegt\.$/));
  });

  it('neuer fester Termin: Block weicht aus, Hinweis nennt den Termin', () => {
    const d0 = run(base(), N);
    const le = planned(d0.blocks, 'lesen').find(b => b.date > MO)!;
    const d1 = run({ ...d0, events: [{ id: 'e', title: 'Elternabend', date: le.date, start: le.start, end: le.start + 90 }] }, N);
    noOverlap(d1);
    expect(relocations(d0, d1, N).map(i => i.text)).toContainEqual(expect.stringContaining('der Termin „Elternabend“'));
  });

  it('passt nirgends mehr: Warnung statt Hinweis', () => {
    const N0 = at(MO, h(6));
    const d0 = run(data({ goals: [{ id: 'sport', title: 'Sport', kind: 'sessions', target: 1, sessionMinutes: 60, window: 'any', days: [0], color: '#111' }] }), N0);
    const sp = planned(d0.blocks, 'sport')[0];
    const d1 = run({ ...d0, events: [{ id: 'e', title: 'Seminar', date: MO, start: h(7), end: h(22) }] }, N0);
    expect(planned(d1.blocks, 'sport')).toHaveLength(0);
    const hints = relocations(d0, d1, N0);
    expect(hints).toEqual([{ level: 'warn', text: expect.stringContaining(`musste dem Termin „Seminar“ weichen`) }]);
    expect(sp).toBeTruthy();
  });

  it('fixierte und erledigte Blöcke werden nicht verlegt; zwei fixierte übereinander → Warnung', () => {
    const d0 = run(base(), N);
    const [a, b] = planned(d0.blocks, 'sport').filter(x => x.date > MO);
    let d1 = run(rescheduleBlock(d0, b.id, { date: b.date, start: b.start, end: b.end }, N), N); // b fixieren
    d1 = run(rescheduleBlock(d1, a.id, { date: b.date, start: b.start, end: b.end }, N), N); // a auf b ziehen
    expect(d1.blocks.find(x => x.id === a.id)).toMatchObject({ date: b.date, start: b.start, locked: true });
    expect(d1.blocks.find(x => x.id === b.id)).toMatchObject({ date: b.date, start: b.start, locked: true });
    expect(analyze(d1, WS, N).some(i => i.level === 'warn' && i.text.includes('liegen übereinander'))).toBe(true);
    // erledigt + Apple-Termin darüber: bleibt
    const done = { ...planned(d0.blocks, 'lesen')[0], status: 'done' as const };
    const d2 = run({ ...d0, blocks: d0.blocks.map(x => (x.id === done.id ? done : x)),
      external: [{ id: 'x', uid: 'x', calendar: 'Privat', calendarId: 'p', title: 'Kino', date: done.date, start: done.start, end: done.end, allDay: false }] }, N);
    expect(d2.blocks.find(x => x.id === done.id)).toMatchObject({ date: done.date, start: done.start, status: 'done' });
  });

  it('kein Hinweis für Neuverteilung ohne Überschneidung (z. B. nach dem Kürzen)', () => {
    const d0 = run(data({ goals: [goal({ target: 6 })] }), N);
    const x = planned(d0.blocks, 'g').find(b => b.date === MI)!;
    const d1 = run(rescheduleBlock(d0, x.id, { date: x.date, start: x.start, end: x.start + 30 }, N), N);
    expect(relocations(d0, d1, N)).toEqual([]);
  });

  it('nach dem Abgleich: neuer Apple-Termin verlegt nur den betroffenen Block', () => {
    const d0 = run(base(), N);
    const sp = planned(d0.blocks, 'sport').find(b => b.date > MO)!;
    const kino: ExternalEvent = { id: 'k', uid: 'k', calendar: 'Privat', calendarId: 'p', title: 'Kino', date: sp.date, start: sp.start, end: sp.end, allDay: false };
    const d1 = run({ ...d0, external: [kino] }, N);
    const unchanged = (id: string) => pos(planned(d0.blocks, id).filter(b => b.id !== sp.id)).filter(p => pos(planned(d1.blocks, id)).includes(p));
    expect(unchanged('lesen')).toEqual(pos(planned(d0.blocks, 'lesen')));
    expect(unchanged('sport')).toHaveLength(2);
  });

  it('Aufgaben: nur der überdeckte Teil weicht aus; erledigte Aufgabe verliert ihre geplanten Blöcke', () => {
    const task: Task = { id: 't', title: 'Bericht', minutes: 240, priority: 2, done: false };
    const N0 = at(MO, h(6)); // vor Tagesbeginn: noch nichts begonnen
    const d0 = run(data({ tasks: [task] }), N0);
    const [a, b] = planned(d0.blocks, 't');
    expect(total([a, b])).toBe(240);
    const d1 = run({ ...d0, events: [{ id: 'e', title: 'Arzt', date: b.date, start: b.start, end: b.start + 60 }] }, N0);
    expect(total(planned(d1.blocks, 't'))).toBe(240);
    expect(d1.blocks.find(x => x.id === a.id)).toMatchObject({ date: a.date, start: a.start, end: a.end });
    noOverlap(d1);
    const d2 = run({ ...d1, tasks: [{ ...task, done: true }] }, N0);
    expect(planned(d2.blocks, 't')).toHaveLength(0);
  });

  it('zwei Geräte haben unabhängig geplant: nach dem Zusammenführen derselbe Plan wie auf dem ersten Gerät', () => {
    const N0 = at(MO, h(6));
    const d0 = run(base(), N0);
    const task: Task = { id: 't', title: 'Kartons packen', minutes: 120, deadline: SA, priority: 2, done: false };
    const a = run({ ...d0, tasks: [task] }, N0); // Gerät A plant die neue Aufgabe
    // Gerät B hatte sie (anderer Stand) woanders geplant; Zusammenführen ergibt beide Blöcke
    const other: Block = { id: 'zz-b', weekStart: WS, date: FR, start: h(10), end: h(12), source: { type: 'task', id: 't' }, status: 'planned' };
    const merged = run({ ...a, blocks: [...a.blocks, other] }, N0);
    expect(pos(planned(merged.blocks, 't'))).toEqual(pos(planned(a.blocks, 't')));
  });
});
