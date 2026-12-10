import { describe, expect, it } from 'vitest';
import { fullHour, isAtToday, nextFullHour, todayScrollTop, todayTarget } from './today';

describe('Heute-Knopf', () => {
  it('Hochformat: Tagesansicht von heute, volle Stunde oben', () => {
    const t = todayTarget({ date: '2026-12-10', min: 14 * 60 + 37 }, false);
    expect(t).toEqual({ view: 'day', shown: 'day', day: '2026-12-10', ws: '2026-12-07', scrollMin: 14 * 60 });
  });
  it('Handy quer: aktuelle Woche', () => {
    const t = todayTarget({ date: '2026-12-13', min: 9 * 60 }, true);
    expect(t.shown).toBe('week');
    expect(t.view).toBe('day');
    expect(t.ws).toBe('2026-12-07');
    expect(t.scrollMin).toBe(9 * 60);
  });
  it('breiter Bildschirm (Mac): Wochenansicht der aktuellen Woche, volle Stunde oben', () => {
    const t = todayTarget({ date: '2026-12-10', min: 8 * 60 + 5 }, false, true);
    expect(t).toEqual({ view: 'week', shown: 'week', day: '2026-12-10', ws: '2026-12-07', scrollMin: 8 * 60 });
  });
  it('Handy quer bleibt bei gespeicherter Tagesansicht, auch wenn der Bildschirm breit ist', () => {
    const t = todayTarget({ date: '2026-12-10', min: 9 * 60 }, true, true);
    expect(t.view).toBe('day');
    expect(t.shown).toBe('week');
  });
  it('volle Stunde an den Rändern', () => {
    expect(fullHour(0)).toBe(0);
    expect(fullHour(59)).toBe(0);
    expect(fullHour(60)).toBe(60);
    expect(fullHour(24 * 60 - 1)).toBe(23 * 60);
  });
  it('Plus-Knopf: nächste volle Stunde, höchstens 23:00', () => {
    expect(nextFullHour(14 * 60 + 37)).toBe(15 * 60);
    expect(nextFullHour(14 * 60)).toBe(15 * 60);
    expect(nextFullHour(23 * 60 + 30)).toBe(23 * 60);
  });
});

describe('Heute-Knopf: schon dort?', () => {
  const H = 44;
  const now = { date: '2026-12-10', min: 14 * 60 + 37 };
  const top = todayScrollTop(14 * 60, H); // 14 × 44 − 8
  it('Scroll-Ziel: volle Stunde abzüglich Luft, nie negativ', () => {
    expect(top).toBe(14 * 44 - 8);
    expect(todayScrollTop(0, H)).toBe(0);
  });
  it('Handy hochkant: Tagesansicht von heute, richtig gescrollt → nichts tun', () => {
    const t = todayTarget(now, false);
    expect(isAtToday(t, { shown: 'day', day: '2026-12-10', ws: '2026-12-07', scrollTop: top }, H)).toBe(true);
    expect(isAtToday(t, { shown: 'day', day: '2026-12-10', ws: '2026-12-07', scrollTop: top + 8 }, H)).toBe(true);
    expect(isAtToday(t, { shown: 'day', day: '2026-12-10', ws: '2026-12-07', scrollTop: top - 8 }, H)).toBe(true);
  });
  it('Scrollposition außerhalb der Toleranz → scrollen', () => {
    const t = todayTarget(now, false);
    expect(isAtToday(t, { shown: 'day', day: '2026-12-10', ws: '2026-12-07', scrollTop: top + 9 }, H)).toBe(false);
    expect(isAtToday(t, { shown: 'day', day: '2026-12-10', ws: '2026-12-07', scrollTop: top - 30 }, H)).toBe(false);
    expect(isAtToday(t, { shown: 'day', day: '2026-12-10', ws: '2026-12-07', scrollTop: null }, H)).toBe(false);
    // eigene Toleranz
    expect(isAtToday(t, { shown: 'day', day: '2026-12-10', ws: '2026-12-07', scrollTop: top + 20 }, H, 24)).toBe(true);
  });
  it('anderer Tag derselben Woche (hochkant) → navigieren', () => {
    const t = todayTarget(now, false);
    expect(isAtToday(t, { shown: 'day', day: '2026-12-11', ws: '2026-12-07', scrollTop: top }, H)).toBe(false);
  });
  it('falsche Ansicht → wechseln', () => {
    expect(isAtToday(todayTarget(now, false), { shown: 'week', day: '2026-12-10', ws: '2026-12-07', scrollTop: top }, H)).toBe(false);
    expect(isAtToday(todayTarget(now, false, true), { shown: 'day', day: '2026-12-10', ws: '2026-12-07', scrollTop: top }, H)).toBe(false);
    expect(isAtToday(todayTarget(now, false, true), { shown: 'month', day: '2026-12-10', ws: '2026-12-07', scrollTop: null }, H)).toBe(false);
  });
  it('breit: aktuelle Woche zählt, andere Woche nicht', () => {
    const t = todayTarget(now, false, true);
    expect(isAtToday(t, { shown: 'week', day: '2026-12-10', ws: '2026-12-07', scrollTop: top }, H)).toBe(true);
    expect(isAtToday(t, { shown: 'week', day: '2026-12-17', ws: '2026-12-14', scrollTop: top }, H)).toBe(false);
  });
  it('Handy quer: Woche wird gezeigt; ein anderer (unsichtbarer) Tag dieser Woche stört nicht', () => {
    const t = todayTarget(now, true);
    expect(isAtToday(t, { shown: 'week', day: '2026-12-08', ws: '2026-12-07', scrollTop: top + 3 }, H)).toBe(true);
    expect(isAtToday(t, { shown: 'week', day: '2026-12-01', ws: '2026-11-30', scrollTop: top }, H)).toBe(false);
  });
  it('kurz nach Mitternacht: 0:00 oben = scrollTop 0', () => {
    const t = todayTarget({ date: '2026-12-10', min: 12 }, false);
    expect(isAtToday(t, { shown: 'day', day: '2026-12-10', ws: '2026-12-07', scrollTop: 0 }, H)).toBe(true);
    expect(isAtToday(t, { shown: 'day', day: '2026-12-10', ws: '2026-12-07', scrollTop: 12 }, H)).toBe(false);
  });
});
