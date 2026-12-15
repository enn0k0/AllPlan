import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { emptyData } from './store';
import { Block, Data } from './types';
import { BlockDialog } from './BlockDialog';
import { DayColumn, Drag } from './DayColumn';

// Popup-Knöpfe „+15/+30/+60 Min.“, „Teilen“ und Ziehvorschau in Teilen (Logik: extend.test.ts)
const WS = '2026-11-30';
const blk = (id: string, start: number, end: number, p: Partial<Block> = {}): Block =>
  ({ id, weekStart: WS, date: WS, start, end, source: { type: 'task', id: 't' }, status: 'planned', ...p });
const data = (b: Block): Data => ({ ...emptyData(), tasks: [{ id: 't', title: 'Bericht', minutes: 60, priority: 2, done: false }], blocks: [b] });
const dialog = (d: Data) => renderToStaticMarkup(<BlockDialog data={d} block={d.blocks[0]} update={() => {}} onClose={() => {}} />);

describe('Verlängern/Teilen im Popup', () => {
  it('geplanter Block: Schnellknöpfe (groß, mit Beschriftung für Screenreader) und „Teilen“', () => {
    const html = dialog(data(blk('b', 600, 660)));
    expect(html).toContain('aria-label="Um 15 Minuten verlängern"');
    expect(html).toContain('>+30<');
    expect(html).toContain('>+60 Min.<');
    expect(html).toContain('Weitere …');
    expect(html).toContain('✂︎ Teilen');
  });

  it('erledigter Block: keine Schnellknöpfe; zu kurzer Block: kein „Teilen“', () => {
    expect(dialog(data(blk('b', 600, 660, { status: 'done' })))).not.toContain('pop-extend');
    const short = dialog(data(blk('b', 600, 615)));
    expect(short).toContain('pop-extend');
    expect(short).not.toContain('Teilen');
  });

  it('Ziehvorschau beim Verlängern über einen Termin: Teil davor und Fortsetzung danach', () => {
    const d = data(blk('b', 600, 660));
    const drag: Drag = { key: 'b', kind: 'block', id: 'b', mode: 'resize', series: false, title: 'Bericht', color: '#0a0',
      from: { date: WS, start: 600, end: 660 }, date: WS, start: 600, end: 840, extend: true,
      pieces: [{ date: WS, start: 600, end: 720 }, { date: WS, start: 780, end: 840 }] };
    const html = renderToStaticMarkup(<DayColumn data={d} date={WS} ws={WS} now={{ date: WS, min: 0 }} lo={0} hi={1440} drag={drag}
      colRef={() => {}} onItemDown={() => {}} onItemClick={() => {}} onEmptyClick={() => {}} />);
    expect(html.match(/item ghost piece/g)?.length).toBe(2);
    expect(html).toContain('10:00–12:00');
    expect(html).toContain('13:00–14:00');
  });
});
