import { describe, expect, it } from 'vitest';
import {
  blockIcsExtras, blockToIcs, effectiveExtras, escapeText, eventExtras, eventIcsExtras, focusNotes, foldLine, foreignLines, isFocusBlock, isFocusEvent,
  sourceTitle, stripFocusNotes,
} from '../src/ics/generate';
import { findComponents, parseIcs, textOf, unfold } from '../src/ics/parse';
import { alarmMinutesOf, eventsFromIcs } from '../src/ics/events';
import type { Block } from '../src/types';
import { sampleData } from './helpers/data';

const enc = new TextEncoder();

describe('ICS-Erzeugung', () => {
  it('escaped TEXT-Werte', () => {
    expect(escapeText('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne');
  });

  it('faltet lange Zeilen auf höchstens 75 Oktette, ohne UTF-8 zu zerteilen', () => {
    const line = `DESCRIPTION:${'äöü€'.repeat(40)}`;
    const folded = foldLine(line);
    const parts = folded.split('\r\n');
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) expect(enc.encode(p).length).toBeLessThanOrEqual(75);
    expect(parts.slice(1).every(p => p.startsWith(' '))).toBe(true);
    expect(unfold(folded)).toEqual([line]);
  });

  it('erzeugt VEVENT mit TZID, VTIMEZONE, Titel, Ort und Erinnerungen', () => {
    const d = sampleData();
    const { ics, stable } = blockToIcs(d, d.blocks[0], 'Europe/Berlin', { now: Date.UTC(2026, 11, 9, 12) });
    expect(ics).toContain('BEGIN:VTIMEZONE\r\nTZID:Europe/Berlin');
    expect(ics).toContain('DTSTART;TZID=Europe/Berlin:20261210T180000\r\n');
    expect(ics).toContain('DTEND;TZID=Europe/Berlin:20261210T190000\r\n');
    expect(ics).toContain('UID:allplan-b1\r\n');
    expect(ics).toContain('SUMMARY:Sport\\, Laufen\\; draußen\r\n');
    expect(ics).toContain('LOCATION:Stadtpark\r\n');
    expect(ics).toContain('DTSTAMP:20261209T120000Z');
    expect(ics).toContain('BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT10M\r\n');
    expect(stable).not.toContain('DTSTAMP');
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    // Rundreise über den eigenen Parser
    const [e] = eventsFromIcs([ics], { tz: 'Europe/Berlin', from: '2026-12-01', to: '2026-12-31', calendar: 'AllPlan', calendarId: 'x' });
    expect(e).toMatchObject({ uid: 'allplan-b1', title: 'Sport, Laufen; draußen', date: '2026-12-10', start: 1080, end: 1140, location: 'Stadtpark', alarms: [10] });
  });

  it('erledigte Blöcke bekommen ✓, Standard-Erinnerung greift, Notiz aus der Aufgabe', () => {
    const d = sampleData();
    const { ics } = blockToIcs(d, d.blocks[1], 'Europe/Berlin');
    expect(ics).toContain('SUMMARY:✓ Steuer');
    expect(ics).toContain('DESCRIPTION:Belege sortieren');
    expect(ics).toContain('TRIGGER:-PT5M');
  });

  it('Block-Felder gehen vor; leere Werte bedeuten ausdrücklich „nichts“', () => {
    const d = sampleData();
    const b: Block = { ...d.blocks[0], location: '', alarms: [], notes: 'Nur heute', url: 'https://x.example/' };
    expect(effectiveExtras(d, b)).toEqual({ notes: 'Nur heute', url: 'https://x.example/', alarms: [] });
    const { ics } = blockToIcs(d, b, 'Europe/Berlin');
    expect(ics).not.toContain('LOCATION');
    expect(ics).not.toContain('VALARM');
    expect(ics).toContain('URL:https://x.example/');
    // ohne Alarme irgendwo und ohne defaultAlarms: kein VALARM
    const d2 = sampleData();
    d2.settings = {};
    expect(blockToIcs(d2, d2.blocks[1], 'Europe/Berlin').ics).not.toContain('VALARM');
  });

  it('Standard-Erinnerung: defaultAlarms, sonst remindMin älterer App-Versionen; [] = keine', () => {
    const d = sampleData();
    const blk = d.blocks[1];
    d.settings = { remindMin: 15 };
    expect(effectiveExtras(d, blk).alarms).toEqual([15]);
    expect(eventExtras(d, { id: 'e', title: 'Arzt' }).alarms).toEqual([15]);
    d.settings = { remindMin: 15, defaultAlarms: [] };
    expect(effectiveExtras(d, blk).alarms).toEqual([]);
    expect(blockToIcs(d, blk, 'Europe/Berlin').ics).not.toContain('VALARM');
    d.settings = { remindMin: 15, defaultAlarms: [30] };
    expect(blockToIcs(d, blk, 'Europe/Berlin').ics).toContain('TRIGGER:-PT30M');
    d.settings = { remindMin: -1 };
    expect(effectiveExtras(d, blk).alarms).toBeUndefined();
  });

  it('andere Zeitzonen werden als UTC geschrieben; Ende 1440 = Mitternacht', () => {
    const d = sampleData();
    const b: Block = { ...d.blocks[0], start: 23 * 60, end: 1440 };
    const { ics } = blockToIcs(d, b, 'America/New_York');
    expect(ics).not.toContain('VTIMEZONE');
    expect(ics).toContain('DTSTART:20261211T040000Z');
    expect(ics).toContain('DTEND:20261211T050000Z');
    expect(blockToIcs(d, b, 'Europe/Berlin').ics).toContain('DTEND;TZID=Europe/Berlin:20261211T000000');
  });

  it('Zeitumstellung: Wanduhrzeit mit TZID bleibt; als UTC (andere Zone) richtig umgerechnet', () => {
    const d = sampleData();
    const spring: Block = { ...d.blocks[0], date: '2026-03-29', weekStart: '2026-03-23', start: 9 * 60, end: 10 * 60 };
    expect(blockToIcs(d, spring, 'Europe/Berlin').ics).toContain('DTSTART;TZID=Europe/Berlin:20260329T090000');
    // New York stellt am 8.3.2026 um: 9:00 EDT = 13:00 UTC; am 7.3. noch EST = 14:00 UTC
    expect(blockToIcs(d, { ...spring, date: '2026-03-08' }, 'America/New_York').ics).toContain('DTSTART:20260308T130000Z');
    expect(blockToIcs(d, { ...spring, date: '2026-03-07' }, 'America/New_York').ics).toContain('DTSTART:20260307T140000Z');
    // Rundreise über den Parser am Umstellungstag
    const [e] = eventsFromIcs([blockToIcs(d, { ...d.blocks[0], date: '2026-10-25', weekStart: '2026-10-19', start: 600, end: 690 }, 'Europe/Berlin').ics],
      { tz: 'Europe/Berlin', from: '2026-10-19', to: '2026-11-01', calendar: 'AllPlan', calendarId: 'x' });
    expect(e).toMatchObject({ date: '2026-10-25', start: 600, end: 690 });
  });

  it('übernimmt fremde Zeilen unverändert und ordnet sie in das VEVENT ein', () => {
    const d = sampleData();
    const { ics } = blockToIcs(d, d.blocks[0], 'Europe/Berlin', { extras: ['X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER;VALUE=DATE-TIME:20261210T070000Z', 'END:VALARM'] });
    const [ev] = findComponents(parseIcs(ics), 'VEVENT');
    expect(ev.props.some(p => p.name === 'X-APPLE-TRAVEL-ADVISORY-BEHAVIOR')).toBe(true);
    expect(ev.components.filter(c => c.name === 'VALARM')).toHaveLength(2);
  });

  it('foreignLines behält nur nicht verwaltete Eigenschaften und Komponenten', () => {
    const remote = [
      'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:allplan-b1', 'DTSTAMP:20261209T100000Z', 'DTSTART;TZID=Europe/Berlin:20261210T180000',
      'DTEND;TZID=Europe/Berlin:20261210T190000', 'SUMMARY:Sport', 'LOCATION:Park', 'X-ALLPLAN-BLOCK:b1', 'SEQUENCE:2',
      'X-APPLE-STRUCTURED-LOCATION;VALUE=URI;X-TITLE=Park:geo:52.5,13.4', 'ATTENDEE;CN=Anna:mailto:anna@example.com',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'END:VALARM',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER;VALUE=DATE-TIME:20261210T070000Z', 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR',
    ].join('\r\n');
    const [ev] = findComponents(parseIcs(remote), 'VEVENT');
    expect(textOf(ev, 'LOCATION')).toBe('Park');
    expect(foreignLines(ev, a => alarmMinutesOf(a) !== null)).toEqual([
      'X-APPLE-STRUCTURED-LOCATION;VALUE=URI;X-TITLE=Park:geo:52.5,13.4',
      'ATTENDEE;CN=Anna:mailto:anna@example.com',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER;VALUE=DATE-TIME:20261210T070000Z', 'END:VALARM',
    ]);
  });
});

