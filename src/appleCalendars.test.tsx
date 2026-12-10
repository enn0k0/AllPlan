import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppleCalendarField, assignableCalendars, CalendarBadge, calendarColor, safeHex } from './appleCalendars';
import { itemColor } from './DayColumn';
import { canonical, mergeData } from './merge';
import { emptyData, normalize } from './store';
import { AppleCalendarInfo, Block, Data, ExternalEvent, FixedEvent } from './types';
import { ExternalDialog } from './BlockDialog';
import { EventsPanel } from './Panels';
import { WeekView } from './WeekView';

const CALS: AppleCalendarInfo[] = [
  { id: 'https://p.icloud.com/1/calendars/allplan/', name: 'AllPlan', color: '#2F7DE1', allplan: true },
  { id: 'https://p.icloud.com/1/calendars/home/', name: 'Privat', color: '#1BADF8' },
  { id: 'https://p.icloud.com/1/calendars/work/', name: 'Arbeit', color: 'url(https://evil.example/x)' },
];
const HOME = CALS[1].id, WORK = CALS[2].id;

function data(): Data {
  return {
    ...emptyData(),
    appleCalendars: CALS,
    goals: [{ id: 'g', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'any', days: [0], color: '#e0663a', appleCalendar: HOME }],
    tasks: [{ id: 't', title: 'Steuer', minutes: 60, priority: 2, done: false, appleCalendar: WORK }],
    events: [{ id: 'e', title: 'Arzt', start: 600, end: 660, date: '2026-12-10', appleCalendar: HOME }],
  };
}
const blk = (type: 'goal' | 'task', id: string): Block => ({
  id: 'b', weekStart: '2026-12-07', date: '2026-12-10', start: 600, end: 660, source: { type, id }, status: 'planned',
});

describe('Apple-Kalender: Farben', () => {
  it('nur Hex-Farben', () => {
    expect(safeHex('#1BADF8')).toBe('#1BADF8');
    expect(safeHex('url(x)')).toBeUndefined();
    expect(safeHex('#1BADF8FF')).toBeUndefined();
    expect(safeHex(undefined)).toBeUndefined();
  });

  it('Blöcke und Termine bekommen die Farbe des zugewiesenen Kalenders', () => {
    const d = data();
    expect(itemColor(d, { kind: 'block', b: blk('goal', 'g') })).toBe('#1BADF8');
    expect(itemColor(d, { kind: 'event', ev: d.events[0] })).toBe('#1BADF8');
    // Kalender mit ungültiger Farbe → übliche Farbe (Aufgabengrau)
    expect(itemColor(d, { kind: 'block', b: blk('task', 't') })).toBe('#6b7280');
  });

  it('ohne Zuweisung, unbekannter Kalender oder „AllPlan“ → bisherige Farben', () => {
    const d = data();
    d.goals[0].appleCalendar = undefined;
    expect(itemColor(d, { kind: 'block', b: blk('goal', 'g') })).toBe('#e0663a');
    d.goals[0].appleCalendar = 'https://p.icloud.com/1/calendars/geloescht/';
    expect(itemColor(d, { kind: 'block', b: blk('goal', 'g') })).toBe('#e0663a');
    d.goals[0].appleCalendar = CALS[0].id; // „AllPlan“ ist nicht zuweisbar
    expect(calendarColor(d, CALS[0].id)).toBeUndefined();
    const ev: FixedEvent = { id: 'x', title: 'X', start: 0, end: 60, date: '2026-12-10' };
    expect(itemColor({ ...d, appleCalendars: undefined }, { kind: 'event', ev: { ...ev, appleCalendar: HOME } })).toBe('var(--event)');
  });
});

