import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { emptyData } from './store';
import { applyQuick, parseQuick } from './quickadd';
import {
  defined, enrichQuick, eventPatch, exactSuggestion, normTitle, SUGGEST_LIMIT, suggestIndex, suggestLocations, suggestTitles, taskPatch,
} from './suggest';
import { SuggestField } from './Suggest';
import { Data, ExternalEvent, FixedEvent, Place, Task } from './types';

const TODAY = '2026-12-14'; // Montag
const UNI: Place = { id: 'uni', name: 'Uni', color: '#9b5de5', address: 'Unistr. 1' };

const ev = (p: Partial<FixedEvent> & { id: string; title: string }): FixedEvent => ({ start: 9 * 60, end: 10 * 60, date: '2026-12-01', ...p });
const ext = (p: Partial<ExternalEvent> & { id: string; title: string; date: string }): ExternalEvent =>
  ({ uid: p.id, calendar: 'Privat', calendarId: 'cal-privat', color: '#ff0000', start: 18 * 60, end: 19 * 60 + 30, allDay: false, ...p });
const task = (p: Partial<Task> & { id: string; title: string }): Task => ({ minutes: 90, priority: 2, done: false, ...p });

function data(p: Partial<Data> = {}): Data {
  return { ...emptyData(), places: [UNI], appleCalendars: [{ id: 'cal-privat', name: 'Privat', color: '#ff0000' }, { id: 'ap', name: 'AllPlan', allplan: true }], ...p };
}

describe('normTitle', () => {
  it('ignoriert Groß-/Kleinschreibung, Umlaute (ä ≙ ae), ß, Akzente und Leerzeichen', () => {
    expect(normTitle('  Müller   Termin ')).toBe('muller termin');
    expect(normTitle('Mueller termin')).toBe('muller termin');
    expect(normTitle('STRASSE')).toBe(normTitle('Straße'));
    expect(normTitle('Café')).toBe('cafe');
    expect(normTitle('Zahnärztin')).toBe(normTitle('zahnaerztin'));
  });
});

