import { describe, expect, it } from 'vitest';
import { entryIcons, recurringExternal } from './entryIcon';
import { defaultSettings, emptyData, migrate, normalize } from './store';
import { Block, Data, ExternalEvent, FixedEvent } from './types';
import { itemColor } from './DayColumn';

const ext = (id: string, uid: string, p: Partial<ExternalEvent> = {}): ExternalEvent => ({
  id, uid, calendar: 'Privat', calendarId: 'c1', title: 'X', date: id.split('|')[2] ?? '2026-12-10', start: 600, end: 660, allDay: false, ...p,
});
const block = (type: 'goal' | 'task', status: Block['status'] = 'planned'): Block => ({
  id: 'b', weekStart: '2026-12-07', date: '2026-12-10', start: 600, end: 660, source: { type, id: 'g' }, status,
});
const kinds = (xs: { kind: string }[]) => xs.map(x => x.kind);

describe('entryIcons', () => {
  it('wöchentlicher Termin → ↻, einmaliger Termin → kein Symbol', () => {
    const weekly: FixedEvent = { id: 'e', title: 'Arbeit', start: 540, end: 1020, weekdays: [0, 1] };
    const once: FixedEvent = { id: 'f', title: 'Arzt', start: 540, end: 600, date: '2026-12-10' };
    expect(entryIcons({ kind: 'event', ev: weekly })).toEqual([{ kind: 'series', glyph: '↻', label: 'Wiederkehrender Termin' }]);
    expect(entryIcons({ kind: 'event', ev: once })).toEqual([]);
  });

  it('Zielblock → ◎, Aufgabenblock → ☐ bzw. ☑ wenn erledigt', () => {
    expect(kinds(entryIcons({ kind: 'block', b: block('goal') }))).toEqual(['goal']);
    expect(kinds(entryIcons({ kind: 'block', b: block('goal', 'done') }))).toEqual(['goal']);
    expect(kinds(entryIcons({ kind: 'block', b: block('task') }))).toEqual(['task']);
    expect(kinds(entryIcons({ kind: 'block', b: block('task', 'done') }))).toEqual(['task-done']);
    expect(entryIcons({ kind: 'block', b: block('task', 'done') })[0].glyph).toBe('☑');
  });

  it('Apple-Termin: 🍎 nur mit Einstellung, ↻ bei Serien', () => {
    const x = ext('u1|k1|2026-12-10', 'u1');
    expect(entryIcons({ kind: 'external', x })).toEqual([]);
    expect(kinds(entryIcons({ kind: 'external', x }, { highlightApple: true }))).toEqual(['apple']);
    const rec = new Set(['u1']);
    expect(kinds(entryIcons({ kind: 'external', x }, { recurringExternal: rec }))).toEqual(['series']);
    expect(kinds(entryIcons({ kind: 'external', x }, { recurringExternal: rec, highlightApple: true }))).toEqual(['series', 'apple']);
  });
});

describe('recurringExternal', () => {
  it('erkennt Serien an mehreren Vorkommen-Schlüsseln, nicht an mehrtägigen Einzelterminen', () => {
    const list = [
      ext('serie|20261207T090000|2026-12-07', 'serie'),
      ext('serie|20261214T090000|2026-12-14', 'serie'),
      ext('lang|20261208|2026-12-08', 'lang'),
      ext('lang|20261208|2026-12-09', 'lang'),
      ext('einzeln|20261210T100000|2026-12-10', 'einzeln'),
    ];
    expect([...recurringExternal(list)]).toEqual(['serie']);
    expect(recurringExternal().size).toBe(0);
  });
});

describe('itemColor', () => {
  it('liefert die Farbe aus einer Stelle', () => {
    const d: Data = { ...emptyData(), goals: [{ id: 'g', title: 'S', kind: 'sessions', target: 1, sessionMinutes: 60, window: 'any', days: [0], color: '#123456' }] };
    expect(itemColor(d, { kind: 'block', b: block('goal') })).toBe('#123456');
    expect(itemColor(d, { kind: 'external', x: ext('a|b|2026-12-10', 'a', { color: '#abcdef' }) })).toBe('#abcdef');
    expect(itemColor(d, { kind: 'external', x: ext('a|b|2026-12-10', 'a') })).toBe('var(--event)');
    expect(itemColor(d, { kind: 'event', ev: { id: 'e', title: 'T', start: 0, end: 60, date: '2026-12-10' } })).toBe('var(--event)');
  });
});

describe('Einstellung highlightApple', () => {
  it('Standard aus, auch für alte Daten ohne das Feld', () => {
    expect(defaultSettings.highlightApple).toBe(false);
    expect(emptyData().settings.highlightApple).toBe(false);
    expect(migrate({ version: 1, settings: { dayStart: 420 } }).settings.highlightApple).toBe(false);
    expect(normalize({ settings: { ...defaultSettings, highlightApple: undefined } }).settings.highlightApple).toBe(false);
  });
  it('bleibt erhalten, ungültige Werte werden aus', () => {
    expect(normalize({ settings: { ...defaultSettings, highlightApple: true } }).settings.highlightApple).toBe(true);
    expect(normalize({ settings: { ...defaultSettings, highlightApple: 'ja' as unknown as boolean } }).settings.highlightApple).toBe(false);
  });
});
