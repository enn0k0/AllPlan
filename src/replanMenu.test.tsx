import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { emptyData } from './store';
import { Data, Goal } from './types';
import { replan } from './scheduler';
import { addDays, Now } from './time';
import { ReplanMenu } from './ReplanMenu';
import { ReplanAction, pauseDay, pauseWeek } from './reset';
import { DayColumn } from './DayColumn';
import { WeekView } from './WeekView';

// Menü „Neu planen…“, Bestätigung mit Vorschau, „⏸ Pause“ im Kalender (Logik: reset.test.ts)
const WS = '2026-11-30';
const NEXT = addDays(WS, 7);
const NOW: Now = { date: addDays(WS, 2), min: 12 * 60 };
const ALL = [0, 1, 2, 3, 4, 5, 6];
const sport: Goal = { id: 'sport', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'evening', days: ALL, color: '#e0663a' };
const fokus: Goal = { id: 'focus-time', title: 'Fokuszeit', kind: 'hours', target: 4, sessionMinutes: 60, window: 'any', days: ALL, color: '#555555', focusTime: true };
const plan = (d: Data) => replan(d, [WS, NEXT], NOW);
const planned = () => plan({ ...emptyData(), goals: [sport, fokus] });
const menu = (d: Data, ws = WS, initial?: ReplanAction) => renderToStaticMarkup(
  <ReplanMenu data={d} ws={ws} now={NOW} update={() => {}} plan={plan} initial={initial} onMessage={() => {}} onClose={() => {}} />,
);

describe('Menü „Neu planen…“', () => {
  it('laufende Woche: neu planen (ab jetzt), Ziel, Heute/Tag leeren, Woche pausieren', () => {
    const html = menu(planned());
    expect(html).toContain('aria-label="Neu planen"');
    for (const t of ['Woche neu planen', 'Alle offenen Blöcke ab jetzt neu verteilen', 'Ein Ziel neu planen…', 'Heute leeren', 'Anderen Tag leeren…', 'Woche pausieren'])
      expect(html).toContain(t);
    expect(html).not.toContain('Pause aufheben');
  });

  it('künftige Woche: ganze Woche, kein „Heute leeren“; vergangene Woche: nichts änderbar', () => {
    const next = menu(planned(), NEXT);
    expect(next).toContain('Alle Blöcke der Woche neu verteilen');
    expect(next).not.toContain('Heute leeren');
    expect(next).toContain('Tag leeren…');
    const past = menu(planned(), addDays(WS, -7));
    expect(past).toContain('Vergangene Wochen bleiben, wie sie sind.');
    expect(past).not.toContain('Woche neu planen');
  });

  it('pausierte Woche bzw. Tag: „Pause aufheben“ im Menü', () => {
    const w = menu(plan(pauseWeek(planned(), NEXT, NOW)), NEXT);
    expect(w).toContain('Pause aufheben');
    expect(w).toContain('ganze Woche');
    expect(w).not.toContain('Woche neu planen');
    const dd = menu(plan(pauseDay(planned(), addDays(WS, 3), NOW)));
    expect(dd).toContain('Pause aufheben');
    expect(dd).toContain('Do 3.12.');
  });

  it('Bestätigung mit Vorschau (Anzahl, selbst verschoben, danach geplant) und Knöpfen', () => {
    let d = planned();
    const b = d.blocks.find(x => x.weekStart === WS && x.status === 'planned' && x.date > NOW.date)!;
    d = { ...d, blocks: d.blocks.map(x => (x.id === b.id ? { ...x, locked: true } : x)) };
    const html = menu(d, WS, { type: 'week' });
    expect(html).toMatch(/\d+ Blöcke werden entfernt und neu verteilt \(davon 1 selbst verschoben\/fixiert\)\./);
    expect(html).toMatch(/Danach sind \d+ Blöcke geplant/);
    expect(html).toContain('>Neu planen</button>');
    expect(html).toContain('>Abbrechen</button>');
    expect(html).toContain('Rückgängig jederzeit mit ↶');
    const p = menu(d, WS, { type: 'pauseDay', date: NOW.date });
    expect(p).toContain('Heute leeren');
    expect(p).toContain('Heute bleibt frei, bis du die Pause aufhebst');
    expect(p).toContain('>Leeren</button>');
  });
});

describe('Pausierte Tage im Kalender', () => {
  it('Tagesspalte schraffiert, Tageskopf mit „⏸ Pause“ zum Aufheben', () => {
    const d = plan(pauseDay(planned(), addDays(WS, 3), NOW));
    const col = renderToStaticMarkup(<DayColumn data={d} date={addDays(WS, 3)} ws={WS} now={NOW} lo={0} hi={1440} drag={null}
      colRef={() => {}} onItemDown={() => {}} onItemClick={() => {}} onEmptyClick={() => {}} />);
    expect(col).toContain('class="day paused"');
    const week = renderToStaticMarkup(<WeekView data={d} ws={WS} now={NOW} onSelect={() => {}} update={() => {}} onCreate={() => {}} onPause={() => {}} />);
    expect(week.match(/class="pause-tag"/g)).toHaveLength(1);
    expect(week).toContain('aria-label="Tag pausiert – Pause aufheben"');
    const wp = renderToStaticMarkup(<WeekView data={plan(pauseWeek(planned(), NEXT, NOW))} ws={NEXT} now={NOW} onSelect={() => {}} update={() => {}} onCreate={() => {}} />);
    // aktuelle Seite: alle 7 Tage (die Nachbarseiten des Karussells zeigen die eigene Woche)
    expect(wp.match(/Woche pausiert – Pause aufheben/g)!.length).toBeGreaterThanOrEqual(7);
  });
});
