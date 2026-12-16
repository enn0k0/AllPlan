/**
 * Anzeige-Matrix aller Eintragsarten: eintägig/mehrtägig mit Uhrzeit, ganztägig (ein-/mehrtägig, wöchentlich),
 * Serien, Zeitfenster an Orten (auch mehrtägig), Apple-Termine (mit Uhrzeit, ganztägig, mehrtägig – vom Server je Tag
 * zerlegt), über Mitternacht, an den Tagesrändern (0:00, 24:00) und in der Woche der Zeitumstellung (Europe/Berlin,
 * 29.3.2026). Geprüft: Tagesspalte (Tag/Woche/Handy quer), Ganztagszeile, Monat (Balken, „+n“), Jahr, Wochenleiste,
 * Popup, Briefing und Überschneidungen im Assistenten – nichts fehlt, nichts doppelt.
 */
// Zeitzone der Nutzer (Node übernimmt eine Änderung von TZ sofort, auch nach den Imports)
(globalThis as unknown as { process: { env: Record<string, string> } }).process.env.TZ = 'Europe/Berlin';

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { analyze, planWeek, weekDays } from './scheduler';
import { emptyData } from './store';
import { Data, ExternalEvent, FixedEvent, Place } from './types';
import { DayColumn } from './DayColumn';
import { WeekView } from './WeekView';
import { MonthView } from './MonthView';
import { YearView } from './YearView';
import { WeekStrip } from './WeekStrip';
import { ExternalDialog } from './BlockDialog';
import { DayEntry, makeSummarizer, monthGrid, monthWeekLayout, MONTH_SLOTS } from './calgrid';
import { buildBriefing, agendaTime } from './briefing';
import { externalRange, externalRanges } from './spans';
import { addDays, weekdayOf } from './time';
import { dayDiff } from './multiday';
import { appleSeconds } from './appleLink';

const WS = '2026-03-23';
const [MO, DI, MI, DO, FR, SA, SO] = weekDays(WS);
const NMO = addDays(WS, 7);
const h = (hh: number, mm = 0) => hh * 60 + mm;

const UNI: Place = { id: 'uni', name: 'Uni', color: '#9b5de5' };
const events: FixedEvent[] = [
  { id: 'arzt', title: 'Arzt', date: MO, start: h(10), end: h(11) },
  { id: 'messe', title: 'Messe', date: DI, start: h(14), endDate: DO, end: h(12) },
  { id: 'feiertag', title: 'Feiertag', date: MI, start: 0, end: 1440, allDay: true },
  { id: 'ausflug', title: 'Ausflug', date: SA, endDate: NMO, start: 0, end: 1440, allDay: true },
  { id: 'chor', title: 'Chor', weekdays: [0], start: h(19), end: h(21) },
  { id: 'ho', title: 'Homeoffice', weekdays: [3], start: 0, end: 1440, allDay: true },
  { id: 'nacht', title: 'Nachtschicht', date: SA, start: h(22), endDate: SO, end: h(4) },
  { id: 'mitternacht', title: 'Mitternacht', date: FR, start: 0, end: h(1) },
  { id: 'spaet', title: 'Spät', date: FR, start: h(23), end: 1440 },
  { id: 'w-uni', kind: 'window', placeId: 'uni', title: 'Uni', weekdays: [0, 2, 4], start: h(14), end: h(18) },
  { id: 'w-nacht', kind: 'window', placeId: 'uni', title: 'Uni', date: SO, start: h(22), endDate: NMO, end: h(2) },
];
const ext = (p: Partial<ExternalEvent> & { id: string; title: string; date: string }): ExternalEvent =>
  ({ uid: p.id.split('|')[0], calendar: 'Privat', calendarId: 'c', color: '#1BADF8', start: 0, end: 1440, allDay: false, ...p });
