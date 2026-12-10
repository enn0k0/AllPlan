import { describe, expect, it } from 'vitest';
import { fullHour, nextFullHour, todayTarget } from './today';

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