describe('Projektaufgaben (source.type "project")', () => {
  it('Titel „Projekt: Aufgabe“ aus data.projectTasks; fehlt der Spiegel → „(gelöscht)“', () => {
    const data = sampleData();
    data.projectTasks = [{ id: 'it1', title: 'Kartons packen', project: 'Umzug', projectId: 'p1' }];
    const b: Block = { id: 'pb1', weekStart: '2026-11-30', date: '2026-12-01', start: 600, end: 720, source: { type: 'project', id: 'it1' }, status: 'planned' };
    expect(blockToIcs(data, b, 'Europe/Berlin').ics).toContain('SUMMARY:Umzug: Kartons packen');
    expect(blockToIcs({ ...data, projectTasks: undefined }, b, 'Europe/Berlin').ics).toContain('SUMMARY:(gelöscht)');
    expect(blockToIcs(data, { ...b, status: 'done' }, 'Europe/Berlin').ics).toContain('SUMMARY:✓ Umzug: Kartons packen');
  });

  it('Zielblock mit projectTask: Titel der Aufgabe; unbekannte Aufgabe → Titel des Ziels', () => {
    const data = sampleData();
    data.projectTasks = [{ id: 'it2', title: 'Kapitel 2 schreiben', project: 'Thesis', projectId: 'p1', goalId: 'g1' }];
    const b: Block = { id: 'gb1', weekStart: '2026-11-30', date: '2026-12-01', start: 600, end: 660, source: { type: 'goal', id: 'g1' }, projectTask: 'it2', status: 'planned' };
    expect(sourceTitle(data, b)).toBe('Kapitel 2 schreiben');
    expect(blockToIcs(data, b, 'Europe/Berlin').ics).toContain('SUMMARY:Kapitel 2 schreiben');
    expect(sourceTitle(data, { ...b, projectTask: 'weg' })).toBe('Sport, Laufen; draußen');
    expect(sourceTitle({ ...data, projectTasks: undefined }, b)).toBe('Sport, Laufen; draußen');
  });
});