const external: ExternalEvent[] = [
  ext({ id: `kino|k|${DI}`, title: 'Kino', date: DI, start: h(20), end: h(22) }),
  ext({ id: `geb|k|${MI}`, title: 'Geburtstag', date: MI, allDay: true }),
  ext({ id: `konf|k|${DO}`, title: 'Konferenz', date: DO, allDay: true }),
  ext({ id: `konf|k|${FR}`, title: 'Konferenz', date: FR, allDay: true }),
  ext({ id: `flug|k|${FR}`, title: 'Flug', date: FR, start: h(22), end: 1440 }),
  ext({ id: `flug|k|${SA}`, title: 'Flug', date: SA, start: 0, end: h(3) }),
  ext({ id: `erin|k|${MO}`, title: 'Erinnerung', date: MO, start: h(12), end: h(12) }),
];
const data = (p: Partial<Data> = {}): Data => ({ ...emptyData(), places: [UNI], events, external, ...p });

/** Erwartete Einträge je Tag: Raster (mit Uhrzeit) und Ganztagszeile. */
const GRID: Record<string, string[]> = {
  [MO]: ['Arzt', 'Chor', 'Erinnerung'],
  [DI]: ['Messe', 'Kino'],
  [MI]: ['Messe'],
  [DO]: ['Messe'],
  [FR]: ['Mitternacht', 'Spät', 'Flug'],
  [SA]: ['Nachtschicht', 'Flug'],
  [SO]: ['Nachtschicht'],
};
const ALLDAY: Record<string, string[]> = {
  [MO]: [], [DI]: [], [MI]: ['Feiertag', 'Geburtstag'], [DO]: ['Homeoffice', 'Konferenz'], [FR]: ['Konferenz'],
  [SA]: ['Ausflug'], [SO]: ['Ausflug'],
};

const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const gridItems = (html: string, title: string) => count(html, new RegExp(`class="item (event|ext)[^"]*"[^>]*title="${esc(title)} `, 'g'));
const allDayChips = (html: string, title: string) => count(html, new RegExp(`class="allday[^"]*"[^>]*title="${esc(title)} `, 'g'));

/** Inhalt des ersten Elements, das `marker` enthält (ausgeglichene <div>-Paare), z. B. die aktuelle Karussellseite. */
function element(html: string, marker: string, from = 0): string {
  const at = html.indexOf(marker, from);
  if (at < 0) return '';
  const start = html.lastIndexOf('<div', at);
  let depth = 0;
  const re = /<div\b|<\/div>/g;
  re.lastIndex = start;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[0] === '</div>' ? -1 : 1;
    if (depth === 0) return html.slice(start, m.index + 6);
  }
  return html.slice(start);
}

const col = (d: Data, date: string) => renderToStaticMarkup(
  <DayColumn data={d} date={date} ws={WS} now={{ date: '2026-03-01', min: 0 }} lo={0} hi={1440} drag={null} colRef={() => {}}
    onItemDown={() => {}} onItemClick={() => {}} onEmptyClick={() => {}} />);