describe('suggestTitles', () => {
  it('leere Eingabe: keine Vorschläge', () => {
    const idx = suggestIndex(data({ events: [ev({ id: 'a', title: 'Zahnarzt' })] }), TODAY);
    expect(suggestTitles(idx, '')).toEqual([]);
    expect(suggestTitles(idx, '   ')).toEqual([]);
  });

  it('fasst gleiche Titel zusammen (normalisiert) und nimmt Schreibweise und Eigenschaften des letzten', () => {
    const d = data({
      events: [
        ev({ id: 'a', title: 'zahnarzt', date: '2026-10-01', location: 'Alt' }),
        ev({ id: 'b', title: 'Zahnarzt ', date: '2026-12-01', location: 'Neu', start: 14 * 60, end: 15 * 60 + 30 }),
      ],
      external: [ext({ id: 'x', title: 'ZAHNARZT', date: '2026-09-01', location: 'Apple' })],
    });
    const [s, ...rest] = suggestTitles(suggestIndex(d, TODAY), 'zahn');
    expect(rest).toEqual([]);
    expect(s.title).toBe('Zahnarzt');
    expect(s.count).toBe(3);
    expect(s.attrs.location).toBe('Neu');
    expect(s.attrs.duration).toBe(90);
    expect(s.hint).toBe('Di 14:00–15:30 · 📍 Neu');
  });

  it('Umlaute und Groß-/Kleinschreibung beim Suchen', () => {
    const idx = suggestIndex(data({ tasks: [task({ id: 't', title: 'Übungsblatt Analysis' })] }), TODAY);
    expect(suggestTitles(idx, 'ueb')[0]?.title).toBe('Übungsblatt Analysis');
    expect(suggestTitles(idx, 'ÜB')[0]?.title).toBe('Übungsblatt Analysis');
    expect(suggestTitles(idx, 'analy')[0]?.title).toBe('Übungsblatt Analysis'); // Wortanfang
  });

  it('Rangfolge: genau vor Titelanfang vor Wortanfang vor enthält; dann Häufigkeit und Aktualität', () => {
    const d = data({
      events: [
        ev({ id: '1', title: 'Probe Chor', date: '2026-12-10' }),
        ev({ id: '2', title: 'Chor', date: '2025-01-01' }),
        ev({ id: '3', title: 'Kirchenchor', date: '2026-12-12' }),
        ev({ id: '4', title: 'Chorprobe', date: '2026-12-01' }),
        ev({ id: '5', title: 'Chorprobe', date: '2026-11-01' }),
      ],
    });
    expect(suggestTitles(suggestIndex(d, TODAY), 'cho').map(s => s.title)).toEqual(['Chorprobe', 'Chor', 'Probe Chor', 'Kirchenchor']);
    // genauer Treffer zuerst
    expect(suggestTitles(suggestIndex(d, TODAY), 'chor').map(s => s.title)).toEqual(['Chor', 'Chorprobe', 'Probe Chor', 'Kirchenchor']);
  });

  it('aktueller schlägt alt bei gleicher Häufigkeit; wöchentliche Serien zählen mehr', () => {
    const d = data({
      events: [
        ev({ id: '1', title: 'Sport A', date: '2025-06-01' }),
        ev({ id: '2', title: 'Sport B', date: '2026-12-10' }),
        ev({ id: '3', title: 'Sport C', date: undefined, weekdays: [1, 3] }),
      ],
    });
    expect(suggestTitles(suggestIndex(d, TODAY), 'sport').map(s => s.title)).toEqual(['Sport C', 'Sport B', 'Sport A']);
    expect(suggestTitles(suggestIndex(d, TODAY), 'sport c')[0].hint).toBe('Di, Do 09:00–10:00');
  });

  it(`höchstens ${SUGGEST_LIMIT} Vorschläge`, () => {
    const d = data({ tasks: Array.from({ length: 20 }, (_, i) => task({ id: `t${i}`, title: `Bericht ${i}` })) });
    expect(suggestTitles(suggestIndex(d, TODAY), 'ber')).toHaveLength(6);
    expect(suggestTitles(suggestIndex(d, TODAY), 'ber', { limit: 2 })).toHaveLength(2);
  });

  it('Quellen: Apple-Termine, Aufgaben, Ziele, Projektaufgaben, Zeitfenster', () => {
    const d = data({
      external: [ext({ id: 'x', title: 'Yoga', date: '2026-12-08', location: 'Studio', alarms: [15] })],
      tasks: [task({ id: 't', title: 'Steuererklärung', minutes: 240, chunkMinutes: 60 })],
      goals: [{ id: 'g', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 45, window: 'any', days: [0, 1, 2, 3, 4, 5, 6], color: '#2a9d6f' }],
      projectTasks: [{ ...task({ id: 'p', title: 'Exposé schreiben', minutes: 120 }), projectId: 'pr', project: 'Thesis' }],
      events: [ev({ id: 'w', kind: 'window', placeId: 'uni', title: '', start: 13 * 60, end: 18 * 60, date: undefined, weekdays: [0] })],
    });
    const idx = suggestIndex(d, TODAY);
    const yoga = suggestTitles(idx, 'yo')[0];
    expect(yoga).toMatchObject({ kind: 'external', color: '#ff0000', hint: 'Di 18:00–19:30 · 📍 Studio · Privat' });
    expect(yoga.attrs).toEqual({ duration: 90, location: 'Studio', appleCalendar: 'cal-privat', alarms: [15] });
    expect(suggestTitles(idx, 'steu')[0].attrs).toMatchObject({ duration: 60, minutes: 240, chunkMinutes: 60 });
    expect(suggestTitles(idx, 'sport')[0]).toMatchObject({ kind: 'goal', attrs: { duration: 45 } });
    expect(suggestTitles(idx, 'expo')[0]).toMatchObject({ kind: 'project', hint: 'Projekt Thesis · 2 h' });
    expect(suggestTitles(idx, 'uni')[0]).toMatchObject({ kind: 'window', attrs: { placeId: 'uni', duration: 300 } });
    expect(suggestTitles(idx, 'yo', { kinds: ['task'] })).toEqual([]);
  });

  it('mehrtägige Apple-Termine (je Tag in der Liste) zählen einmal', () => {
    const d = data({
      external: ['2026-12-01', '2026-12-02', '2026-12-03'].map(date => ext({ id: `k|${date}`, uid: 'k', title: 'Konferenz', date, allDay: true, start: 0, end: 1440 })),
    });
    const s = suggestTitles(suggestIndex(d, TODAY), 'konf')[0];
    expect(s.count).toBe(1);
    expect(s.attrs.allDay).toBe(true);
    expect(s.hint).toBe('Di ganztägig · Privat');
  });

  it('nicht mehr zuweisbarer Kalender wird nicht übernommen', () => {
    const d = data({ events: [ev({ id: 'a', title: 'Arzt', appleCalendar: 'weg' })] });
    expect(suggestTitles(suggestIndex(d, TODAY), 'arzt')[0].attrs.appleCalendar).toBeUndefined();
  });

  it('zukünftige Termine zählen, „zuletzt“ ist aber das jüngste vergangene Vorkommen', () => {
    const d = data({
      events: [
        ev({ id: 'a', title: 'Friseur', date: '2027-02-01', location: 'Zukunft' }),
        ev({ id: 'b', title: 'Friseur', date: '2026-11-01', location: 'Vergangen' }),
      ],
    });
    expect(suggestTitles(suggestIndex(d, TODAY), 'fri')[0].attrs.location).toBe('Vergangen');
  });

  it('Index wird je Datenstand zwischengespeichert und skaliert', () => {
    const many = Array.from({ length: 5000 }, (_, i) => ev({ id: `e${i}`, title: `Termin ${i % 700}`, date: `2026-${String(1 + (i % 12)).padStart(2, '0')}-10` }));
    const d = data({ events: many });
    const t0 = performance.now();
    const idx = suggestIndex(d, TODAY);
    expect(suggestIndex(d, TODAY)).toBe(idx);
    for (const q of ['t', 'te', 'ter', 'term', 'termin 1', 'termin 12']) suggestTitles(idx, q);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(suggestTitles(idx, 'termin 12')[0].title).toBe('Termin 12');
  });
});

