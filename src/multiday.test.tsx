import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { activeEvents, analyze, eventsOn, planWeek } from './scheduler';
import { emptyData, migrate } from './store';
import { Data, FixedEvent } from './types';
import { addDays } from './time';
import { dueReminders } from './extras';
import {
  dragRangeDays, isMultiDay, moveRange, rangeMinutes, rangeSegment, resizeRangeEnd, segmentOn, validRange, withEndDate, withRange, withStartDate,
} from './multiday';
import { DayColumn } from './DayColumn';

const MO = '2026-11-30', DI = '2026-12-01', MI = '2026-12-02';
const trip: FixedEvent = { id: 'r', title: 'Reise', date: MO, start: 14 * 60, endDate: DI, end: 10 * 60, travelBefore: 30, travelAfter: 20 };

describe('Datenmodell mehrtägiger Termine', () => {
  it('alte Termine ohne endDate bleiben eintägig, Migration lässt endDate unverändert', () => {
    const old: FixedEvent = { id: 'a', title: 'Arzt', date: MO, start: 600, end: 660 };
    expect(isMultiDay(old)).toBe(false);
    expect(segmentOn(old, MO)).toBe(old);
    expect(segmentOn(old, DI)).toBeNull();
    const d = migrate({ version: 2, events: [old, trip] });
    expect(d.events).toEqual([old, trip]);
  });

  it('Abschnitte je Tag: erster Tag ab Beginn, letzter bis Ende, Fahrtzeiten nur am Rand', () => {
    expect(segmentOn(trip, MO)).toMatchObject({ start: 840, end: 1440, travelBefore: 30 });
    expect(segmentOn(trip, MO)!.travelAfter).toBeUndefined();
    expect(segmentOn(trip, DI)).toMatchObject({ start: 0, end: 600, travelAfter: 20 });
    expect(segmentOn(trip, DI)!.travelBefore).toBeUndefined();
    const long = { ...trip, endDate: MI };
    expect(segmentOn(long, DI)).toMatchObject({ start: 0, end: 1440 });
    expect(eventsOn(DI, [long]).map(e => e.id)).toEqual(['r']);
    expect(eventsOn(addDays(MI, 1), [long])).toEqual([]);
  });

  it('withRange normalisiert: Ende 0:00 am Folgetag = 24:00, eintägig ohne endDate', () => {
    expect(withRange(trip, { date: MO, start: 600, endDate: DI, end: 0 })).toMatchObject({ date: MO, end: 1440 });
    expect(withRange(trip, { date: MO, start: 600, endDate: DI, end: 0 }).endDate).toBeUndefined();
    expect(withRange(trip, { date: MO, start: 600, endDate: MO, end: 700 }).endDate).toBeUndefined();
    expect(withRange({ ...trip, endDate: undefined }, { date: MO, start: 600, endDate: MI, end: 60 })).toMatchObject({ endDate: MI, end: 60 });
  });
});

