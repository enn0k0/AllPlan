import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { activeEvents, analyze, planWeek } from './scheduler';
import { emptyData } from './store';
import { Data, FixedEvent, Goal } from './types';
import { allDayOn, allDayText, daySegment, isAllDay, moveDays, resizeDays, setAllDay, withDays } from './allday';
import { makeSummarizer } from './calgrid';
import { moveOccurrence } from './exceptions';
import { WeekView } from './WeekView';
import { EventDialog } from './EventDialog';
import { appleCalendarLink, appleSeconds, isApplePlatform, ICLOUD_CALENDAR } from './appleLink';
import { ExternalDialog } from './BlockDialog';

const WS = '2026-11-30';
const MO = '2026-11-30', DI = '2026-12-01', MI = '2026-12-02', DO = '2026-12-03';
const NOW = { date: '2026-11-29', min: 600 };

const fei: FixedEvent = { id: 'f', title: 'Feiertag', allDay: true, start: 0, end: 1440, date: MO };
const trip: FixedEvent = { id: 't', title: 'Messe', allDay: true, start: 0, end: 1440, date: DI, endDate: MI };
const weekly: FixedEvent = { id: 'w', title: 'Homeoffice', allDay: true, start: 0, end: 1440, weekdays: [3] };

const data = (p: Partial<Data> = {}): Data => ({ ...emptyData(), ...p });
const goal = (p: Partial<Goal> = {}): Goal => ({
  id: 'g', title: 'Lernen', kind: 'sessions', target: 7, sessionMinutes: 60, window: 'any', days: [0, 1, 2, 3, 4, 5, 6], color: '#2a9d6f', ...p,
});

describe('Ganztägige eigene Termine: Datenmodell', () => {
  it('isAllDay: nur echte Termine (Zeitfenster nie)', () => {
    expect(isAllDay(fei)).toBe(true);
    expect(isAllDay({ ...fei, kind: 'window' })).toBe(false);
    expect(isAllDay({ ...fei, allDay: undefined })).toBe(false);
  });

  it('allDayOn: einmalig, mehrtägig an jedem Tag, wöchentlich; Urlaub streicht nur wöchentliche', () => {
    const d = data({ events: [fei, trip, weekly, { id: 'x', title: 'Arzt', start: 600, end: 660, date: MO }] });
    expect(allDayOn(d, MO).map(e => e.id)).toEqual(['f']);
    expect(allDayOn(d, DI).map(e => e.id)).toEqual(['t']);
    expect(allDayOn(d, MI).map(e => e.id)).toEqual(['t']);
    expect(allDayOn(d, DO).map(e => e.id)).toEqual(['w']);
    const away = { ...d, absences: [{ id: 'a', title: 'Urlaub', from: MO, to: DO }] };
    expect(allDayOn(away, DO)).toEqual([]);
    expect(allDayOn(away, MO).map(e => e.id)).toEqual(['f']);
  });

  it('setAllDay: ein → 0–24 Uhr ohne Fahrtzeiten/Uhrzeit-Ausnahmen; aus → 9–10 Uhr', () => {
    const ev: FixedEvent = { id: 'e', title: 'X', start: 600, end: 700, date: MO, travelBefore: 10, travelAfter: 5, weekdays: undefined };
    const on = setAllDay(ev, true);
    expect(on).toMatchObject({ allDay: true, start: 0, end: 1440 });
    expect(on.travelBefore).toBeUndefined();
    expect(on.travelAfter).toBeUndefined();
    const off = setAllDay(on, false);
    expect(off.allDay).toBeUndefined();
    expect([off.start, off.end]).toEqual([540, 600]);
    expect(setAllDay({ ...weekly, overrides: { [DO]: { start: 1, end: 2 } } }, true).overrides).toBeUndefined();
  });

  it('Ziehen in der Ganztagszeile: verschieben (Länge bleibt), Ende ziehen (nie vor dem Beginn)', () => {
    expect(moveDays({ date: DI, endDate: MI }, DI, DO)).toEqual({ date: DO, endDate: '2026-12-04' });
    expect(moveDays({ date: DI, endDate: MI }, MI, MO)).toEqual({ date: '2026-11-29', endDate: MO }); // am 2. Tag gegriffen
    expect(moveDays({ date: MO }, MO, MI)).toEqual({ date: MI });
    expect(resizeDays({ date: DI }, DO)).toEqual({ date: DI, endDate: DO });
    expect(resizeDays({ date: DI, endDate: DO }, MO)).toEqual({ date: DI });
    expect(withDays(trip, { date: MI })).toEqual({ id: 't', title: 'Messe', allDay: true, start: 0, end: 1440, date: MI });
    expect(withDays(fei, { date: MO, endDate: DI })).toMatchObject({ date: MO, endDate: DI, start: 0, end: 1440 });
    expect(daySegment({ date: DI, endDate: MI }, MI)).toEqual({ first: false, last: true });
    expect(daySegment({ date: DI, endDate: MI }, DO)).toBeNull();
    expect(allDayText({ date: DI, endDate: DO })).toBe('ganztägig · 3 Tage');
    expect(allDayText({ date: DI })).toBe('ganztägig');
  });

  it('wöchentliches ganztägiges Vorkommen auf einen anderen Tag verschieben: Kopie bleibt ganztägig', () => {
    const d = moveOccurrence(data({ events: [weekly] }), 'w', DO, '2026-12-04', 0, 1440);
    const copy = d.events.find(e => e.id !== 'w')!;
    expect(copy).toMatchObject({ allDay: true, date: '2026-12-04', start: 0, end: 1440 });
  });
});

