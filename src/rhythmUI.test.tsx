import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { goalSig, replan } from './scheduler';
import { emptyData } from './store';
import { Data, Goal } from './types';
import { addDays } from './time';
import { rescheduleBlock } from './blockMove';
import { BlockDialog } from './BlockDialog';
import { entryIcons } from './entryIcon';

const WS = '2027-01-11';
const NOW = { date: WS, min: 6 * 60 };
const g0: Goal = { id: 'g', title: 'Sport', kind: 'sessions', target: 2, sessionMinutes: 60, window: 'evening', days: [0, 1, 2, 3, 4, 5, 6], color: '#e0663a' };
const goal: Goal = { ...g0, rhythm: { on: true, sig: goalSig(g0), slots: [{ id: 'di', weekday: 1, start: 1080, end: 1140 }, { id: 'do', weekday: 3, start: 1080, end: 1140 }] } };
const data = (): Data => replan({ ...emptyData(), goals: [goal] }, [WS], NOW);
const popup = (d: Data, id: string) => renderToStaticMarkup(<BlockDialog data={d} block={d.blocks.find(b => b.id === id)!} update={() => {}} onClose={() => {}} />);

describe('Fester Rhythmus in der Oberfläche', () => {
  it('Popup: Zeile „Rhythmus“, „Auslassen“; „Als festen Platz übernehmen“ erst nach dem Verschieben', () => {
    let d = data();
    const di = d.blocks.find(b => b.slot === 'di')!;
    let html = popup(d, di.id);
    expect(html).toContain('Fester Platz Di 18:00–19:00');
    expect(html).toContain('Auslassen');
    expect(html).not.toContain('Als festen Platz übernehmen');
    d = replan(rescheduleBlock(d, di.id, { date: addDays(WS, 1), start: 1200, end: 1260 }, NOW), [WS], NOW);
    html = popup(d, di.id);
    expect(html).toContain('Als festen Platz übernehmen');
    expect(html).toContain('diese Woche verschoben');
  });

  it('Kalender: Rhythmus-Blöcke tragen ein ↻', () => {
    const d = data();
    expect(entryIcons({ kind: 'block', b: d.blocks[0] }).map(i => i.glyph)).toEqual(['◎', '↻']);
    expect(entryIcons({ kind: 'block', b: { ...d.blocks[0], slot: undefined } }).map(i => i.glyph)).toEqual(['◎']);
  });
});