describe('Übernehmen', () => {
  const d = data({
    events: [ev({ id: 'a', title: 'Physio', date: '2026-12-02', start: 17 * 60, end: 17 * 60 + 45, placeId: 'uni', alarms: [30], travelBefore: 15, travelAfter: 10, appleCalendar: 'cal-privat' })],
    external: [ext({ id: 'x', title: 'Geburtstag Oma', date: '2026-11-20', allDay: true, start: 0, end: 1440 })],
    tasks: [task({ id: 't', title: 'Wäsche', minutes: 30, priority: 3, window: 'evening', location: 'Keller', notes: 'nicht kopieren' })],
  });
  const idx = suggestIndex(d, TODAY);

  it('Termin: Dauer bei gewähltem Beginn, Ort, Kalender, Erinnerungen, Fahrzeit – keine Notizen', () => {
    const s = suggestTitles(idx, 'phy')[0];
    expect(defined(eventPatch(s, 9 * 60))).toEqual({
      title: 'Physio', end: 9 * 60 + 45, placeId: 'uni', appleCalendar: 'cal-privat', alarms: [30], travelBefore: 15, travelAfter: 10,
    });
    expect(eventPatch(s, 23 * 60 + 30).end).toBe(24 * 60); // höchstens bis Mitternacht
  });

  it('ganztägig wird übernommen (ohne Ende)', () => {
    const p = defined(eventPatch(suggestTitles(idx, 'geb')[0], 10 * 60));
    expect(p).toEqual({ title: 'Geburtstag Oma', allDay: true, appleCalendar: 'cal-privat' });
  });

  it('Aufgabe: Aufwand, Priorität, Tageszeit, Ort – keine Notizen', () => {
    expect(defined(taskPatch(suggestTitles(idx, 'wae')[0]))).toEqual({ title: 'Wäsche', minutes: 30, priority: 3, window: 'evening', location: 'Keller' });
  });

  it('Aufgabe aus einem Termin: Dauer wird Aufwand', () => {
    expect(taskPatch(suggestTitles(idx, 'phy')[0]).minutes).toBe(45);
  });

  it('exactSuggestion findet nur den genauen (normalisierten) Titel', () => {
    expect(exactSuggestion(idx, 'physio ')?.title).toBe('Physio');
    expect(exactSuggestion(idx, 'phys')).toBeUndefined();
  });
});

