import { describe, expect, it } from 'vitest';
import { COALESCE_MS, MAX_UNDO, UndoHistory } from './undo';
import { emptyData } from './store';
import type { ProjectUndo } from './projects/store';

/** Verlauf mit von Hand ausgelöstem „nächstem Microtask“. */
const make = () => {
  const q: (() => void)[] = [];
  const h = new UndoHistory(fn => q.push(fn));
  return { h, tick: () => { while (q.length) q.shift()!(); } };
};
const pu = (key: string, at = 0): ProjectUndo => ({ rows: [{ type: 'item', id: key, before: { title: key } }], key, at });
const d1 = { ...emptyData(), tasks: [] };
const d2 = { ...emptyData(), goals: [] };

describe('UndoHistory: gemeinsamer Verlauf Planer + Projekte', () => {
  it('Planer- und Projektänderung derselben Aktion = ein Schritt (Block verlängert → Schätzung)', () => {
    const { h, tick } = make();
    h.addProjects(pu('item:a:estimate'));
    h.addData(d1);
    tick();
    expect(h.size).toBe(1);
    const e = h.pop()!;
    expect(e.data).toBe(d1);
    expect(e.projects).toHaveLength(1);
  });

  it('getrennte Aktionen = getrennte Schritte, neueste zuerst', () => {
    const { h, tick } = make();
    h.addData(d1); tick();
    h.addProjects(pu('item:a:status', 0)); tick();
    h.addData(d2); tick();
    expect(h.size).toBe(3);
    expect(h.pop()!.data).toBe(d2);
    expect(h.pop()!.projects[0].key).toBe('item:a:status');
    expect(h.pop()!.data).toBe(d1);
    expect(h.pop()).toBeUndefined();
  });

  it('Tippen in einem Zahlenfeld: schnelle Folgeänderungen desselben Felds = ein Schritt (älterer Stand bleibt)', () => {
    const { h, tick } = make();
    h.addProjects({ ...pu('item:a:estimate', 0), rows: [{ type: 'item', id: 'a', before: { estimate: 60 } }] }); tick();
    h.addProjects({ ...pu('item:a:estimate', 500), rows: [{ type: 'item', id: 'a', before: { estimate: 6 } }] }); tick();
    expect(h.size).toBe(1);
    expect(h.entries[0].projects[0].rows[0].before).toEqual({ estimate: 60 });
    h.addProjects(pu('item:a:estimate', 500 + COALESCE_MS + 1)); tick();
    expect(h.size).toBe(2);
  });

  it('Erledigt an/aus und Anlegen werden nie zusammengefasst', () => {
    const { h, tick } = make();
    h.addProjects(pu('item:a:status', 0)); tick();
    h.addProjects(pu('item:a:status', 100)); tick();
    h.addProjects(pu('item:b:create', 200)); tick();
    h.addProjects(pu('item:b:create', 300)); tick();
    expect(h.size).toBe(4);
  });

  it('höchstens MAX_UNDO Schritte', () => {
    const { h, tick } = make();
    for (let i = 0; i < MAX_UNDO + 5; i++) { h.addData(d1); tick(); }
    expect(h.size).toBe(MAX_UNDO);
  });
});
