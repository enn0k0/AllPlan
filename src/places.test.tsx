import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { activeEvents, analyze, planWeek, windowFree, windowsOn } from './scheduler';
import { emptyData, migrate } from './store';
import { blockLocation, resolveExtras } from './extras';
import { linkLocations, normPlace, placeIdFor, removePlace } from './places';
import { describeQuick, parseQuick, QuickResult } from './quickadd';
import { DayColumn } from './DayColumn';
import { makeSummarizer } from './calgrid';
import { Block, Data, FixedEvent, Goal, Place, Task } from './types';

const MO = '2026-11-30', DI = '2026-12-01', MI = '2026-12-02', DO = '2026-12-03';
const WS = MO;
const NOW = { date: MO, min: 0 };
const ALL = [0, 1, 2, 3, 4, 5, 6];

const CO: Place = { id: 'co', name: 'Coworking', color: '#2a9d6f', address: 'Hauptstr. 1, Berlin' };
const UNI: Place = { id: 'uni', name: 'Uni', color: '#9b5de5' };

const win = (p: Partial<FixedEvent> & { placeId: string }): FixedEvent => ({ id: `w-${p.placeId}`, kind: 'window', title: '', start: 9 * 60, end: 13 * 60, ...p });
const goal = (p: Partial<Goal> = {}): Goal => ({
  id: 'g', title: 'Lernen', kind: 'sessions', target: 1, sessionMinutes: 120, window: 'any', days: ALL, color: '#000', ...p,
});
const task = (p: Partial<Task> = {}): Task => ({ id: 't', title: 'Bericht', minutes: 120, priority: 2, done: false, ...p });
/** Daten mit Tag 7–22 Uhr, ohne Puffer, ohne Tageslimit-Engpass. */
const data = (p: Partial<Data> = {}): Data => {
  const d = { ...emptyData(), places: [CO, UNI], ...p };
  d.settings = { ...d.settings, dayStart: 7 * 60, dayEnd: 22 * 60, buffer: 0, maxPerDay: 900 };
  return d;
};
const of = (bs: Block[], id: string) => bs.filter(b => b.source.id === id && b.status === 'planned');
const inside = (b: Block, w: { start: number; end: number }) => w.start <= b.start && b.end <= w.end;
const overlaps = (b: Block, w: { start: number; end: number }) => b.start < w.end && w.start < b.end;

/* ---------------- Migration ---------------- */

describe('Migration v2 → v3: freie Ortstexte werden zu Orten', () => {
  const v2 = {
    version: 2,
    events: [{ id: 'e1', title: 'Vorlesung', start: 600, end: 720, date: MO, location: '  Uni ' }, { id: 'e2', title: 'Arzt', start: 600, end: 660, date: DI }],
    goals: [goal({ location: 'uni' }), goal({ id: 'g2', location: 'Fitness  Studio' })],
    tasks: [task({ location: 'UNI' }), task({ id: 't2', location: 'fitness studio' }), task({ id: 't3', location: '   ' })],
    blocks: [{ id: 'b', weekStart: WS, date: MO, start: 600, end: 660, source: { type: 'goal', id: 'g' }, status: 'planned', location: 'Uni' }],
    settings: {},
  };

  it('gleiche Texte (trim, Groß/klein, Leerraum) → ein Ort; Einträge verknüpft, Text bleibt', () => {
    const d = migrate(JSON.parse(JSON.stringify(v2)));
    expect(d.version).toBe(3);
    expect(d.places.map(p => p.name)).toEqual(['Uni', 'Fitness Studio']);
    const uni = d.places[0].id, fit = d.places[1].id;
    expect(uni).toBe(placeIdFor('uni'));
    expect(d.events[0]).toMatchObject({ placeId: uni, location: '  Uni ' });
    expect(d.events[1].placeId).toBeUndefined();
    expect(d.goals.map(g => g.placeId)).toEqual([uni, fit]);
    expect(d.tasks.map(t => t.placeId)).toEqual([uni, fit, undefined]);
    // Blöcke behalten ihren Text (Überschreibung „nur dieser Termin“)
    expect(d.blocks[0].placeId).toBeUndefined();
    expect(d.blocks[0].location).toBe('Uni');
  });

  it('stabil: zwei Geräte migrieren gleich; idempotent; vorhandene Orte werden wiederverwendet', () => {
    const a = migrate(JSON.parse(JSON.stringify(v2)));
    const b = migrate(JSON.parse(JSON.stringify(v2)));
    expect(a.places).toEqual(b.places);
    expect(migrate(JSON.parse(JSON.stringify(a)))).toEqual(a);
    const withPlace = linkLocations({ places: [UNI], events: [], goals: [goal({ location: ' uni ' })], tasks: [] });
    expect(withPlace.places).toEqual([UNI]);
    expect(withPlace.goals[0].placeId).toBe('uni');
    expect(normPlace('  Fitness   STUDIO ')).toBe('fitness studio');
  });

  it('Orte gehören zum Backup (Export = JSON von Data, Import = migrate)', () => {
    const d = data({ events: [win({ placeId: 'co', weekdays: [1] })] });
    const back = migrate(JSON.parse(JSON.stringify(d)));
    expect(back.places).toEqual([CO, UNI]);
    expect(back.events[0]).toMatchObject({ kind: 'window', placeId: 'co' });
  });
});

