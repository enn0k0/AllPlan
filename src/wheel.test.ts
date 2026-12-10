import { describe, expect, it } from 'vitest';
import { hourValues, indexAt, joinTime, minuteValues, nearestIndex, scrollFor, splitTime, withEnd, withStart } from './wheel';

describe('Drehrad: Wert ↔ Index', () => {
  it('indexAt rundet auf den mittleren Eintrag und bleibt im Bereich', () => {
    expect(indexAt(0, 36, 24)).toBe(0);
    expect(indexAt(17, 36, 24)).toBe(0);
    expect(indexAt(19, 36, 24)).toBe(1);
    expect(indexAt(36 * 10, 36, 24)).toBe(10);
    expect(indexAt(-50, 36, 24)).toBe(0);
    expect(indexAt(99999, 36, 24)).toBe(23);
    expect(indexAt(10, 36, 0)).toBe(0);
  });
  it('scrollFor ist die Umkehrung von indexAt', () => {
    for (const i of [0, 1, 7, 23]) expect(indexAt(scrollFor(i, 34), 34, 24)).toBe(i);
  });
  it('nearestIndex findet den nächsten Wert', () => {
    const m = minuteValues();
    expect(nearestIndex(m, 0)).toBe(0);
    expect(nearestIndex(m, 13)).toBe(3); // 15
    expect(nearestIndex(m, 12)).toBe(2); // 10
    expect(nearestIndex(m, 59)).toBe(11); // 55
  });
  it('Stunden und Minuten', () => {
    expect(hourValues()).toHaveLength(24);
    expect(hourValues(true).at(-1)).toBe(24);
    expect(minuteValues()).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
    expect(minuteValues(15)).toEqual([0, 15, 30, 45]);
  });
});

describe('Drehrad: Uhrzeit', () => {
  it('splitTime rundet auf 5 min und kennt 24:00', () => {
    expect(splitTime(9 * 60 + 30)).toEqual({ h: 9, m: 30 });
    expect(splitTime(9 * 60 + 13)).toEqual({ h: 9, m: 15 });
    expect(splitTime(23 * 60 + 58)).toEqual({ h: 24, m: 0 });
    expect(splitTime(1440)).toEqual({ h: 24, m: 0 });
    expect(splitTime(-5)).toEqual({ h: 0, m: 0 });
  });
  it('joinTime ist höchstens 24:00', () => {
    expect(joinTime(10, 45)).toBe(645);
    expect(joinTime(24, 30)).toBe(1440);
    for (const t of [0, 5, 600, 1435]) { const { h, m } = splitTime(t); expect(joinTime(h, m)).toBe(t); }
  });
});

describe('Drehrad: Zeitspanne', () => {
  const r = { start: 600, end: 660 };
  it('neuer Beginn behält die Dauer', () => {
    expect(withStart(r, 720)).toEqual({ start: 720, end: 780 });
    expect(withStart(r, 1410)).toEqual({ start: 1410, end: 1440 }); // am Tagesende gekürzt
    expect(withStart(r, 1440)).toEqual({ start: 1435, end: 1440 });
  });
  it('neues Ende nach dem Beginn ändert die Dauer', () => {
    expect(withEnd(r, 690)).toEqual({ start: 600, end: 690 });
    expect(withEnd(r, 605)).toEqual({ start: 600, end: 605 });
  });
  it('Ende vor dem Beginn schiebt den Beginn mit', () => {
    expect(withEnd(r, 540)).toEqual({ start: 480, end: 540 });
    expect(withEnd(r, 600)).toEqual({ start: 540, end: 600 });
    expect(withEnd(r, 30)).toEqual({ start: 0, end: 30 });
    expect(withEnd(r, 0)).toEqual({ start: 0, end: 5 });
  });
});
