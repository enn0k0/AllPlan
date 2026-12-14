import { describe, expect, it } from 'vitest';
import { analyze, eventsOn, planWeek } from './scheduler';
import { emptyData } from './store';
import { exceptionsOf, hasException, moveOccurrence, resetOccurrence, skipOccurrence } from './exceptions';
import { Data, FixedEvent } from './types';

const MO = '2026-11-30'; // Montag
const DI = '2026-12-01';
const MI = '2026-12-02';
const ALL = [0, 1, 2, 3, 4, 5, 6];

const work = (p: Partial<FixedEvent> = {}): FixedEvent =>
  ({ id: 'work', title: 'Arbeit', start: 540, end: 1020, weekdays: [0, 1, 2, 3, 4], travelBefore: 15, travelAfter: 20, ...p });

function data(ev: FixedEvent = work()): Data {
  const d = emptyData();
  d.events = [ev];
  return d;
}

describe('eventsOn mit Ausnahmen', () => {
  it('lässt abgesagte Vorkommen weg, andere Tage bleiben', () => {
    const evs = [work({ skipDates: [MO] })];
    expect(eventsOn(MO, evs)).toHaveLength(0);
    expect(eventsOn(DI, evs)).toHaveLength(1);
  });

  it('wendet Overrides als Kopie mit gleicher id an', () => {
    const ev = work({ overrides: { [DI]: { start: 600, end: 720 } } });
    const [di] = eventsOn(DI, [ev]);
    expect(di).toMatchObject({ id: 'work', start: 600, end: 720, title: 'Arbeit' });
    expect(di).not.toBe(ev);
    expect(ev.start).toBe(540); // Original unverändert
    expect(eventsOn(MI, [ev])[0]).toMatchObject({ start: 540, end: 1020 });
  });

  it('sortiert nach der überschriebenen Uhrzeit', () => {
    const evs = [work({ overrides: { [DI]: { start: 1100, end: 1200 } } }), { id: 'x', title: 'X', start: 600, end: 660, date: DI }];
    expect(eventsOn(DI, evs).map(e => e.id)).toEqual(['x', 'work']);
  });

  it('ignoriert Ausnahmen bei einmaligen Terminen', () => {
    const ev: FixedEvent = { id: 'o', title: 'O', start: 600, end: 660, date: MO, skipDates: [MO], overrides: { [MO]: { start: 0, end: 30 } } };
    expect(eventsOn(MO, [ev])).toEqual([ev]);
  });
});

describe('Ausnahmen bearbeiten', () => {
  it('absagen und zurücksetzen', () => {
    const d = skipOccurrence(data(), 'work', MO);
    expect(d.events[0].skipDates).toEqual([MO]);
    expect(hasException(d.events[0], MO)).toBe(true);
    const r = resetOccurrence(d, 'work', MO);
    expect(r.events[0].skipDates).toBeUndefined();
    expect(hasException(r.events[0], MO)).toBe(false);
  });

  it('verschieben am gleichen Tag erzeugt einen Override', () => {
    const d = moveOccurrence(data(), 'work', DI, DI, 600, 900);
    expect(d.events).toHaveLength(1);
    expect(d.events[0].overrides).toEqual({ [DI]: { start: 600, end: 900 } });
    expect(exceptionsOf(d.events[0])).toEqual([{ date: DI, kind: 'override', start: 600, end: 900 }]);
    // Zurück auf die Serienzeit = keine Ausnahme mehr
    expect(moveOccurrence(d, 'work', DI, DI, 540, 1020).events[0].overrides).toBeUndefined();
  });

  it('verschieben auf einen anderen Tag: Zeitfenster bleibt Zeitfenster (Ort, Apple-Kalender, Zusatzangaben kopiert)', () => {
    const win: FixedEvent = { id: 'win', kind: 'window', placeId: 'uni', title: 'Uni', start: 540, end: 720, weekdays: ALL, appleCalendar: 'cal', notes: 'N' };
    const d = moveOccurrence({ ...data(), events: [win] }, 'win', MO, '2026-12-05', 600, 780);
    expect(d.events[1]).toMatchObject({ kind: 'window', placeId: 'uni', appleCalendar: 'cal', notes: 'N', date: '2026-12-05', start: 600, end: 780 });
  });

  it('verschieben auf einen anderen Tag sagt ab und legt einen einmaligen Termin an', () => {
    const d = moveOccurrence(data(), 'work', MO, '2026-12-05', 600, 900);
    expect(d.events[0].skipDates).toEqual([MO]);
    const copy = d.events[1];
    expect(copy).toMatchObject({ title: 'Arbeit', date: '2026-12-05', start: 600, end: 900, travelBefore: 15, travelAfter: 20 });
    expect(copy.weekdays).toBeUndefined();
    expect(copy.id).not.toBe('work');
    expect(eventsOn(MO, d.events)).toHaveLength(0);
    expect(eventsOn('2026-12-05', d.events).map(e => e.id)).toEqual([copy.id]);
  });
});

describe('Planung und Analyse mit Ausnahmen', () => {
  it('planWeek nutzt die freie Zeit eines abgesagten Vorkommens', () => {
    const d = data(work({ start: 420, end: 1320, travelBefore: 0, travelAfter: 0, weekdays: ALL }));
    d.goals = [{ id: 'g', title: 'Projekt', kind: 'sessions', target: 1, sessionMinutes: 60, window: 'any', days: ALL, color: '#000' }];
    // Ohne Ausnahme: der Termin belegt den ganzen Planungstag → kein Platz
    expect(planWeek(d, MO, { date: MO, min: 0 })).toHaveLength(0);
    const skipped = skipOccurrence(d, 'work', MI);
    const blocks = planWeek(skipped, MO, { date: MO, min: 0 });
    expect(blocks).toHaveLength(1);
    expect(blocks[0].date).toBe(MI);
  });

  it('planWeek berücksichtigt Overrides', () => {
    const d = data(work({ start: 420, end: 1320, travelBefore: 0, travelAfter: 0, weekdays: ALL, overrides: { [DI]: { start: 420, end: 600 } } }));
    d.goals = [{ id: 'g', title: 'Projekt', kind: 'sessions', target: 1, sessionMinutes: 60, window: 'any', days: ALL, color: '#000' }];
    const blocks = planWeek(d, MO, { date: MO, min: 0 });
    expect(blocks).toHaveLength(1);
    expect(blocks[0].date).toBe(DI);
    expect(blocks[0].start).toBeGreaterThanOrEqual(600 + d.settings.buffer);
  });

  it('analyze meldet keine Überschneidung mit einem abgesagten Vorkommen', () => {
    const d = data();
    d.events.push({ id: 'arzt', title: 'Arzt', start: 600, end: 660, date: MO });
    const clash = (x: Data) => analyze(x, MO, { date: MO, min: 0 }).filter(i => i.text.startsWith('Überschneidung'));
    expect(clash(d)).toHaveLength(1);
    expect(clash(skipOccurrence(d, 'work', MO))).toHaveLength(0);
  });
});