/* ---------------- Ort auflösen ---------------- */

describe('Ort eines Eintrags / Blocks (LOCATION für Apple)', () => {
  it('verknüpfter Ort: Adresse, sonst Name; Block im Fenster: Ort des Fensters; ausdrücklicher Block-Ort gewinnt', () => {
    const d = data({ goals: [goal({ placeId: 'uni', location: 'alter Text' })] });
    const b: Block = { id: 'b', weekStart: WS, date: MO, start: 600, end: 660, source: { type: 'goal', id: 'g' }, status: 'planned' };
    expect(resolveExtras(d, b).location).toBe('Uni');
    expect(resolveExtras(d, { ...b, placeId: 'co' }).location).toBe('Hauptstr. 1, Berlin');
    expect(blockLocation(d, { ...b, placeId: 'co' }).place?.name).toBe('Coworking');
    expect(resolveExtras(d, { ...b, placeId: 'co', location: 'Bibliothek' }).location).toBe('Bibliothek');
    expect(resolveExtras(d, { ...b, placeId: 'co', location: '' }).location).toBeUndefined();
    // gelöschter Ort → freier Text der Quelle
    expect(resolveExtras({ ...d, places: [] }, b).location).toBe('alter Text');
  });

  it('Ort löschen: Fenster weg, Verknüpfung wird zu Text, Vorlieben bereinigt', () => {
    const d = data({
      events: [win({ placeId: 'co', date: MO }), { id: 'e', title: 'Treffen', start: 600, end: 660, date: MO, placeId: 'co' }],
      goals: [goal({ preferredPlaces: ['co', 'uni'], excludedPlaces: ['co'] })],
    });
    const r = removePlace(d, 'co');
    expect(r.places).toEqual([UNI]);
    expect(r.events).toEqual([{ id: 'e', title: 'Treffen', start: 600, end: 660, date: MO, location: 'Hauptstr. 1, Berlin' }]);
    expect(r.goals[0].preferredPlaces).toEqual(['uni']);
    expect(r.goals[0].excludedPlaces).toBeUndefined();
  });
});

/* ---------------- Planer ---------------- */

describe('Zeitfenster blockieren nicht', () => {
  it('nicht in activeEvents, aber in windowsOn; wöchentliche entfallen im Urlaub', () => {
    const d = data({ events: [win({ placeId: 'co', weekdays: [0] }), win({ id: 'w2', placeId: 'gibtsnicht', weekdays: [0] })] });
    expect(activeEvents(d, MO)).toEqual([]);
    expect(windowsOn(d, MO).map(w => w.id)).toEqual(['w-co']);
    expect(windowsOn({ ...d, absences: [{ id: 'a', title: 'Urlaub', from: MO, to: MO }] }, MO)).toEqual([]);
  });

  it('feste Termine im Fenster blockieren weiterhin', () => {
    const d = data({
      events: [win({ placeId: 'co', date: MO, start: 9 * 60, end: 13 * 60 }), { id: 'e', title: 'Call', date: MO, start: 9 * 60, end: 11 * 60 }],
      goals: [goal({ preferredPlaces: ['co'], days: [0] })],
    });
    const [b] = of(planWeek(d, WS, NOW), 'g');
    expect(b).toMatchObject({ date: MO, start: 11 * 60, end: 13 * 60, placeId: 'co' });
  });
});

