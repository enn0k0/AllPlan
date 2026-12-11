import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { replan } from './scheduler';
import { emptyData } from './store';
import { Data } from './types';
import { addDays } from './time';
import { reschedulable, rescheduleBlock } from './blockMove';
import { DayColumn } from './DayColumn';

const WS = '2026-11-30'; // Montag
const NOW = { date: addDays(WS, 2), min: 11 * 60 + 50 }; // Mittwoch 11:50

function data(): Data {
  const d = emptyData();
  d.goals = [{ id: 'g', title: 'Sport', kind: 'sessions', target: 1, sessionMinutes: 60, window: 'any', days: [0, 1, 2, 3, 4, 5, 6], color: '#e0663a' }];
  return replan(d, [WS], NOW);
}

describe('in die Vergangenheit gezogener Block', () => {
  it('bleibt verschieb- und in der Länge änderbar und lässt sich zurückziehen', () => {
    let d = data();
    const b = d.blocks[0];
    expect(b.date >= NOW.date).toBe(true);
    // in die Vergangenheit ziehen (Montag 10:00) → nach dem Neuplanen „verpasst“, ein Ersatz wird geplant
    d = replan(rescheduleBlock(d, b.id, { date: WS, start: 600, end: 660 }, NOW), [WS], NOW);
    const past = d.blocks.find(x => x.id === b.id)!;
    expect(past.status).toBe('missed');
    expect(reschedulable(past)).toBe(true);
    expect(d.blocks.filter(x => x.status === 'planned')).toHaveLength(1);

    // in der Vergangenheit verlängern: bleibt verpasst, Länge geändert
    d = replan(rescheduleBlock(d, b.id, { date: WS, start: 600, end: 720 }, NOW), [WS], NOW);
    expect(d.blocks.find(x => x.id === b.id)).toMatchObject({ status: 'missed', start: 600, end: 720 });

    // zurück in die Zukunft: wieder geplant und fixiert, der Ersatzblock entfällt
    d = replan(rescheduleBlock(d, b.id, { date: addDays(WS, 4), start: 900, end: 960 }, NOW), [WS], NOW);
    const back = d.blocks.find(x => x.id === b.id)!;
    expect(back).toMatchObject({ status: 'planned', locked: true, date: addDays(WS, 4), start: 900, end: 960 });
    expect(d.blocks.filter(x => x.source.id === 'g' && x.status === 'planned')).toHaveLength(1);
  });

  it('heute in der Vergangenheit, in die Zukunft verlängert: wieder geplant', () => {
    let d = data();
    const id = d.blocks[0].id;
    d = replan(rescheduleBlock(d, id, { date: NOW.date, start: 600, end: 660 }, NOW), [WS], NOW);
    expect(d.blocks.find(x => x.id === id)!.status).toBe('missed');
    d = rescheduleBlock(d, id, { date: NOW.date, start: 600, end: 780 }, NOW);
    expect(d.blocks.find(x => x.id === id)!.status).toBe('planned');
  });

  it('verpasster Block hat in der Tagesspalte Zieh- und Längen-Griff, erledigter nicht', () => {
    const d = data();
    d.blocks = [
      { ...d.blocks[0], id: 'm', date: WS, start: 600, end: 660, status: 'missed' },
      { ...d.blocks[0], id: 'x', date: WS, start: 780, end: 840, status: 'done' },
    ];
    const html = renderToStaticMarkup(
      <DayColumn data={d} date={WS} ws={WS} now={NOW} lo={0} hi={1440} drag={null} colRef={() => {}}
        onItemDown={() => {}} onItemClick={() => {}} onEmptyClick={() => {}} />,
    );
    expect(html).toMatch(/class="item block missed draggable"[^>]*>.*?<i class="rs"/);
    expect(html).not.toMatch(/class="item block done draggable"/);
  });
});
