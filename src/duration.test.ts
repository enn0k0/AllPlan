import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { formatDuration, parseDuration } from './duration';
import { DurationInput } from './DurationInput';
import { parseQuick } from './quickadd';
import { GoalsPanel, SettingsPanel } from './Panels';
import { emptyData } from './store';

describe('Dauer-Eingabe: 90, 1,5, 1.5, 1:30 …', () => {
  it('Minutenfeld', () => {
    for (const t of ['90', '1,5', '1.5', '1:30', '1h30', '1 h 30 min', '1,5h', '1.5 Std', '90 min', '90m', ' 1:30 ', '1 Std. 30'])
      expect(parseDuration(t, 'min'), t).toBe(90);
    expect(parseDuration('45', 'min')).toBe(45);
    expect(parseDuration('0:45', 'min')).toBe(45);
    expect(parseDuration(',75', 'min')).toBe(45);
    expect(parseDuration('2h', 'min')).toBe(120);
    expect(parseDuration('2,25', 'min')).toBe(135);
  });
  it('Stundenfeld', () => {
    for (const t of ['1,5', '1.5', '1:30', '1h30', '90 min', '1,5 h']) expect(parseDuration(t, 'h'), t).toBe(90);
    expect(parseDuration('6', 'h')).toBe(360);
    expect(parseDuration('0,5', 'h')).toBe(30);
  });
  it('Unlesbares und Leeres → null', () => {
    for (const t of ['', '  ', 'abc', '1:75', '1:3:0', '1,5,5', '-5', '1h75']) expect(parseDuration(t, 'min'), t).toBeNull();
  });
  it('Anzeige', () => {
    expect(formatDuration(90, 'min')).toBe('90');
    expect(formatDuration(90, 'h')).toBe('1,5');
    expect(formatDuration(360, 'h')).toBe('6');
    expect(formatDuration(80, 'h')).toBe('1:20');
    expect(formatDuration(null, 'h')).toBe('');
  });
  it('Feld ist ein Textfeld (Komma, Punkt und Doppelpunkt tippbar)', () => {
    const html = renderToStaticMarkup(createElement(DurationInput, { unit: 'h', value: 1.5, onValue: () => {}, 'aria-label': 'x' }));
    expect(html).toContain('type="text"');
    expect(html).toContain('value="1,5"');
  });
  it('Formulare nutzen das Dauerfeld (keine Zahlenfelder für Dauern)', () => {
    const d = emptyData();
    const goals = renderToStaticMarkup(createElement(GoalsPanel, { data: d, update: () => {} } as never));
    const settings = renderToStaticMarkup(createElement(SettingsPanel, { data: d, update: () => {} } as never));
    for (const html of [goals, settings]) expect(html).not.toMatch(/type="number"[^>]*(min=\{?"?15|step="0.5")/);
  });
  it('Schnelleingabe: „1:30h“ ist eine Dauer, „1:30“ allein eine Uhrzeit', () => {
    const now = { date: '2026-12-14', minutes: 8 * 60 };
    const r = parseQuick('Bericht 1:30h', now as never);
    expect(r?.kind).toBe('task');
    expect((r as { item: { minutes: number } }).item.minutes).toBe(90);
    const r2 = parseQuick('Lesen 1,5h', now as never);
    expect((r2 as { item: { minutes: number } }).item.minutes).toBe(90);
  });
});