describe('Fokuszeit in Apple Kalender', () => {
  const focusData = () => {
    const d = sampleData();
    d.goals.push({ id: 'focus-time', title: 'Fokuszeit', focusTime: true });
    d.events.push({ id: 'fx', kind: 'focus', title: 'Fokuszeit', start: 8 * 60, end: 10 * 60, weekdays: [3] });
    d.blocks.push({ id: 'fb', weekStart: '2026-12-07', date: '2026-12-10', start: 14 * 60, end: 16 * 60, source: { type: 'goal', id: 'focus-time' }, status: 'planned', notes: 'Laptop mitnehmen' });
    d.focusSessions = [
      { id: 's1', date: '2026-12-10', start: 14 * 60, end: 14 * 60 + 45, title: 'Thesis: Kapitel 2', done: true, ref: { type: 'project', id: 'k2' } },
      { id: 's2', date: '2026-12-10', start: 14 * 60 + 45, end: 15 * 60 + 15, title: 'Steuer', ref: { type: 'task', id: 't1' } },
      { id: 's3', date: '2026-12-10', start: 8 * 60 + 10, end: 9 * 60, title: 'Mails', ref: { type: 'task', id: 'm' } },
      { id: 's4', date: '2026-12-11', start: 14 * 60, end: 15 * 60, title: 'Anderer Tag', ref: { type: 'task', id: 'x' } },
    ];
    return d;
  };

  it('Fokusblock: Notiz nennt, woran gearbeitet wurde (nur Einheiten im Block); eigene Notiz bleibt davor', () => {
    const d = focusData();
    const fb = d.blocks.find(b => b.id === 'fb')!;
    expect(isFocusBlock(d, fb)).toBe(true);
    expect(isFocusBlock(d, d.blocks[0])).toBe(false);
    expect(focusNotes(d, fb)).toBe('In der Fokuszeit:\n✓ Thesis: Kapitel 2 (45 min)\n• Steuer (30 min)');
    expect(blockIcsExtras(d, fb).notes).toBe('Laptop mitnehmen\n\nIn der Fokuszeit:\n✓ Thesis: Kapitel 2 (45 min)\n• Steuer (30 min)');
    const { ics } = blockToIcs(d, fb, 'Europe/Berlin');
    expect(ics).toContain('SUMMARY:Fokuszeit\r\n');
    expect(unfold(ics).find(l => l.startsWith('DESCRIPTION:'))).toBe('DESCRIPTION:Laptop mitnehmen\\n\\nIn der Fokuszeit:\\n✓ Thesis: Kapitel 2 (45 min)\\n• Steuer (30 min)');
    // andere Blöcke: unverändert
    expect(blockIcsExtras(d, d.blocks[0])).toEqual(effectiveExtras(d, d.blocks[0]));
    // laufende Einheit
    d.focusSessions![1] = { ...d.focusSessions![1], end: undefined };
    expect(focusNotes(d, fb)).toContain('▶ Steuer (läuft)');
  });

  it('feste Fokuszeit: Notiz je Vorkommen; Zurücklesen ignoriert den Fokus-Abschnitt', () => {
    const d = focusData();
    const ev = d.events[0];
    expect(isFocusEvent(ev)).toBe(true);
    expect(eventIcsExtras(d, ev, { date: '2026-12-10', start: 480, end: 600 }).notes).toBe('In der Fokuszeit:\n• Mails (50 min)');
    expect(eventIcsExtras(d, ev, { date: '2026-12-17', start: 480, end: 600 }).notes).toBeUndefined();
    expect(stripFocusNotes('Laptop\n\nIn der Fokuszeit:\n✓ A (5 min)')).toBe('Laptop');
    expect(stripFocusNotes('In der Fokuszeit:\n✓ A')).toBe('');
    expect(stripFocusNotes('nur Notiz')).toBe('nur Notiz');
    expect(stripFocusNotes(undefined)).toBeUndefined();
  });
});