describe('Anzeige-Matrix: Tagesspalte (Tag, Woche, Handy quer)', () => {
  it('jeder Eintrag mit Uhrzeit genau einmal je Tag, ganztägige nie im Raster', () => {
    const d = data();
    for (const day of weekDays(WS)) {
      const html = col(d, day);
      for (const t of GRID[day]) expect(gridItems(html, t), `${day} ${t}`).toBe(1);
      for (const t of ['Arzt', 'Messe', 'Chor', 'Nachtschicht', 'Mitternacht', 'Spät', 'Kino', 'Flug', 'Erinnerung'].filter(t => !GRID[day].includes(t)))
        expect(gridItems(html, t), `${day} ${t} darf nicht erscheinen`).toBe(0);
      for (const t of ['Feiertag', 'Ausflug', 'Homeoffice', 'Geburtstag', 'Konferenz']) expect(gridItems(html, t), `${day} ${t}`).toBe(0);
    }
  });

  it('über Mitternacht und mehrtägig: verbundene Abschnitte (eigene und Apple), Zeitraum des ganzen Termins', () => {
    const d = data();
    expect(col(d, SA)).toMatch(/class="item event draggable cont-after"[^>]*title="Nachtschicht Sa 22:00 – So 04:00"/);
    expect(col(d, SO)).toMatch(/class="item event draggable cont-before"[^>]*title="Nachtschicht Sa 22:00 – So 04:00"/);
    // Apple-Flug Fr 22:00 – Sa 03:00 (vom Server zerlegt)
    expect(col(d, FR)).toMatch(/class="item ext cont-after"[^>]*title="Flug Fr 22:00 – Sa 03:00/);
    expect(col(d, SA)).toMatch(/class="item ext cont-before"[^>]*title="Flug Fr 22:00 – Sa 03:00/);
    expect(col(d, SA)).toContain('<b>… Flug</b>');
  });

  it('Tagesränder: 0:00 oben, 24:00 bis zum Ende, Länge 0 sichtbar (mind. 15 min hoch)', () => {
    const html = col(data(), FR);
    expect(html).toMatch(/style="top:0;height:42px[^"]*"[^>]*title="Mitternacht 00:00–01:00"/);
    expect(html).toMatch(/style="top:1012px;height:42px[^"]*"[^>]*title="Spät 23:00–24:00"/);
    expect(col(data(), MO)).toMatch(/style="top:528px;height:16px[^"]*"[^>]*title="Erinnerung 12:00–12:00/);
  });

  it('Zeitfenster: wöchentlich und mehrtägig über Mitternacht, als Hintergrund (kein Eintrag)', () => {
    const d = data();
    expect(count(col(d, MO), /class="place-window"/g)).toBe(1);
    expect(col(d, SO)).toContain('place-window cont-after');
    expect(col(d, SO)).not.toContain('place-window"');
    expect(gridItems(col(d, MO), 'Uni')).toBe(0);
    // Montag der Folgewoche: Fortsetzung des Fensters vom Sonntag (eigene Woche, eigenes ws)
    const next = renderToStaticMarkup(<DayColumn data={d} date={NMO} ws={NMO} now={{ date: '2026-03-01', min: 0 }} lo={0} hi={1440} drag={null}
      colRef={() => {}} onItemDown={() => {}} onItemClick={() => {}} onEmptyClick={() => {}} />);
    expect(next).toContain('place-window cont-before');
  });

  it('Urlaub: wöchentliche Termine entfallen, einmalige und Apple-Termine bleiben sichtbar', () => {
    const d = data({ absences: [{ id: 'a', title: 'Urlaub', from: MO, to: DO }] });
    const html = col(d, MO);
    expect(gridItems(html, 'Chor')).toBe(0);
    expect(gridItems(html, 'Arzt')).toBe(1);
    expect(gridItems(html, 'Erinnerung')).toBe(1);
    expect(makeSummarizer(d)(DO).entries.map(e => e.title)).toEqual(['Konferenz', 'Messe']); // Homeoffice (wöchentlich) entfällt
  });
});

describe('Anzeige-Matrix: Ganztagszeile (Woche, Tag, Handy quer)', () => {
  const html = renderToStaticMarkup(<WeekView data={data()} ws={WS} now={{ date: MO, min: 600 }} onSelect={() => {}} update={() => {}} onCreate={() => {}} />);
  const head = element(html, 'week-head');
  const cur = element(head, 'data-off="0"');

  it('jeder ganztägige Eintrag genau einmal je Tag (aktuelle Seite)', () => {
    const days = cur.split('class="dh').slice(1);
    expect(days).toHaveLength(7);
    weekDays(WS).forEach((day, i) => {
      for (const t of ['Feiertag', 'Ausflug', 'Homeoffice', 'Geburtstag', 'Konferenz'])
        expect(allDayChips(days[i], t), `${day} ${t}`).toBe(ALLDAY[day].includes(t) ? 1 : 0);
    });
  });

  it('mehrtägige Apple-Ganztägige wie eigene als verbundene Abschnitte', () => {
    expect(cur).toMatch(/class="allday cont-after"[^>]*title="Konferenz · ganztägig · 2 Tage/);
    expect(cur).toMatch(/class="allday cont-before"[^>]*title="Konferenz · ganztägig · 2 Tage/);
    expect(cur).toMatch(/class="allday own draggable cont-after"[^>]*title="Ausflug/);
    expect(cur).toMatch(/class="allday"[^>]*title="Geburtstag · ganztägig ·/);
  });

  it('Raster der Woche: jeder Eintrag mit Uhrzeit einmal je Tag (aktuelle Seite)', () => {
    const body = element(html, 'week-body');
    const page = element(body, 'data-off="0"');
    const cols = page.split('data-date="').slice(1);
    expect(cols).toHaveLength(7);
    weekDays(WS).forEach((day, i) => { for (const t of GRID[day]) expect(gridItems(cols[i], t), `${day} ${t}`).toBe(1); });
  });

  it('Tagesansicht (ein Tag) und Handy quer (Woche) nutzen dieselben Spalten', () => {
    const one = renderToStaticMarkup(<WeekView data={data()} ws={WS} days={[FR]} now={{ date: MO, min: 600 }} onSelect={() => {}} update={() => {}} onCreate={() => {}} />);
    const page = element(element(one, 'week-body'), 'data-off="0"');
    for (const t of GRID[FR]) expect(gridItems(page, t)).toBe(1);
    expect(allDayChips(element(element(one, 'week-head'), 'data-off="0"'), 'Konferenz')).toBe(1);
  });
});

describe('Anzeige-Matrix: Monat, Jahr, Wochenleiste', () => {
  const sum = makeSummarizer(data());
  const titles = (day: string) => sum(day).entries.map(e => e.title).sort();

  it('Tageszusammenfassung: alles genau einmal', () => {
    for (const day of weekDays(WS)) expect(titles(day), day).toEqual([...GRID[day], ...ALLDAY[day]].sort());
    expect(titles(NMO)).toEqual(['Ausflug', 'Chor']);
  });

  it('mehrtägige Einträge tragen ihren ganzen Zeitraum (eigene, ganztägige, Apple zusammengesetzt)', () => {
    const span = (day: string, t: string) => sum(day).entries.find(e => e.title === t)?.span;
    expect(span(MI, 'Messe')).toEqual({ id: 'messe', first: DI, last: DO });
    expect(span(SO, 'Ausflug')).toEqual({ id: 'ad:ausflug', first: SA, last: NMO });
    expect(span(FR, 'Konferenz')).toEqual({ id: 'ext:konf|k', first: DO, last: FR });
    expect(span(SA, 'Flug')).toEqual({ id: 'ext:flug|k', first: FR, last: SA });
    expect(span(SO, 'Nachtschicht')).toEqual({ id: 'nacht', first: SA, last: SO });
    expect(span(MO, 'Arzt')).toBeUndefined();
    expect(span(DO, 'Homeoffice')).toBeUndefined(); // wöchentlich ganztägig = eintägig
  });

  it('Wochenzeile: Balken über die Tage, an Wochengrenzen fortgesetzt; nichts doppelt, nichts verloren', () => {
    const week = weekDays(WS);
    const { bars, cells } = monthWeekLayout(week, sum);
    const bar = (t: string) => bars.find(b => b.entry.title === t)!;
    expect(bar('Messe')).toMatchObject({ col: 1, span: 3, contBefore: false, contAfter: false });
    expect(bar('Konferenz')).toMatchObject({ col: 3, span: 2 });
    expect(bar('Flug')).toMatchObject({ col: 4, span: 2 });
    expect(bar('Ausflug')).toMatchObject({ col: 5, span: 2, contAfter: true, contBefore: false });
    expect(bar('Nachtschicht')).toMatchObject({ col: 5, span: 2 });
    // Balken überlappen sich nie in derselben Zeile
    for (const a of bars) for (const b of bars)
      if (a !== b && a.lane === b.lane) expect(a.col + a.span <= b.col || b.col + b.span <= a.col, `${a.key} ${b.key}`).toBe(true);
    // je Tag: gezeigt (Balken + eintägige) + „+n“ = alle Einträge; eintägige nicht auf Balken-Zeilen
    cells.forEach(c => {
      const covering = bars.filter(b => b.col <= c.col && c.col < b.col + b.span);
      expect(c.items.length + covering.length + c.more, c.date).toBe(c.total);
      for (const it of c.items) expect(covering.some(b => b.lane === it.lane), `${c.date} ${it.entry.title}`).toBe(false);
      expect(new Set(c.items.map(i => i.lane)).size).toBe(c.items.length);
      expect(c.items.every(i => !i.entry.span || !bars.some(b => b.entry.span?.id === i.entry.span!.id))).toBe(true);
    });
    // nächste Woche: Ausflug wird fortgesetzt
    const next = monthWeekLayout(weekDays(NMO), sum);
    expect(next.bars.find(b => b.entry.title === 'Ausflug')).toMatchObject({ col: 0, span: 1, contBefore: true, contAfter: false });
  });

  it('Überlauf: „+n“ zählt eintägige und nicht gezeigte Balken', () => {
    const many: FixedEvent[] = Array.from({ length: 8 }, (_, i) => ({ id: `m${i}`, title: `T${i}`, date: MO, start: h(8 + i), end: h(9 + i) }));
    const bars: FixedEvent[] = Array.from({ length: 6 }, (_, i) => ({ id: `b${i}`, title: `B${i}`, date: DI, endDate: MI, start: 0, end: 1440, allDay: true }));
    const s = makeSummarizer({ ...emptyData(), events: [...many, ...bars] });
    const { bars: shown, cells } = monthWeekLayout(weekDays(WS), s);
    expect(cells[0]).toMatchObject({ total: 8, more: 8 - (MONTH_SLOTS - 1) });
    expect(cells[0].items).toHaveLength(MONTH_SLOTS - 1);
    expect(shown).toHaveLength(MONTH_SLOTS - 1);
    expect(cells[1]).toMatchObject({ total: 6, more: 6 - (MONTH_SLOTS - 1) });
    expect(cells[1].moreLane).toBe(MONTH_SLOTS - 1);
    // genau passend: kein „+n“
    const fit = makeSummarizer({ ...emptyData(), events: many.slice(0, MONTH_SLOTS) });
    expect(monthWeekLayout(weekDays(WS), fit).cells[0]).toMatchObject({ more: 0 });
    expect(monthWeekLayout(weekDays(WS), fit).cells[0].items).toHaveLength(MONTH_SLOTS);
  });

  it('Monatsansicht: Balken je Wochenzeile, eintägige als Einträge, Tippen öffnet den Tag', () => {
    const html = renderToStaticMarkup(<MonthView month="2026-03-01" today={MO} summarize={sum} onPickDay={() => {}} />);
    const rows = html.split('class="month-row"').slice(1);
    expect(rows).toHaveLength(monthGrid('2026-03-01').length);
    const row = rows.find(r => r.includes(`data-date="${WS}"`))!;
    expect(count(row, /Messe<\/span>/g)).toBe(1);
    expect(row).toMatch(new RegExp(`class="mev k-event mbar[^"]*" data-from="${DI}" data-to="${DO}"[^>]*[^>]*>14:00 Messe<`));
    expect(row).toMatch(new RegExp(`class="mev k-event allday mbar cont-after[^"]*" data-from="${SA}" data-to="${SO}"`));
    expect(row).toMatch(new RegExp(`class="mev k-external allday mbar[^"]*" data-from="${DO}" data-to="${FR}"`));
    for (const t of ['Arzt', 'Chor', 'Kino', 'Feiertag', 'Geburtstag', 'Homeoffice', 'Mitternacht', 'Spät', 'Erinnerung'])
      expect(count(row, new RegExp(`(>|-->)${esc(t)}</span>`, 'g')), t).toBe(1);
    expect(row).toContain(`aria-label="23.3.: 3 Einträge"`);
    // Monat März 2026 endet am Di 31.: Ausflug als Fortsetzung in der letzten Zeile
    expect(rows[rows.length - 1]).toMatch(/class="mev k-event allday mbar cont-before[^"]*" data-from="2026-03-30" data-to="2026-03-30"/);
  });

  it('Jahr und Wochenleiste: Punkte für jeden Tag mit Einträgen', () => {
    const year = renderToStaticMarkup(<YearView year={2026} today={MO} summarize={sum} onPickMonth={() => {}} onPickDay={() => {}} />);
    expect(year).toContain('aria-label="27. März: 4 Einträge"');
    expect(year).toContain('aria-label="29. März: 2 Einträge"');
    const strip = renderToStaticMarkup(<WeekStrip day={MO} today={MO} summarize={sum} onPick={() => {}} onWeek={() => {}} />);
    expect(strip).toContain('aria-label="So 29."');
  });
});

describe('Anzeige-Matrix: Popup, Briefing, Assistent', () => {
  it('Popup eines zerlegten Apple-Termins zeigt den ganzen Zeitraum', () => {
    const d = data();
    const flugSa = external.find(x => x.id === `flug|k|${SA}`)!;
    const html = renderToStaticMarkup(<ExternalDialog ev={flugSa} data={d} onClose={() => {}} />);
    expect(html).toContain('Freitag, 27. März');
    expect(html).toContain('22:00 – Samstag, 28. März, 03:00');
    const konf = renderToStaticMarkup(<ExternalDialog ev={external.find(x => x.id === `konf|k|${FR}`)!} data={d} onClose={() => {}} />);
    expect(konf).toContain('Donnerstag, 26. März');
    expect(konf).toContain('bis Freitag, 27. März');
    const kino = renderToStaticMarkup(<ExternalDialog ev={external[0]} data={d} onClose={() => {}} />);
    expect(kino).toContain('20:00');
    expect(kino).not.toContain('bis ');
    expect(externalRange(d.external, flugSa)).toMatchObject({ date: FR, start: h(22), endDate: SA, end: h(3), multi: true });
  });

  it('Apple: Teile, die nicht lückenlos anschließen, bleiben einzelne Einträge', () => {
    const r = externalRanges([ext({ id: 'a|k|2026-03-23', title: 'A', date: MO, start: h(9), end: h(10) }), ext({ id: 'a|k|2026-03-24', title: 'A', date: DI, start: h(9), end: h(10) })]);
    expect(r.get('a|k')?.multi).toBe(false);
  });

  it('Briefing: ganztägige oben, Apple auch im Urlaub, Fortsetzungen „bis …“', () => {
    const b = buildBriefing(data(), { date: SA, min: h(0, 30) }, []);
    expect(b.agenda.map(a => [a.title, agendaTime(a)])).toEqual([
      ['Ausflug', 'ganztägig'], ['Flug', 'bis 03:00'], ['Nachtschicht', '22:00'],
    ]);
    expect(b.eventCount).toBe(3);
    const so = buildBriefing(data(), { date: SO, min: h(1) }, []);
    expect(so.agenda.map(a => [a.title, agendaTime(a)])).toEqual([['Ausflug', 'ganztägig'], ['Nachtschicht', 'bis 04:00']]);
    const away = buildBriefing(data({ absences: [{ id: 'a', title: 'Urlaub', from: DI, to: DI }] }), { date: DI, min: h(8) }, []);
    expect(away.agenda.map(a => a.title)).toEqual(['Messe', 'Kino']);
    const mi = buildBriefing(data(), { date: MI, min: h(8) }, []);
    expect(mi.agenda.map(a => [a.title, agendaTime(a)])).toEqual([['Feiertag', 'ganztägig'], ['Geburtstag', 'ganztägig'], ['Messe', 'ganztägig']]);
  });

  it('Assistent: Überschneidung mit einem mehrtägigen Termin nur einmal (auch Apple), ganztägige nie', () => {
    const extra: FixedEvent[] = [
      { id: 'ws', title: 'Workshop', date: DI, start: h(15), endDate: MI, end: h(18) }, // überlappt Messe Di und Mi
      { id: 'call', title: 'Call', date: DO, start: h(9), end: h(10) }, // überlappt Messe Do
      { id: 'abh', title: 'Abholung', date: SA, start: h(1), end: h(2) }, // überlappt Flug (Apple) Sa
    ];
    const issues = analyze(data({ events: [...events, ...extra] }), WS, { date: '2026-03-01', min: 0 }).map(i => i.text);
    const over = issues.filter(t => t.startsWith('Überschneidung'));
    // Messe (Di 14:00 – Do 12:00) und Workshop (Di 15:00 – Mi 18:00) überlappen an zwei Tagen: eine Meldung
    expect(over.filter(t => t.includes('Workshop') && t.includes('Messe'))).toEqual(['Überschneidung Di 24.3.: „Messe“ und „Workshop“.']);
    expect(over.filter(t => t.includes('Kino'))).toHaveLength(2); // Messe und Workshop mit dem Apple-Termin Kino
    expect(over.filter(t => t.includes('Call'))).toHaveLength(1);
    expect(over.filter(t => t.includes('Abholung'))).toEqual(['Überschneidung Sa 28.3.: „Abholung“ mit Apple-Termin „Flug“ (Privat).']);
    expect(over.filter(t => t.includes('Spät'))).toEqual(['Überschneidung Fr 27.3.: „Spät“ mit Apple-Termin „Flug“ (Privat).']);
    expect(over.some(t => /Feiertag|Ausflug|Konferenz|Homeoffice|Geburtstag/.test(t))).toBe(false);
    expect(over).toHaveLength(6);
    // Termin im Urlaub: mehrtägiger nur einmal
    const away = analyze(data({ absences: [{ id: 'a', title: 'Urlaub', from: DI, to: DO }] }), WS, { date: '2026-03-01', min: 0 }).map(i => i.text);
    expect(away.filter(t => t.includes('„Messe“') && t.includes('Urlaub'))).toHaveLength(1);
  });
});

describe('Zeitumstellung (Europe/Berlin)', () => {
  it('Datumsrechnung über die Umstellung: 7 verschiedene Tage, Abstand 1 Tag, Monatsraster vollständig', () => {
    expect(new Set(weekDays(WS)).size).toBe(7);
    expect(SO).toBe('2026-03-29');
    expect(addDays(SO, 1)).toBe('2026-03-30');
    expect(dayDiff('2026-03-28', '2026-03-30')).toBe(2);
    expect(dayDiff('2026-10-24', '2026-10-26')).toBe(2);
    expect(weekDays('2026-10-19')[6]).toBe('2026-10-25');
    expect(weekdayOf('2026-10-25')).toBe(6);
    for (const m of ['2026-03-01', '2026-10-01']) {
      const g = monthGrid(m).flat();
      expect(new Set(g).size).toBe(g.length);
      for (let i = 1; i < g.length; i++) expect(dayDiff(g[i - 1], g[i])).toBe(1);
    }
  });

  it('„In Apple Kalender öffnen“ (calshow) trifft die Wanduhrzeit am Umstellungstag', () => {
    const apple = (iso: string) => Math.round((Date.parse(iso) - Date.UTC(2001, 0, 1)) / 1000);
    expect(appleSeconds('2026-03-29', h(10))).toBe(apple('2026-03-29T08:00:00Z')); // MESZ
    expect(appleSeconds('2026-03-28', h(10))).toBe(apple('2026-03-28T09:00:00Z')); // MEZ
    expect(appleSeconds('2026-10-25', h(10))).toBe(apple('2026-10-25T09:00:00Z'));
  });

  it('Planung am Umstellungstag: Blöcke nach Wanduhr, nicht über der Nachtschicht', () => {
    const d = data({ goals: [{ id: 'g', title: 'Lesen', kind: 'daily', target: 1, sessionMinutes: 60, window: 'any', days: [6], color: '#000' }] });
    const bs = planWeek(d, WS, { date: '2026-03-01', min: 0 }).filter(b => b.source.id === 'g');
    expect(bs).toHaveLength(1);
    expect(bs[0].date).toBe(SO);
    expect(bs[0].start).toBeGreaterThanOrEqual(h(4) + d.settings.buffer);
  });

  it('Monatsansicht über die Umstellung: Nachtschicht Sa–So als ein Balken', () => {
    const { bars } = monthWeekLayout(weekDays(WS), makeSummarizer(data()));
    expect(bars.filter(b => b.entry.title === 'Nachtschicht')).toHaveLength(1);
    const e: DayEntry | undefined = makeSummarizer(data())(SO).entries.find(x => x.title === 'Nachtschicht');
    expect(e).toMatchObject({ start: 0, end: h(4) });
  });
});