describe('Planer füllt Zeitfenster', () => {
  it('Reihenfolge: erst Bevorzugte, dann Ortlose; Ausgeschlossene nie im Fenster', () => {
    // Fenster Mo 9–13 (4 h): bevorzugtes Ziel 2 h, ortlose Aufgabe 3 h (passt nur noch teilweise), ausgeschlossene Aufgabe
    const w = { start: 9 * 60, end: 13 * 60 };
    const d = data({
      events: [win({ placeId: 'co', date: MO, ...w })],
      // Aufgaben kommen sonst vor Zielen dran – die bevorzugte Einheit bekommt trotzdem zuerst das Fenster
      tasks: [task({ id: 'frei', minutes: 120, deadline: MO, spread: false }), task({ id: 'nie', minutes: 120, deadline: MO, excludedPlaces: ['co'] })],
      goals: [goal({ preferredPlaces: ['co'], days: [0] })],
    });
    const out = planWeek(d, WS, NOW);
    const [g] = of(out, 'g');
    expect(g).toMatchObject({ date: MO, start: 9 * 60, end: 11 * 60, placeId: 'co' });
    const frei = of(out, 'frei');
    expect(frei).toHaveLength(1);
    expect(frei[0]).toMatchObject({ date: MO, start: 11 * 60, end: 13 * 60, placeId: 'co' });
    const nie = of(out, 'nie');
    expect(nie.length).toBeGreaterThan(0);
    for (const b of nie) { expect(overlaps(b, w)).toBe(false); expect(b.placeId).toBeUndefined(); }
  });

  it('nur so viel wie nötig: der Rest des Fensters bleibt frei', () => {
    const d = data({
      events: [win({ placeId: 'co', weekdays: [1, 3], start: 9 * 60, end: 17 * 60 })],
      goals: [goal({ kind: 'hours', target: 3, sessionMinutes: 60, preferredPlaces: ['co'] })],
    });
    const gs = of(planWeek(d, WS, NOW), 'g');
    expect(gs.reduce((s, b) => s + b.end - b.start, 0)).toBe(180);
    for (const b of gs) { expect([DI, DO]).toContain(b.date); expect(b.placeId).toBe('co'); expect(inside(b, { start: 540, end: 1020 })).toBe(true); }
    expect(windowFree({ ...d, blocks: gs }, DI, 'co') + windowFree({ ...d, blocks: gs }, DO, 'co')).toBe(16 * 60 - 180);
  });

  it('Bevorzugung ist weich: Fenster voll → anderswo, mit Hinweis', () => {
    const d = data({
      events: [win({ placeId: 'co', date: MO, start: 9 * 60, end: 10 * 60 })],
      tasks: [task({ minutes: 180, chunkMinutes: 60, preferredPlaces: ['co'], deadline: MO })],
    });
    const out = planWeek(d, WS, NOW);
    const ts = of(out, 't');
    expect(ts.reduce((s, b) => s + b.end - b.start, 0)).toBe(180);
    expect(ts.filter(b => b.placeId === 'co')).toHaveLength(1);
    const texts = analyze({ ...d, blocks: out }, WS, NOW).map(i => i.text);
    expect(texts.some(t => /„Bericht“: 2 Blöcke außerhalb des bevorzugten Orts geplant, weil die Zeitfenster dort voll sind \(Coworking\)/.test(t))).toBe(true);
    expect(texts).toContain('📍 Coworking: Die Zeitfenster sind diese Woche voll.');
  });

  it('kein passendes Fenster mehr: Hinweis; Ausschluss gilt nur innerhalb der Fenster', () => {
    const d = data({
      events: [win({ placeId: 'uni', date: MO, start: 7 * 60, end: 22 * 60 })],
      goals: [goal({ preferredPlaces: ['co'], excludedPlaces: ['uni'], days: [0, 1] })],
    });
    const out = planWeek(d, WS, NOW);
    const [g] = of(out, 'g');
    expect(g.date).toBe(DI); // Mo ist ganz Uni-Fenster → ausgeschlossen; Di frei
    expect(g.placeId).toBeUndefined();
    const texts = analyze({ ...d, blocks: out }, WS, NOW).map(i => i.text);
    expect(texts).toContain('„Lernen“: kein passendes Zeitfenster mehr diese Woche (Coworking) – 1 Block anderswo geplant.');
  });

  it('freie Zeit im Fenster heute und diese Woche', () => {
    const d = data({ events: [win({ placeId: 'co', weekdays: [0, 2], start: 9 * 60, end: 13 * 60 })] });
    const now = { date: MO, min: 11 * 60 };
    const texts = analyze(d, WS, now).map(i => i.text);
    expect(texts).toContain('📍 Coworking: heute noch 2 h frei im Zeitfenster, diese Woche noch 6 h.');
    const later = analyze(d, WS, { date: DI, min: 0 }).map(i => i.text);
    expect(later).toContain('📍 Coworking: diese Woche noch 4 h frei in Zeitfenstern.');
  });

  it('Ortlose Einträge nutzen innerhalb eines Tages zuerst das Fenster; ohne Fenster bleibt alles wie bisher', () => {
    const base = data({ tasks: [task({ deadline: MO })] });
    const plain = of(planWeek(base, WS, NOW), 't');
    expect(plain[0]).toMatchObject({ date: MO, start: 7 * 60 });
    const withWin = of(planWeek({ ...base, events: [win({ placeId: 'uni', date: MO, start: 14 * 60, end: 18 * 60 })] }, WS, NOW), 't');
    expect(withWin[0]).toMatchObject({ date: MO, start: 14 * 60, placeId: 'uni' });
  });

  it('daily und sessions: bevorzugte Tage mit Fenster zuerst, übrige Tage normal', () => {
    const d = data({
      events: [win({ placeId: 'co', weekdays: [2], start: 18 * 60, end: 20 * 60 })],
      goals: [goal({ kind: 'daily', sessionMinutes: 30, days: [0, 1, 2], preferredPlaces: ['co'] })],
    });
    const gs = of(planWeek(d, WS, NOW), 'g');
    expect(gs.map(b => b.date)).toEqual([MO, DI, MI]);
    expect(gs.find(b => b.date === MI)).toMatchObject({ start: 18 * 60, placeId: 'co' });
  });
});

