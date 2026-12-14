import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { emptyData } from './store';
import { Block, Data } from './types';
import { BlockDialog } from './BlockDialog';
import { DayColumn, Drag } from './DayColumn';

// Popup-Knöpfe und Ziehvorschau „Zusammenlegen“ (Logik: goalmerge.test.ts)
const WS = '2026-11-30';
const blk = (id: string, date: string, start: number, end: number): Block =>
  ({ id, weekStart: WS, date, start, end, source: { type: 'goal', id: 'l' }, status: 'planned', locked: true });
const data = (kind: 'hours' | 'sessions' = 'hours'): Data => ({
  ...emptyData(),
  goals: [{ id: 'l', title: 'Lesen', kind, target: 2, sessionMinutes: 60, window: 'any', days: [0, 1, 2, 3, 4, 5, 6], color: '#00aa00' }],
  blocks: [blk('l1', WS, 600, 660), blk('l2', WS, 840, 900), blk('l3', '2026-12-02', 600, 660)],
});
const dialog = (d: Data, id: string) => renderToStaticMarkup(<BlockDialog data={d} block={d.blocks.find(b => b.id === id)!} update={() => {}} onClose={() => {}} />);

describe('Zusammenlegen im Popup', () => {
  it('zeigt „mit nächstem“ bzw. „mit vorherigem“ nur, wenn es einen solchen Block gibt (Stunden-Ziel)', () => {
    const d = data();
    expect(dialog(d, 'l1')).toContain('Mit nächstem Block zusammenlegen');
    expect(dialog(d, 'l1')).not.toContain('Mit vorherigem Block zusammenlegen');
    expect(dialog(d, 'l2')).toContain('Mit vorherigem Block zusammenlegen');
    expect(dialog(d, 'l3')).not.toContain('Mit nächstem Block zusammenlegen');
    expect(dialog(data('sessions'), 'l1')).not.toContain('zusammenlegen');
  });

  it('Ziehvorschau über einem Block desselben Ziels: „Zusammenlegen“, Ziel-Block markiert', () => {
    const d = data();
    const drag: Drag = { key: 'l2', kind: 'block', id: 'l2', mode: 'move', series: false, title: 'Lesen', color: '#0a0',
      from: { date: WS, start: 840, end: 900 }, date: WS, start: 600, end: 720, merge: { into: ['l1'], where: 'after', ok: true, text: 'Zusammenlegen' } };
    const html = renderToStaticMarkup(<DayColumn data={d} date={WS} ws={WS} now={{ date: WS, min: 0 }} lo={0} hi={1440} drag={drag}
      colRef={() => {}} onItemDown={() => {}} onItemClick={() => {}} onEmptyClick={() => {}} />);
    expect(html).toContain('item ghost merge');
    expect(html).toContain('⇲ Zusammenlegen');
    expect(html).toMatch(/data-block="l1" class="[^"]*merge-target/);
  });
});