describe('Ortsvorschläge', () => {
  it('Orte (verknüpft) und frühere Ortsangaben; Ort vor freiem Text gleichen Namens', () => {
    const d = data({
      events: [ev({ id: 'a', title: 'A', location: 'Unibibliothek' }), ev({ id: 'b', title: 'B', location: 'uni' })],
      tasks: [task({ id: 't', title: 'T', location: 'Stadtbücherei' })],
      external: [ext({ id: 'x', title: 'X', date: '2026-12-01', location: 'Unikino' })],
    });
    const idx = suggestIndex(d, TODAY);
    const l = suggestLocations(idx, 'uni');
    expect(l[0]).toMatchObject({ title: 'Uni', kind: 'place', attrs: { placeId: 'uni' }, hint: 'Ort · Unistr. 1' });
    expect(l.map(s => s.title).sort()).toEqual(['Uni', 'Unibibliothek', 'Unikino']);
    expect(suggestLocations(idx, 'buch')[0]).toMatchObject({ title: 'Stadtbücherei', attrs: { location: 'Stadtbücherei' } });
  });
});

describe('Schnelleingabe', () => {
  const d = data({ events: [ev({ id: 'a', title: 'Zahnarzt', location: 'Praxis Dr. Weiß', alarms: [60], appleCalendar: 'cal-privat', travelBefore: 20 })] });
  const idx = suggestIndex(d, TODAY);
  const now = { date: TODAY, min: 8 * 60 };

  it('bekannter Titel übernimmt Ort, Kalender, Erinnerungen und Fahrzeit; Uhrzeit aus dem Text', () => {
    const r = parseQuick('Zahnarzt Do 14 Uhr', now)!;
    const { result, carried } = enrichQuick(idx, r, { calendar: () => 'Privat' });
    expect(result.kind).toBe('event');
    expect(result.item).toMatchObject({ title: 'Zahnarzt', start: 14 * 60, end: 15 * 60, location: 'Praxis Dr. Weiß', alarms: [60], appleCalendar: 'cal-privat', travelBefore: 20 });
    expect(carried).toBe('📍 Praxis Dr. Weiß · Privat · 🔔 1 h · Fahrt 20 min');
    const after = applyQuick(d, result, 'neu');
    expect(after.events.find(e => e.id === 'neu')).toMatchObject({ location: 'Praxis Dr. Weiß' });
  });

  it('unbekannter Titel bleibt unverändert', () => {
    const r = parseQuick('Friseur Do 14 Uhr', now)!;
    expect(enrichQuick(idx, r)).toEqual({ result: r, carried: '' });
  });
});

describe('SuggestField', () => {
  it('rendert ein Kombinationsfeld, die Liste erst beim Tippen', () => {
    const html = renderToStaticMarkup(createElement(SuggestField, { label: 'Titel', value: 'Za', onChange: () => {}, suggestions: () => [], onPick: () => {} }));
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('role="listbox"');
  });
});