describe('Ziehen über Tagesgrenzen', () => {
  it('Aufziehen Mo 14:00 → Di 10:00 ergibt einen Termin über beide Tage', () => {
    expect(dragRangeDays({ date: MO, min: 14 * 60 + 5 }, { date: DI, min: 10 * 60 + 2 })).toEqual({ date: MO, start: 840, endDate: DI, end: 600 });
  });
  it('rückwärts aufgezogen: Ende ist der Anker', () => {
    expect(dragRangeDays({ date: DI, min: 600 }, { date: MO, min: 840 })).toEqual({ date: MO, start: 840, endDate: DI, end: 600 });
  });
  it('am selben Tag wie bisher eintägig, bis Mitternacht = 24:00', () => {
    expect(dragRangeDays({ date: MO, min: 600 }, { date: MO, min: 700 })).toEqual({ date: MO, start: 600, end: 705 });
    expect(dragRangeDays({ date: MO, min: 1380 }, { date: DI, min: 0 })).toEqual({ date: MO, start: 1380, end: 1440 });
  });
  it('Verschieben behält die Dauer, auch über Mitternacht', () => {
    const r = { date: MO, start: 840, endDate: DI, end: 600 };
    expect(moveRange(r, { date: MI, min: 600 })).toEqual({ date: MI, start: 600, endDate: addDays(MI, 1), end: 360 });
    expect(moveRange({ date: MO, start: 1320, end: 1440 }, { date: MO, min: 1380 })).toEqual({ date: MO, start: 1380, endDate: DI, end: 60 });
    expect(rangeMinutes(r)).toBe(20 * 60);
  });
  it('Ende ziehen: in einen späteren Tag, nie vor den Beginn', () => {
    expect(resizeRangeEnd({ date: MO, start: 840, end: 900 }, { date: MI, min: 480 })).toEqual({ date: MO, start: 840, endDate: MI, end: 480 });
    expect(resizeRangeEnd({ date: MO, start: 840, endDate: DI, end: 600 }, { date: MO, min: 600 })).toEqual({ date: MO, start: 840, end: 855 });
  });
  it('Abschnitte der Vorschau', () => {
    const r = { date: MO, start: 840, endDate: MI, end: 600 };
    expect(rangeSegment(r, MO)).toEqual({ start: 840, end: 1440, first: true, last: false });
    expect(rangeSegment(r, DI)).toEqual({ start: 0, end: 1440, first: false, last: false });
    expect(rangeSegment(r, MI)).toEqual({ start: 0, end: 600, first: false, last: true });
    expect(rangeSegment(r, addDays(MO, -1))).toBeNull();
  });
  it('Popup: Beginn-Datum verschiebt alles, Endet am vor dem Beginn macht eintägig', () => {
    const r = { date: MO, start: 840, endDate: DI, end: 600 };
    expect(withStartDate(r, MI)).toEqual({ date: MI, start: 840, endDate: addDays(MI, 1), end: 600 });
    expect(withEndDate(r, MO)).toEqual({ date: MO, start: 840, end: 900 });
    expect(withEndDate({ date: MO, start: 600, end: 700 }, MI)).toEqual({ date: MO, start: 600, end: 700, endDate: MI });
    expect(validRange({ date: MO, start: 840, endDate: DI, end: 0 })).toBe(true);
    expect(validRange({ date: MO, start: 840, end: 800 })).toBe(false);
  });
});

describe('Planung und Prüfung', () => {
  const data = (): Data => ({ ...emptyData(), events: [{ ...trip, endDate: MI, end: 12 * 60 }] });

  it('der Planer belegt alle betroffenen Tage', () => {
    const d = data();
    d.goals = [{ id: 'g', title: 'Sport', kind: 'sessions', target: 7, sessionMinutes: 60, window: 'any', days: [0, 1, 2, 3, 4, 5, 6], color: '#000' }];
    const bs = planWeek(d, MO, { date: MO, min: 0 });
    expect(bs.some(b => b.date === DI)).toBe(false); // Di ist ganz belegt
    for (const b of bs) {
      if (b.date === MO) expect(b.end).toBeLessThanOrEqual(14 * 60 - 30 - 15); // Anfahrt + Puffer
      if (b.date === MI) expect(b.start).toBeGreaterThanOrEqual(12 * 60 + 20 + 15); // Rückweg + Puffer
    }
  });

  it('Überschneidung am mittleren Tag wird erkannt', () => {
    const d = data();
    d.events.push({ id: 'x', title: 'Arzt', date: DI, start: 600, end: 660 });
    expect(analyze(d, MO, { date: MO, min: 0 }).some(i => i.level === 'error' && i.text.includes('Arzt') && i.text.includes('Reise'))).toBe(true);
  });

  it('Erinnerung nur zum Beginn, nicht an Folgetagen um 0:00', () => {
    const d = data();
    d.settings.defaultAlarms = [60];
    expect(dueReminders(d, { date: MO, min: 23 * 60 + 30 }, new Set())).toEqual([]);
    expect(dueReminders(d, { date: MO, min: 13 * 60 + 30 }, new Set()).map(r => r.title)).toEqual(['Reise']);
    expect(activeEvents(d, DI)).toHaveLength(1);
  });

  it('Tagesspalten zeigen verbundene Abschnitte, Längen-Griff nur am letzten Tag', () => {
    const d = data();
    const col = (date: string) => renderToStaticMarkup(
      <DayColumn data={d} date={date} ws={MO} now={{ date: MO, min: 0 }} lo={0} hi={1440} drag={null} colRef={() => {}}
        onItemDown={() => {}} onItemClick={() => {}} onEmptyClick={() => {}} />);
    expect(col(MO)).toMatch(/class="item event draggable cont-after"/);
    expect(col(MO)).not.toMatch(/class="rs"/);
    expect(col(DI)).toMatch(/class="item event draggable cont-before cont-after"/);
    expect(col(MI)).toMatch(/class="item event draggable cont-before"[^>]*>.*<i class="rs"/);
    expect(col(MO)).toContain('Mo 14:00 – Mi 12:00');
  });
});