/* ---------------- Schnelleingabe ---------------- */

describe('Schnelleingabe erkennt bekannte Orte', () => {
  const now = { date: '2026-12-08', min: 600 };
  const places = [UNI, CO];
  const ev = (s: string, ps = places) => {
    const r = parseQuick(s, now, ps);
    expect(r?.kind, s).toBe('event');
    return (r as Extract<QuickResult, { kind: 'event' }>).item;
  };

  it('„Uni morgen 13–18“ → spontanes Zeitfenster', () => {
    const it = ev('Uni morgen 13–18');
    expect(it).toEqual({ kind: 'window', placeId: 'uni', title: 'Uni', start: 780, end: 1080, date: '2026-12-09' });
    expect(describeQuick({ kind: 'event', item: it })).toBe('Zeitfenster: 📍 Uni · Mi 9.12. 13:00–18:00');
  });

  it('wöchentlich, mit Vorsilben und anderer Schreibweise', () => {
    expect(ev('coworking jeden Di und Do 9-17')).toMatchObject({ kind: 'window', placeId: 'co', title: 'Coworking', weekdays: [1, 3], start: 540, end: 1020 });
    expect(ev('@uni heute 10-12')).toMatchObject({ kind: 'window', placeId: 'uni' });
    expect(ev('in der Uni Fr 8-12')).toMatchObject({ kind: 'window', placeId: 'uni' });
    expect(ev('Zeitfenster Coworking morgen 9-12')).toMatchObject({ kind: 'window', placeId: 'co' });
  });

  it('unbekannter Ort oder ohne Orte: normaler Termin', () => {
    expect(ev('Unikram morgen 13-18').kind).toBeUndefined();
    expect(ev('Uni morgen 13-18', []).kind).toBeUndefined();
  });
});

/* ---------------- Anzeige ---------------- */

describe('Anzeige der Zeitfenster', () => {
  it('Tagesspalte: farbiger Hintergrundstreifen mit Ortsnamen; Block im Fenster zeigt den Ort', () => {
    const d = data({ events: [win({ placeId: 'co', date: MO, start: 9 * 60, end: 13 * 60 })], goals: [goal({ preferredPlaces: ['co'], days: [0] })] });
    d.blocks = planWeek(d, WS, NOW);
    const html = renderToStaticMarkup(
      <DayColumn data={d} date={MO} ws={WS} now={NOW} lo={0} hi={1440} drag={null} colRef={() => {}}
        onItemDown={() => {}} onItemClick={() => {}} onEmptyClick={() => {}} />,
    );
    expect(html).toMatch(/class="place-window"[^>]*style="top:396px;height:176px;--c:#2a9d6f"/);
    expect(html).toMatch(/class="place-window-label"[^>]*>📍 Coworking</);
    // ziehbar: Griff zum Ändern der Länge am unteren Rand (nur am letzten Tag)
    expect(html).toContain('class="rs place-window-rs"');
    expect(html).toMatch(/class="item block planned draggable"[^>]*>.*<span class="loc">📍 Coworking</);
    // Zeitfenster ist kein Eintrag (kein .item event)
    expect(html).not.toContain('item event');
  });

  it('Monatsansicht: Fenster als dezente Info, nicht als Eintrag', () => {
    const d = data({ events: [win({ placeId: 'uni', weekdays: [0] })] });
    const s = makeSummarizer(d)(MO);
    expect(s.entries).toEqual([]);
    expect(s.windows).toEqual([{ key: 'w-uni', name: 'Uni', color: '#9b5de5', start: 540, end: 780 }]);
  });
});