describe('Ganztägige eigene Termine: Planung (wie Apple-Ganztägige: blockieren nicht)', () => {
  it('activeEvents und Planer ignorieren sie; keine Überschneidungswarnung', () => {
    const d = data({ events: [fei, trip, weekly], goals: [goal()] });
    expect(activeEvents(d, MO)).toEqual([]);
    expect(activeEvents(d, DI)).toEqual([]);
    const blocks = planWeek(d, WS, NOW);
    const without = planWeek(data({ goals: [goal()] }), WS, NOW);
    expect(blocks.map(b => [b.date, b.start, b.end])).toEqual(without.map(b => [b.date, b.start, b.end]));
    expect(analyze({ ...d, blocks }, WS, NOW).filter(i => /überschneid/i.test(i.text))).toEqual([]);
  });
});

describe('Ganztägige eigene Termine: Anzeige', () => {
  it('Monatsansicht: oben als ganztägig', () => {
    const s = makeSummarizer(data({ events: [fei, { id: 'x', title: 'Arzt', start: 600, end: 660, date: MO }] }))(MO);
    expect(s.entries.map(e => [e.title, !!e.allDay])).toEqual([['Feiertag', true], ['Arzt', false]]);
    expect(makeSummarizer(data({ events: [trip] }))(MI).entries.map(e => e.title)).toEqual(['Messe']);
  });

  it('Wochenansicht: in der Ganztagszeile (mehrtägig als verbundene Abschnitte, Griff am letzten Tag), nicht im Raster', () => {
    const html = renderToStaticMarkup(
      <WeekView data={data({ events: [fei, trip] })} ws={WS} now={NOW} onSelect={() => {}} update={() => {}} onCreate={() => {}} />,
    );
    const chips = html.match(/<button[^>]*class="allday own[^"]*"[^>]*data-allday="[^"]+"|<button[^>]*data-allday="[^"]+"[^>]*class="allday own[^"]*"/g) ?? [];
    expect(chips.length).toBeGreaterThanOrEqual(3); // Mo + Di + Mi (je Karussellseite)
    expect(html).toContain('allday own draggable cont-after');
    expect(html).toContain('allday own draggable cont-before');
    expect(html).toContain('class="rs-x"');
    expect(html).not.toContain('item event');
  });

  it('Tagesansicht: Ganztagszeile erscheint auch nur für eigene ganztägige Termine', () => {
    const html = renderToStaticMarkup(
      <WeekView data={data({ events: [fei] })} ws={WS} now={NOW} days={[MO]} onSelect={() => {}} update={() => {}} onCreate={() => {}} />,
    );
    expect(html).toContain('week-head allday-row');
    expect(html).toContain('Feiertag');
  });

  it('Popup: „ganztägig“ statt Uhrzeit', () => {
    const html = renderToStaticMarkup(<EventDialog data={data({ events: [trip] })} ev={trip} date={DI} update={() => {}} onClose={() => {}} onEdit={() => {}} />);
    expect(html).toContain('ganztägig');
    expect(html).toContain('bis Mittwoch, 2. Dezember');
    expect(html).not.toContain('00:00 –');
  });
});

describe('„In Apple Kalender öffnen“', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
  const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
  const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36';

  it('Apple-Geräte erkennen (iPad meldet sich als Mac mit Touch)', () => {
    expect(isApplePlatform(IPHONE)).toBe(true);
    expect(isApplePlatform(MAC)).toBe(true);
    expect(isApplePlatform(MAC, 5)).toBe(true);
    expect(isApplePlatform(WIN, 0, 'Win32')).toBe(false);
    expect(isApplePlatform(ANDROID, 5, 'Linux armv8l')).toBe(false);
    expect(isApplePlatform('', 0, 'MacIntel')).toBe(true);
  });

  it('calshow: Sekunden seit 2001-01-01 (Gerätezeit) zum Beginn; sonst iCloud im Browser', () => {
    const local = new Date(2026, 11, 14, 9, 30).getTime();
    expect(appleSeconds('2026-12-14', 570)).toBe(Math.round((local - Date.UTC(2001, 0, 1)) / 1000));
    expect(appleCalendarLink({ date: '2026-12-14', start: 570 }, { userAgent: IPHONE })).toEqual({ href: `calshow:${appleSeconds('2026-12-14', 570)}`, label: 'In Apple Kalender öffnen', app: true });
    // ganztägig: Tagesbeginn
    expect(appleCalendarLink({ date: '2026-12-14', start: 0, allDay: true }, { userAgent: MAC }).href).toBe(`calshow:${appleSeconds('2026-12-14', 0)}`);
    expect(appleCalendarLink({ date: '2026-12-14', start: 570 }, { userAgent: WIN })).toEqual({ href: ICLOUD_CALENDAR, label: 'In iCloud Kalender öffnen', app: false });
  });

  it('Popup eines Apple-Termins zeigt den Link', () => {
    const x = { id: 'u|k|2026-12-14', uid: 'u', calendar: 'Privat', calendarId: 'c', title: 'Zahnarzt', date: '2026-12-14', start: 570, end: 630, allDay: false };
    const html = renderToStaticMarkup(<ExternalDialog ev={x} onClose={() => {}} />);
    // Test-Umgebung (Node) ist kein Apple-Gerät → iCloud im neuen Tab
    expect(html).toMatch(/<a class="button apple-open" href="https:\/\/www\.icloud\.com\/calendar\/" target="_blank" rel="noopener noreferrer">In (Apple|iCloud) Kalender öffnen<\/a>|<a class="button apple-open" href="calshow:\d+">In Apple Kalender öffnen<\/a>/);
  });
});
