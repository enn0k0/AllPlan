import { describe, expect, it } from 'vitest';
import { briefingText, buildBriefing, deadlineLabel, greeting } from './briefing';
import { emptyData } from './store';
import { Data } from './types';
import { isTypingTarget, pushHistory } from './undo';

const NOW = { date: '2026-12-08', min: 13 * 60 }; // Dienstag 13:00

function data(): Data {
  const d = emptyData();
  d.events = [
    { id: 'w', title: 'Arbeit', start: 540, end: 1020, weekdays: [0, 1, 2, 3, 4] },
    { id: 'z', title: 'Zahnarzt', start: 600, end: 660, date: '2026-12-08' },
    { id: 'x', title: 'Morgen', start: 600, end: 660, date: '2026-12-09' },
  ];
  d.goals = [{ id: 's', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'evening', days: [0, 1, 2, 3, 4, 5, 6], color: '#e0663a' }];
  d.tasks = [
    { id: 't1', title: 'Bericht', minutes: 60, deadline: '2026-12-11', priority: 2, done: false },
    { id: 't2', title: 'Alt', minutes: 60, deadline: '2026-12-01', priority: 1, done: false },
    { id: 't3', title: 'Später', minutes: 60, deadline: '2026-12-12', priority: 1, done: false },
    { id: 't4', title: 'Erledigt', minutes: 60, deadline: '2026-12-09', priority: 1, done: true },
  ];
  d.blocks = [
    { id: 'b1', weekStart: '2026-12-07', date: '2026-12-08', start: 1080, end: 1140, source: { type: 'goal', id: 's' }, status: 'planned' },
    { id: 'b2', weekStart: '2026-12-07', date: '2026-12-08', start: 420, end: 480, source: { type: 'goal', id: 's' }, status: 'done' },
  ];
  return d;
}

describe('Tagesbriefing', () => {
  it('Begrüßung nach Tageszeit', () => {
    expect(greeting(7 * 60)).toBe('Guten Morgen');
    expect(greeting(12 * 60)).toBe('Guten Tag');
    expect(greeting(19 * 60)).toBe('Guten Abend');
    expect(greeting(2 * 60)).toBe('Guten Abend');
  });
  it('zählt Termine, listet Kommendes, Deadlines in 3 Tagen und Warnungen', () => {
    const b = buildBriefing(data(), NOW, [{ level: 'warn', text: 'a' }, { level: 'error', text: 'b' }, { level: 'info', text: 'c' }]);
    expect(b.greeting).toBe('Guten Tag');
    expect(b.eventCount).toBe(2);
    expect(b.blockCount).toBe(1);
    expect(b.agenda.map(a => a.title)).toEqual(['Arbeit', 'Sport']); // Zahnarzt ist vorbei
    expect(b.agenda[1]).toMatchObject({ kind: 'block', color: '#e0663a', start: 1080 });
    expect(b.deadlines.map(t => t.id)).toEqual(['t2', 't1']);
    expect(b.warnings).toBe(2);
  });
  it('Text für die Benachrichtigung', () => {
    const b = buildBriefing(data(), NOW, []);
    expect(briefingText(b, NOW.date)).toBe('2 feste Termine heute.\nGeplant: 18:00 Sport\nDeadlines: Alt (überfällig), Bericht (Fr 11.12.)');
    expect(deadlineLabel({ id: '', title: '', minutes: 1, priority: 2, done: false, deadline: '2026-12-09' }, NOW.date)).toBe('morgen');
  });
});

describe('Rückgängig-Helfer', () => {
  it('Verlauf ist auf 50 Schritte begrenzt', () => {
    let h: number[] = [];
    for (let i = 0; i < 60; i++) h = pushHistory(h, i);
    expect(h.length).toBe(50);
    expect(h[0]).toBe(10);
    expect(h[49]).toBe(59);
  });
  it('erkennt Eingabefelder', () => {
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'BUTTON', isContentEditable: false } as unknown as EventTarget)).toBe(false);
  });
});