describe('Apple-Kalender: Auswahlfeld', () => {
  it('ohne Liste (nicht angemeldet) wird nichts gezeigt', () => {
    expect(renderToStaticMarkup(<AppleCalendarField calendars={undefined} value={HOME} onChange={() => {}} />)).toBe('');
  });

  it('„AllPlan (Standard)“ plus beschreibbare Kalender mit Farbe, gewählter Kalender mit Farbpunkt', () => {
    const html = renderToStaticMarkup(<AppleCalendarField calendars={assignableCalendars(data())} value={HOME} onChange={() => {}} />);
    expect(html).toContain('Apple-Kalender');
    expect(html).toContain('AllPlan (Standard)');
    expect(html).toContain('Privat');
    expect(html).toContain('Arbeit');
    expect(html).not.toContain('>● AllPlan<');
    expect(html).toContain('--c:#1BADF8');
    expect(html).not.toContain('evil.example');
    expect(html).toMatch(/<option value="https:\/\/p\.icloud\.com\/1\/calendars\/home\/"[^>]*selected=""/);
  });

  it('nicht mehr vorhandener Kalender bleibt erhalten und wird als solcher angezeigt', () => {
    const html = renderToStaticMarkup(<AppleCalendarField calendars={assignableCalendars(data())} value="https://weg/" onChange={() => {}} />);
    expect(html).toContain('nicht mehr verfügbar');
  });

  it('Kennzeichnung im Dialog mit Name und Farbe', () => {
    const html = renderToStaticMarkup(<CalendarBadge data={data()} id={HOME} />);
    expect(html).toContain('Apple-Kalender „Privat“');
    expect(html).toContain('--c:#1BADF8');
    expect(renderToStaticMarkup(<CalendarBadge data={data()} id={undefined} />)).toBe('');
  });
});

describe('Apple-Kalender: Synchronisierung', () => {
  it('appleCalendars kommt immer vom Server und zählt nicht als lokale Änderung', () => {
    const base = data();
    const local = { ...data(), appleCalendars: [] };
    const remote = { ...data(), appleCalendars: [CALS[0], CALS[1]] };
    expect(mergeData(base, local, remote).appleCalendars).toEqual([CALS[0], CALS[1]]);
    expect(canonical(local)).toBe(canonical(remote));
  });

  it('normalize behält Liste und Zuweisungen', () => {
    const d = normalize(data());
    expect(d.appleCalendars).toHaveLength(3);
    expect(d.goals[0].appleCalendar).toBe(HOME);
  });
});

describe('Apple-Termine: nur Hex-Farben in CSS', () => {
  const x = (color?: string): ExternalEvent => ({
    id: 'u|k|2026-12-10', uid: 'u', calendar: 'Privat', calendarId: HOME, color, title: 'Fremd', date: '2026-12-10', start: 600, end: 660, allDay: false,
  });
  it('Kalenderfarbe nur als #RRGGBB, sonst Standardfarbe', () => {
    expect(itemColor(data(), { kind: 'external', x: x('#1BADF8') })).toBe('#1BADF8');
    expect(itemColor(data(), { kind: 'external', x: x('url(https://evil.example/x)') })).toBe('var(--event)');
    expect(itemColor(data(), { kind: 'external', x: x() })).toBe('var(--event)');
  });
  it('Popup eines Apple-Termins übernimmt keine fremde Farbe', () => {
    const html = renderToStaticMarkup(<ExternalDialog ev={x('red;background:url(https://evil.example/x)')} data={data()} onClose={() => {}} />);
    expect(html).not.toContain('evil.example');
    expect(html).toContain('var(--event)');
  });
});

describe('Termine: „Bearbeiten“ aus dem Popup', () => {
  it('öffnet das Formular mit dem gewählten Termin', () => {
    const html = renderToStaticMarkup(<EventsPanel data={data()} update={() => {}} today="2026-12-10" editId="e" />);
    expect(html).toContain('Termin bearbeiten');
    expect(html).toContain('value="Arzt"');
  });
  it('ohne Auswahl: neuer Termin', () => {
    const html = renderToStaticMarkup(<EventsPanel data={data()} update={() => {}} today="2026-12-10" />);
    expect(html).toContain('Neuer fester Termin');
  });
});

describe('Ganztägige Apple-Termine', () => {
  const allDay = (d: Data): Data => ({
    ...d,
    external: [{ id: 'g|k|2026-12-10', uid: 'g', calendar: 'Privat', calendarId: HOME, color: '#1BADF8', title: 'Geburtstag', date: '2026-12-10', start: 0, end: 1440, allDay: true }],
  });
  const render = (d: Data) => renderToStaticMarkup(
    <WeekView data={d} ws="2026-12-07" now={{ date: '2026-12-10', min: 600 }} onSelect={() => {}} update={() => {}} onCreate={() => {}} />,
  );
  it('„Apple-Termine hervorheben“ gilt auch in der Ganztagszeile', () => {
    // useLayoutEffect meldet sich beim Rendern ohne DOM – hier unerheblich
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const on = allDay(data());
    on.settings = { ...on.settings, highlightApple: true };
    expect(render(on)).toMatch(/class="allday"[^>]*>.*🍎.*Geburtstag/);
    expect(render(allDay(data()))).not.toContain('🍎');
    quiet.mockRestore();
  });
});
