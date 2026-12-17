import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FocusRunner, FocusSheet } from './FocusPanel';
import { BlockDialog } from './BlockDialog';
import { EventDialog } from './EventDialog';
import { DayColumn } from './DayColumn';
import { FOCUS_GOAL_ID, setFocusHours, slotOf, startSession } from './focus';
import { replan } from './scheduler';
import { emptyData } from './store';
import { Block, Data, ProjectTask } from './types';

// Fokus-Oberfläche (statisch gerendert). Uhr: Mo 30.11.2026 10:15
const WS = '2026-11-30';
const NOW = { date: WS, min: 10 * 60 + 15 };
const pt = (id: string, p: Partial<ProjectTask> = {}): ProjectTask =>
  ({ id, projectId: 'p1', project: 'Thesis', title: `Kapitel ${id}`, minutes: 90, priority: 2, done: false, ...p });
const fb: Block = { id: 'fb', weekStart: WS, date: WS, start: 600, end: 720, source: { type: 'goal', id: FOCUS_GOAL_ID }, status: 'planned', locked: true };
const noop = () => {};

function data(p: Partial<Data> = {}): Data {
  const d = setFocusHours({ ...emptyData(), projectTasks: [pt('1', { order: 1 }), pt('2', { order: 2, deadline: '2026-11-30', minutes: 6000 })], ...p }, 2);
  return replan({ ...d, blocks: [fb] }, [WS], NOW);
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 30, 10, 15)); });
afterEach(() => vi.useRealTimers());

describe('Fokus-Ansicht', () => {
  it('zeigt Fokuszeit, Vorschlag, „Wie lange?“ und die Fokus-Liste mit Frist-Markierung', () => {
    const html = renderToStaticMarkup(<FocusSheet data={data()} update={noop} projects={[{ id: 'p1', name: 'Thesis' }]} />);
    expect(html).toContain('Fokuszeit bis <b>12:00</b>');
    expect(html).toContain('Vorschlag');
    // dringende Frist (heute) zuerst
    expect(html.indexOf('Kapitel 2')).toBeLessThan(html.indexOf('Kapitel 1'));
    expect(html).toContain('Andere wählen');
    expect(html).toContain('aria-label="Wie lange?"');
    expect(html).toContain('bis 12:00');
    expect(html).toContain('▶ Start · 1 h 45 min'); // Rest des Blocks
    expect(html).toContain('class="focus-queue"');
    expect(html).toContain('Frist!');
    expect(html).toContain('aria-label="Kapitel 1 nach oben"');
    expect(html).toContain('Fokus-Liste');
    expect(html).toContain('Einstellungen');
  });

  it('laufende Einheit: Titel, Timer, Erledigt/Stopp', () => {
    const d = startSession(data(), { type: 'project', id: '1' }, { date: WS, min: 600 }, 45);
    const html = renderToStaticMarkup(<FocusRunner data={d} update={noop} />);
    expect(html).toContain('Laufende Fokus-Einheit');
    expect(html).toContain('<b>Thesis: Kapitel 1</b>');
    expect(html).toContain('seit 10:00 · 15 min von 45 min');
    expect(html).toContain('✓ Erledigt');
    expect(html).toContain('■ Stopp');
  });

  it('Popup eines Fokusblocks zeigt „Jetzt“, das Popup einer festen Fokuszeit auch', () => {
    const d = data({ events: [{ id: 'fx', kind: 'focus', title: 'Fokuszeit', start: 14 * 60, end: 16 * 60, weekdays: [0] }] });
    const block = d.blocks.find(b => b.id === 'fb')!;
    const html = renderToStaticMarkup(<BlockDialog data={d} block={block} update={noop} onClose={noop} />);
    expect(html).toContain('Fokuszeit');
    expect(html).toContain('Fokus: jetzt');
    expect(html).not.toContain('zusammenlegen');
    const ev = d.events.find(e => e.id === 'fx')!;
    expect(slotOf(d, { eventId: 'fx', date: WS })).toMatchObject({ start: 840, end: 960 });
    const eh = renderToStaticMarkup(<EventDialog data={d} ev={ev} date={WS} update={noop} onClose={noop} onEdit={noop} />);
    expect(eh).toContain('Fokus: jetzt');
  });

  it('Kalender: Fokusblock zeigt, woran gearbeitet wird (innen, nicht vorab geplant)', () => {
    const d = startSession(data(), { type: 'project', id: '1' }, { date: WS, min: 600 }, 45);
    const html = renderToStaticMarkup(<DayColumn data={d} date={WS} ws={WS} now={NOW} lo={0} hi={1440} drag={null} colRef={noop} onItemDown={noop} onItemClick={noop} onEmptyClick={noop} />);
    expect(html).toContain('focus-time');
    expect(html).toMatch(/class="focus-session run"[^>]*>[^<]*Thesis: Kapitel 1/);
  });
});
